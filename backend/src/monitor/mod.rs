use crate::{
    audit::record_audit,
    auth::{access::can_access_channel, middleware::AuthUser},
    crypto::decrypt_device_secret,
    drivers::{driver_for_protocol, DeviceCredentials, DriverError, PtzCommand},
    error::{AppError, AppResult},
    events::record_and_broadcast_event,
    settings::spawn_telegram_event_notification,
    state::AppState,
};
use axum::{
    extract::State,
    routing::post,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use tokio::time::interval;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, FromRow)]
struct MonitorDeviceRow {
    id: Uuid,
    name: String,
    host: String,
    port: i32,
    rtsp_port: i32,
    protocol: String,
    username: String,
    encrypted_password: String,
    status: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct HealthSweepSummary {
    pub checked_devices: usize,
    pub online_count: usize,
    pub offline_count: usize,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PtzControlRequest {
    pub channel_id: Uuid,
    pub command: PtzCommand,
    #[serde(default = "default_ptz_speed")]
    pub speed: f32,
}

fn default_ptz_speed() -> f32 {
    0.5
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PtzControlResponse {
    pub ok: bool,
    pub command: PtzCommand,
}

#[derive(Debug, FromRow)]
struct PtzChannelRow {
    device_id: Uuid,
    device_name: String,
    host: String,
    port: i32,
    rtsp_port: i32,
    protocol: String,
    username: String,
    encrypted_password: String,
    external_token: Option<String>,
    channel_number: i32,
    channel_name: String,
    ptz_supported: bool,
}

pub fn compute_backoff_secs(consecutive_failures: u32, base_interval_secs: u64) -> u64 {
    let shift = consecutive_failures.min(5);
    let factor = 1u64.checked_shl(shift).unwrap_or(32);
    (base_interval_secs.saturating_mul(factor)).min(600)
}

#[derive(Debug, Default)]
struct DeviceBackoffState {
    failures: u32,
    next_check_at: Option<Instant>,
}

pub async fn run_health_check_pass(
    state: &AppState,
    backoff_map: &mut HashMap<Uuid, DeviceBackoffState>,
    force_all: bool,
) -> AppResult<HealthSweepSummary> {
    let devices = sqlx::query_as::<_, MonitorDeviceRow>(
        r#"
        SELECT id, name, host, port, rtsp_port, protocol, username, encrypted_password, status
        FROM devices
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let mut online_count = 0usize;
    let mut offline_count = 0usize;
    let mut checked_devices = 0usize;
    let now_inst = Instant::now();

    for dev in devices {
        let entry = backoff_map.entry(dev.id).or_default();
        if !force_all {
            if let Some(next_at) = entry.next_check_at {
                if now_inst < next_at {
                    continue;
                }
            }
        }
        checked_devices += 1;

        let password = match decrypt_device_secret(&state.device_key, &dev.encrypted_password) {
            Ok(p) => p,
            Err(_) => continue,
        };

        let effective_proto = if dev.protocol == "auto" {
            "onvif"
        } else {
            dev.protocol.as_str()
        };
        let creds = DeviceCredentials {
            host: dev.host.clone(),
            port: dev.port as u16,
            rtsp_port: dev.rtsp_port as u16,
            username: dev.username.clone(),
            password,
        };

        let driver = driver_for_protocol(effective_proto);
        let probe_res = driver.probe_info(&creds).await;
        let now: DateTime<Utc> = Utc::now();

        match probe_res {
            Ok(_) => {
                online_count += 1;
                entry.failures = 0;
                entry.next_check_at = Some(
                    now_inst + Duration::from_secs(state.config.health_check_interval_secs.max(10)),
                );

                let _ = sqlx::query(
                    r#"
                    UPDATE devices
                    SET status = 'online', last_seen_at = $1, last_error = NULL, updated_at = $1
                    WHERE id = $2
                    "#,
                )
                .bind(now)
                .bind(dev.id)
                .execute(&state.db)
                .await;

                let _ = sqlx::query(
                    "UPDATE channels SET status = 'online', updated_at = $1 WHERE device_id = $2",
                )
                .bind(now)
                .bind(dev.id)
                .execute(&state.db)
                .await;

                if dev.status == "offline" || dev.status == "auth_error" {
                    if let Some(evt) = record_and_broadcast_event(
                        &state.db,
                        &state.event_tx,
                        dev.id,
                        &dev.name,
                        None,
                        "device_online",
                        "info",
                        &format!("Perangkat {} kembali online", dev.name),
                    )
                    .await
                    {
                        spawn_telegram_event_notification(
                            state.db.clone(),
                            state.device_key,
                            evt,
                        );
                    }
                }
            }
            Err(err) => {
                offline_count += 1;
                entry.failures = entry.failures.saturating_add(1);
                let delay = compute_backoff_secs(
                    entry.failures,
                    state.config.health_check_interval_secs.max(10),
                );
                entry.next_check_at = Some(now_inst + Duration::from_secs(delay));

                let new_status = match err {
                    DriverError::AuthenticationFailed => "auth_error",
                    _ => "offline",
                };
                let err_msg = err.to_string();

                let _ = sqlx::query(
                    r#"
                    UPDATE devices
                    SET status = $1, last_error = $2, updated_at = $3
                    WHERE id = $4
                    "#,
                )
                .bind(new_status)
                .bind(&err_msg)
                .bind(now)
                .bind(dev.id)
                .execute(&state.db)
                .await;

                let _ = sqlx::query(
                    "UPDATE channels SET status = 'offline', updated_at = $1 WHERE device_id = $2",
                )
                .bind(now)
                .bind(dev.id)
                .execute(&state.db)
                .await;

                if dev.status != new_status {
                    if let Some(evt) = record_and_broadcast_event(
                        &state.db,
                        &state.event_tx,
                        dev.id,
                        &dev.name,
                        None,
                        "device_offline",
                        "critical",
                        &format!("Perangkat {} offline ({err_msg})", dev.name),
                    )
                    .await
                    {
                        spawn_telegram_event_notification(
                            state.db.clone(),
                            state.device_key,
                            evt,
                        );
                    }
                }
            }
        }
    }

    Ok(HealthSweepSummary {
        checked_devices,
        online_count,
        offline_count,
    })
}

pub fn spawn_health_monitor_worker(state: AppState) {
    let base_secs = state.config.health_check_interval_secs.max(10);
    tokio::spawn(async move {
        let mut ticker = interval(Duration::from_secs(base_secs));
        let mut backoff_map: HashMap<Uuid, DeviceBackoffState> = HashMap::new();
        loop {
            ticker.tick().await;
            if let Err(err) = run_health_check_pass(&state, &mut backoff_map, false).await {
                tracing::warn!(error = %err, "Periodic health monitor pass failed");
            }
        }
    });
}

#[utoipa::path(
    post,
    path = "/api/v1/monitor/check-now",
    responses((status = 200, body = HealthSweepSummary)),
    security(("bearer_auth" = []))
)]
pub async fn trigger_health_check_now(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<HealthSweepSummary>> {
    if !auth_user.can_write() {
        return Err(AppError::Forbidden);
    }
    let mut map = HashMap::new();
    let summary = run_health_check_pass(&state, &mut map, true).await?;
    Ok(Json(summary))
}

#[utoipa::path(
    post,
    path = "/api/v1/ptz/control",
    request_body = PtzControlRequest,
    responses((status = 200, body = PtzControlResponse)),
    security(("bearer_auth" = []))
)]
pub async fn ptz_control_handler(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<PtzControlRequest>,
) -> AppResult<Json<PtzControlResponse>> {
    if !auth_user.can_write() {
        return Err(AppError::Forbidden);
    }
    if !can_access_channel(&state, &auth_user, payload.channel_id).await? {
        return Err(AppError::Forbidden);
    }

    let row = sqlx::query_as::<_, PtzChannelRow>(
        r#"
        SELECT c.device_id, d.name AS device_name, d.host, d.port, d.rtsp_port,
               d.protocol, d.username, d.encrypted_password, c.external_token,
               c.channel_number, c.name AS channel_name, c.ptz_supported
        FROM channels c
        INNER JOIN devices d ON d.id = c.device_id
        WHERE c.id = $1 AND c.is_enabled = TRUE
        "#,
    )
    .bind(payload.channel_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Channel kamera tidak ditemukan".to_string()))?;

    if !row.ptz_supported {
        return Err(AppError::BadRequest(
            "Kamera ini tidak mendukung kontrol PTZ".to_string(),
        ));
    }

    let password = decrypt_device_secret(&state.device_key, &row.encrypted_password)
        .map_err(AppError::Internal)?;

    let effective_proto = if row.protocol == "auto" {
        "onvif"
    } else {
        row.protocol.as_str()
    };

    let creds = DeviceCredentials {
        host: row.host,
        port: row.port as u16,
        rtsp_port: row.rtsp_port as u16,
        username: row.username,
        password,
    };

    let token = row
        .external_token
        .unwrap_or_else(|| format!("Profile_{}", row.channel_number));
    let driver = driver_for_protocol(effective_proto);
    driver
        .ptz_control(&creds, &token, payload.command, payload.speed)
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?;

    if !matches!(payload.command, PtzCommand::Stop) {
        let ch_id_str = payload.channel_id.to_string();
        record_audit(
            &state.db,
            Some(auth_user.id),
            &auth_user.username,
            "ptz.move",
            "channel",
            Some(&ch_id_str),
            &format!(
                "Kontrol PTZ {:?} pada {} ({})",
                payload.command, row.channel_name, row.device_name
            ),
            None,
        )
        .await;
    }

    Ok(Json(PtzControlResponse {
        ok: true,
        command: payload.command,
    }))
}

pub fn monitor_router() -> Router<AppState> {
    Router::new().route("/check-now", post(trigger_health_check_now))
}

pub fn ptz_router() -> Router<AppState> {
    Router::new().route("/control", post(ptz_control_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exponential_backoff_caps_at_ten_minutes() {
        assert_eq!(compute_backoff_secs(0, 30), 30);
        assert_eq!(compute_backoff_secs(1, 30), 60);
        assert_eq!(compute_backoff_secs(2, 30), 120);
        assert_eq!(compute_backoff_secs(5, 30), 600);
        assert_eq!(compute_backoff_secs(10, 30), 600);
    }
}
