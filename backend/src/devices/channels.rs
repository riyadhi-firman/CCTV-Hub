use crate::{
    audit::record_audit,
    auth::{access::can_access_channel, middleware::AuthUser},
    crypto::{decrypt_device_secret, encrypt_device_secret},
    devices::models::{DeviceProtocol, DevicePublic, DeviceStatus},
    drivers::{
        auto_probe_device, driver_for_protocol, http_auth::sanitize_url_no_credentials,
        DetectedChannel, DeviceCredentials, DeviceSystemInfo, DriverError,
    },
    error::{AppError, AppResult},
    ssrf::validate_device_host,
    state::AppState,
};
use axum::{
    extract::{Path, State},
    http::{header, StatusCode},
    response::IntoResponse,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::collections::BTreeMap;
use utoipa::ToSchema;
use uuid::Uuid;
use validator::Validate;

#[derive(Debug, Serialize, ToSchema)]
pub struct ChannelPublic {
    pub id: Uuid,
    pub device_id: Uuid,
    pub channel_number: i32,
    pub external_token: Option<String>,
    pub name: String,
    pub codec: String,
    pub resolution: Option<String>,
    pub fps: Option<i32>,
    /// Sanitized path preview (credentials stripped; never contains username/password)
    pub main_stream_preview: String,
    pub sub_stream_preview: String,
    pub ptz_supported: bool,
    pub is_enabled: bool,
    pub status: String,
}

#[derive(Debug, FromRow)]
struct ChannelRow {
    id: Uuid,
    device_id: Uuid,
    channel_number: i32,
    external_token: Option<String>,
    name: String,
    codec: String,
    resolution: Option<String>,
    fps: Option<i32>,
    main_stream_url: String,
    sub_stream_url: String,
    ptz_supported: bool,
    is_enabled: bool,
    status: String,
}

impl From<ChannelRow> for ChannelPublic {
    fn from(r: ChannelRow) -> Self {
        Self {
            id: r.id,
            device_id: r.device_id,
            channel_number: r.channel_number,
            external_token: r.external_token,
            name: r.name,
            codec: r.codec,
            resolution: r.resolution,
            fps: r.fps,
            main_stream_preview: sanitize_url_no_credentials(&r.main_stream_url),
            sub_stream_preview: sanitize_url_no_credentials(&r.sub_stream_url),
            ptz_supported: r.ptz_supported,
            is_enabled: r.is_enabled,
            status: r.status,
        }
    }
}

#[derive(Debug, Deserialize, Validate, ToSchema)]
pub struct ProbeDeviceRequest {
    #[validate(length(min = 1, max = 255))]
    pub host: String,
    #[validate(range(min = 1, max = 65535))]
    pub port: i32,
    #[validate(range(min = 1, max = 65535))]
    pub rtsp_port: Option<i32>,
    pub protocol: Option<DeviceProtocol>,
    #[validate(length(min = 1, max = 128))]
    pub username: String,
    #[validate(length(min = 1, max = 256))]
    pub password: String,
}

#[derive(Debug, Deserialize, Validate, ToSchema)]
pub struct ProbeSnapshotRequest {
    #[validate(length(min = 1, max = 255))]
    pub host: String,
    #[validate(range(min = 1, max = 65535))]
    pub port: i32,
    #[validate(range(min = 1, max = 65535))]
    pub rtsp_port: Option<i32>,
    pub protocol: Option<DeviceProtocol>,
    #[validate(length(min = 1, max = 128))]
    pub username: String,
    #[validate(length(min = 1, max = 256))]
    pub password: String,
    pub channel_number: i32,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProbeChannelPreview {
    pub channel_number: i32,
    pub external_token: Option<String>,
    pub name: String,
    pub codec: String,
    pub resolution: Option<String>,
    pub fps: Option<i32>,
    pub main_stream_preview: String,
    pub sub_stream_preview: String,
    pub ptz_supported: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ProbeDeviceResponse {
    pub protocol: String,
    pub brand: Option<String>,
    pub model: Option<String>,
    pub serial_number: Option<String>,
    pub firmware_version: Option<String>,
    pub channels: Vec<ProbeChannelPreview>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct WizardChannelInput {
    pub channel_number: i32,
    pub external_token: Option<String>,
    pub name: String,
    pub codec: String,
    pub resolution: Option<String>,
    pub fps: Option<i32>,
    pub main_stream_url: Option<String>,
    pub sub_stream_url: Option<String>,
    pub ptz_supported: bool,
    pub is_enabled: bool,
}

#[derive(Debug, Deserialize, Validate, ToSchema)]
pub struct WizardSaveRequest {
    #[validate(length(min = 1, max = 128))]
    pub name: String,
    #[validate(length(min = 1, max = 255))]
    pub host: String,
    #[validate(range(min = 1, max = 65535))]
    pub port: i32,
    #[validate(range(min = 1, max = 65535))]
    pub rtsp_port: Option<i32>,
    pub protocol: Option<DeviceProtocol>,
    pub brand: Option<String>,
    pub model: Option<String>,
    pub serial_number: Option<String>,
    pub firmware_version: Option<String>,
    #[validate(length(min = 1, max = 128))]
    pub username: String,
    #[validate(length(min = 1, max = 256))]
    pub password: String,
    pub channels: Vec<WizardChannelInput>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ResyncDiffResponse {
    pub device_id: Uuid,
    pub protocol: String,
    pub added: Vec<ProbeChannelPreview>,
    pub removed: Vec<ChannelPublic>,
    pub updated: Vec<ProbeChannelPreview>,
    pub unchanged_count: usize,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ApplyResyncRequest {
    pub add_channels: Vec<WizardChannelInput>,
    pub remove_channel_numbers: Vec<i32>,
    pub update_channels: Vec<WizardChannelInput>,
}

fn map_driver_error(err: DriverError) -> AppError {
    match err {
        DriverError::AuthenticationFailed => {
            AppError::BadRequest("Autentikasi ke DVR/NVR ditolak (cek username/password)".to_string())
        }
        DriverError::Unreachable => {
            AppError::BadRequest("Perangkat DVR/NVR tidak dapat dijangkau atau timeout".to_string())
        }
        DriverError::Unsupported(m) => AppError::BadRequest(m),
        DriverError::ParseError(m) => AppError::BadRequest(format!("Respon protokol tidak valid: {m}")),
    }
}

fn to_preview(ch: &DetectedChannel) -> ProbeChannelPreview {
    ProbeChannelPreview {
        channel_number: ch.channel_number,
        external_token: ch.external_token.clone(),
        name: ch.name.clone(),
        codec: ch.codec.clone(),
        resolution: ch.resolution.clone(),
        fps: ch.fps,
        main_stream_preview: sanitize_url_no_credentials(&ch.main_stream_url),
        sub_stream_preview: sanitize_url_no_credentials(&ch.sub_stream_url),
        ptz_supported: ch.ptz_supported,
    }
}

#[utoipa::path(
    post,
    path = "/api/v1/devices/probe",
    request_body = ProbeDeviceRequest,
    responses((status = 200, body = ProbeDeviceResponse)),
    security(("bearer_auth" = []))
)]
pub async fn probe_device_connection(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<ProbeDeviceRequest>,
) -> AppResult<Json<ProbeDeviceResponse>> {
    if !auth_user.can_manage_devices() {
        return Err(AppError::Forbidden);
    }
    payload
        .validate()
        .map_err(|e| AppError::BadRequest(format!("Validasi gagal: {e}")))?;

    let port_u16 = u16::try_from(payload.port)
        .map_err(|_| AppError::BadRequest("Port tidak valid".to_string()))?;
    let rtsp_port_u16 = u16::try_from(payload.rtsp_port.unwrap_or(554))
        .map_err(|_| AppError::BadRequest("Port RTSP tidak valid".to_string()))?;

    let allowed_cidrs = state.allowed_cidrs.read().await.clone();
    validate_device_host(&payload.host, port_u16, &allowed_cidrs).await?;

    let creds = DeviceCredentials {
        host: payload.host.trim().to_string(),
        port: port_u16,
        rtsp_port: rtsp_port_u16,
        username: payload.username.trim().to_string(),
        password: payload.password,
    };

    let preferred = payload.protocol.unwrap_or(DeviceProtocol::Auto).as_str();
    let (_driver, info, channels) = auto_probe_device(preferred, &creds)
        .await
        .map_err(map_driver_error)?;

    Ok(Json(ProbeDeviceResponse {
        protocol: info.protocol,
        brand: info.brand,
        model: info.model,
        serial_number: info.serial_number,
        firmware_version: info.firmware_version,
        channels: channels.iter().map(to_preview).collect(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/devices/probe-snapshot",
    request_body = ProbeSnapshotRequest,
    responses((status = 200, content_type = "image/jpeg")),
    security(("bearer_auth" = []))
)]
pub async fn probe_snapshot(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<ProbeSnapshotRequest>,
) -> AppResult<impl IntoResponse> {
    if !auth_user.can_manage_devices() {
        return Err(AppError::Forbidden);
    }
    payload
        .validate()
        .map_err(|e| AppError::BadRequest(format!("Validasi gagal: {e}")))?;

    let port_u16 = u16::try_from(payload.port)
        .map_err(|_| AppError::BadRequest("Port tidak valid".to_string()))?;
    let rtsp_port_u16 = u16::try_from(payload.rtsp_port.unwrap_or(554))
        .map_err(|_| AppError::BadRequest("Port RTSP tidak valid".to_string()))?;

    let allowed_cidrs = state.allowed_cidrs.read().await.clone();
    validate_device_host(&payload.host, port_u16, &allowed_cidrs).await?;

    let creds = DeviceCredentials {
        host: payload.host.trim().to_string(),
        port: port_u16,
        rtsp_port: rtsp_port_u16,
        username: payload.username.trim().to_string(),
        password: payload.password,
    };

    let proto = payload.protocol.unwrap_or(DeviceProtocol::Onvif).as_str();
    let driver = driver_for_protocol(if proto == "auto" { "onvif" } else { proto });
    let bytes = driver
        .fetch_snapshot(&creds, payload.channel_number)
        .await
        .map_err(map_driver_error)?;

    Ok(([(header::CONTENT_TYPE, "image/jpeg")], bytes))
}

#[utoipa::path(
    post,
    path = "/api/v1/devices/wizard-save",
    request_body = WizardSaveRequest,
    responses((status = 201, body = DevicePublic)),
    security(("bearer_auth" = []))
)]
pub async fn wizard_save_device(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<WizardSaveRequest>,
) -> AppResult<(StatusCode, Json<DevicePublic>)> {
    if !auth_user.can_manage_devices() {
        return Err(AppError::Forbidden);
    }
    payload
        .validate()
        .map_err(|e| AppError::BadRequest(format!("Validasi gagal: {e}")))?;

    let host = payload.host.trim();
    let port_u16 = u16::try_from(payload.port)
        .map_err(|_| AppError::BadRequest("Port tidak valid".to_string()))?;
    let allowed_cidrs = state.allowed_cidrs.read().await.clone();
    validate_device_host(host, port_u16, &allowed_cidrs).await?;

    let encrypted_pw =
        encrypt_device_secret(&state.device_key, &payload.password).map_err(AppError::Internal)?;
    let protocol = payload.protocol.unwrap_or(DeviceProtocol::Onvif);
    let rtsp_port = payload.rtsp_port.unwrap_or(554);
    let device_id = Uuid::new_v4();

    let mut tx = state.db.begin().await?;

    sqlx::query(
        r#"
        INSERT INTO devices (
            id, name, host, port, rtsp_port, protocol, brand, model, serial_number, firmware_version,
            username, encrypted_password, status, last_seen_at, created_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'online', CURRENT_TIMESTAMP, $13)
        "#,
    )
    .bind(device_id)
    .bind(payload.name.trim())
    .bind(host)
    .bind(payload.port)
    .bind(rtsp_port)
    .bind(protocol.as_str())
    .bind(payload.brand.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(payload.model.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(payload.serial_number.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(payload.firmware_version.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(payload.username.trim())
    .bind(&encrypted_pw)
    .bind(auth_user.id)
    .execute(&mut *tx)
    .await
    .map_err(|err| match err {
        sqlx::Error::Database(ref db_err) if db_err.is_unique_violation() => {
            AppError::Conflict("Perangkat dengan host dan port ini sudah terdaftar".to_string())
        }
        other => AppError::Database(other),
    })?;

    for ch in &payload.channels {
        let ch_id = Uuid::new_v4();
        let main_url = ch
            .main_stream_url
            .as_deref()
            .map(sanitize_url_no_credentials)
            .unwrap_or_else(|| format!("rtsp://{host}:{rtsp_port}/stream{}", ch.channel_number));
        let sub_url = ch
            .sub_stream_url
            .as_deref()
            .map(sanitize_url_no_credentials)
            .unwrap_or_else(|| main_url.clone());

        sqlx::query(
            r#"
            INSERT INTO channels (
                id, device_id, channel_number, external_token, name, codec, resolution, fps,
                main_stream_url, sub_stream_url, ptz_supported, is_enabled, status
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'online')
            "#,
        )
        .bind(ch_id)
        .bind(device_id)
        .bind(ch.channel_number)
        .bind(&ch.external_token)
        .bind(ch.name.trim())
        .bind(&ch.codec)
        .bind(&ch.resolution)
        .bind(ch.fps)
        .bind(&main_url)
        .bind(&sub_url)
        .bind(ch.ptz_supported)
        .bind(ch.is_enabled)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    record_audit(
        &state.db,
        Some(auth_user.id),
        &auth_user.username,
        "device.wizard_create",
        "device",
        Some(&device_id.to_string()),
        &format!(
            "Menambahkan perangkat {} ({}:{}) dengan {} channel",
            payload.name.trim(),
            host,
            payload.port,
            payload.channels.len()
        ),
        None,
    )
    .await;

    let now = Utc::now();
    Ok((
        StatusCode::CREATED,
        Json(DevicePublic {
            id: device_id,
            name: payload.name.trim().to_string(),
            host: host.to_string(),
            port: payload.port,
            rtsp_port,
            protocol,
            brand: payload.brand,
            model: payload.model,
            serial_number: payload.serial_number,
            firmware_version: payload.firmware_version,
            username: payload.username.trim().to_string(),
            has_credentials: true,
            status: DeviceStatus::Online,
            channel_count: payload.channels.len() as i64,
            last_seen_at: Some(now),
            last_error: None,
            created_at: now,
            updated_at: now,
        }),
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/devices/{id}/channels",
    responses((status = 200, body = Vec<ChannelPublic>)),
    security(("bearer_auth" = []))
)]
pub async fn list_device_channels(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Vec<ChannelPublic>>> {
    let rows = sqlx::query_as::<_, ChannelRow>(
        r#"
        SELECT id, device_id, channel_number, external_token, name, codec, resolution, fps,
               main_stream_url, sub_stream_url, ptz_supported, is_enabled, status
        FROM channels
        WHERE device_id = $1
        ORDER BY channel_number ASC
        "#,
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let mut visible = Vec::new();
    for row in rows {
        if can_access_channel(&state, &auth_user, row.id).await? { visible.push(ChannelPublic::from(row)); }
    }
    Ok(Json(visible))
}

#[derive(Debug, FromRow)]
struct DeviceCredRow {
    host: String,
    port: i32,
    rtsp_port: i32,
    protocol: String,
    username: String,
    encrypted_password: String,
}

async fn load_device_creds(
    state: &AppState,
    id: Uuid,
) -> AppResult<(DeviceCredentials, String)> {
    let row = sqlx::query_as::<_, DeviceCredRow>(
        "SELECT host, port, rtsp_port, protocol, username, encrypted_password FROM devices WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Perangkat DVR/NVR tidak ditemukan".to_string()))?;

    let password = decrypt_device_secret(&state.device_key, &row.encrypted_password)
        .map_err(AppError::Internal)?;

    let creds = DeviceCredentials {
        host: row.host,
        port: row.port as u16,
        rtsp_port: row.rtsp_port as u16,
        username: row.username,
        password,
    };
    Ok((creds, row.protocol))
}

#[utoipa::path(
    get,
    path = "/api/v1/devices/{id}/channels/{channel_number}/snapshot",
    responses((status = 200, content_type = "image/jpeg")),
    security(("bearer_auth" = []))
)]
pub async fn get_channel_snapshot(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((id, channel_number)): Path<(Uuid, i32)>,
) -> AppResult<impl IntoResponse> {
    let channel_id = sqlx::query_scalar::<_, Uuid>("SELECT id FROM channels WHERE device_id = $1 AND channel_number = $2 AND is_enabled = TRUE")
        .bind(id).bind(channel_number).fetch_optional(&state.db).await?
        .ok_or_else(|| AppError::NotFound("Channel kamera tidak ditemukan".to_string()))?;
    if !can_access_channel(&state, &auth_user, channel_id).await? { return Err(AppError::Forbidden); }
    let (creds, protocol) = load_device_creds(&state, id).await?;
    let driver = driver_for_protocol(if protocol == "auto" { "onvif" } else { &protocol });
    let bytes = driver
        .fetch_snapshot(&creds, channel_number)
        .await
        .map_err(map_driver_error)?;

    Ok(([(header::CONTENT_TYPE, "image/jpeg")], bytes))
}

#[utoipa::path(
    post,
    path = "/api/v1/devices/{id}/resync/preview",
    responses((status = 200, body = ResyncDiffResponse)),
    security(("bearer_auth" = []))
)]
pub async fn resync_preview(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<ResyncDiffResponse>> {
    if !auth_user.can_manage_devices() {
        return Err(AppError::Forbidden);
    }
    if !crate::auth::access::can_access_device(&state, &auth_user, id).await? {
        return Err(AppError::Forbidden);
    }

    let (creds, protocol) = load_device_creds(&state, id).await?;
    let (_driver, info, detected): (
        Box<dyn crate::drivers::DeviceDriver>,
        DeviceSystemInfo,
        Vec<DetectedChannel>,
    ) = auto_probe_device(&protocol, &creds)
        .await
        .map_err(map_driver_error)?;

    let existing_rows = sqlx::query_as::<_, ChannelRow>(
        r#"
        SELECT id, device_id, channel_number, external_token, name, codec, resolution, fps,
               main_stream_url, sub_stream_url, ptz_supported, is_enabled, status
        FROM channels
        WHERE device_id = $1
        ORDER BY channel_number ASC
        "#,
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let existing_map: BTreeMap<i32, ChannelRow> = existing_rows
        .into_iter()
        .map(|r| (r.channel_number, r))
        .collect();
    let detected_map: BTreeMap<i32, DetectedChannel> = detected
        .into_iter()
        .map(|c| (c.channel_number, c))
        .collect();

    let mut added = Vec::new();
    let mut updated = Vec::new();
    let mut unchanged_count = 0usize;

    for (ch_num, det) in &detected_map {
        match existing_map.get(ch_num) {
            None => added.push(to_preview(det)),
            Some(ex) => {
                if ex.codec != det.codec || ex.resolution != det.resolution || ex.ptz_supported != det.ptz_supported {
                    updated.push(to_preview(det));
                } else {
                    unchanged_count += 1;
                }
            }
        }
    }

    let removed: Vec<ChannelPublic> = existing_map
        .into_iter()
        .filter(|(ch_num, _)| !detected_map.contains_key(ch_num))
        .map(|(_, row)| ChannelPublic::from(row))
        .collect();

    Ok(Json(ResyncDiffResponse {
        device_id: id,
        protocol: info.protocol,
        added,
        removed,
        updated,
        unchanged_count,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/devices/{id}/resync/apply",
    request_body = ApplyResyncRequest,
    responses((status = 200, body = Vec<ChannelPublic>)),
    security(("bearer_auth" = []))
)]
pub async fn resync_apply(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ApplyResyncRequest>,
) -> AppResult<Json<Vec<ChannelPublic>>> {
    if !auth_user.can_manage_devices() {
        return Err(AppError::Forbidden);
    }
    if !crate::auth::access::can_access_device(&state, &auth_user, id).await? {
        return Err(AppError::Forbidden);
    }

    let (creds, _proto) = load_device_creds(&state, id).await?;
    let mut tx = state.db.begin().await?;

    for ch_num in &payload.remove_channel_numbers {
        sqlx::query("DELETE FROM channels WHERE device_id = $1 AND channel_number = $2")
            .bind(id)
            .bind(ch_num)
            .execute(&mut *tx)
            .await?;
    }

    for ch in &payload.add_channels {
        let main_url = ch
            .main_stream_url
            .as_deref()
            .map(sanitize_url_no_credentials)
            .unwrap_or_else(|| format!("rtsp://{}:{}/stream{}", creds.host, creds.rtsp_port, ch.channel_number));
        let sub_url = ch
            .sub_stream_url
            .as_deref()
            .map(sanitize_url_no_credentials)
            .unwrap_or_else(|| main_url.clone());

        sqlx::query(
            r#"
            INSERT INTO channels (
                id, device_id, channel_number, external_token, name, codec, resolution, fps,
                main_stream_url, sub_stream_url, ptz_supported, is_enabled, status
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'online')
            "#,
        )
        .bind(Uuid::new_v4())
        .bind(id)
        .bind(ch.channel_number)
        .bind(&ch.external_token)
        .bind(ch.name.trim())
        .bind(&ch.codec)
        .bind(&ch.resolution)
        .bind(ch.fps)
        .bind(&main_url)
        .bind(&sub_url)
        .bind(ch.ptz_supported)
        .bind(ch.is_enabled)
        .execute(&mut *tx)
        .await?;
    }

    for ch in &payload.update_channels {
        sqlx::query(
            r#"
            UPDATE channels
            SET codec = $1, resolution = $2, fps = $3, ptz_supported = $4, updated_at = CURRENT_TIMESTAMP
            WHERE device_id = $5 AND channel_number = $6
            "#,
        )
        .bind(&ch.codec)
        .bind(&ch.resolution)
        .bind(ch.fps)
        .bind(ch.ptz_supported)
        .bind(id)
        .bind(ch.channel_number)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query(
        "UPDATE devices SET status = 'online', last_seen_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    record_audit(
        &state.db,
        Some(auth_user.id),
        &auth_user.username,
        "device.resync",
        "device",
        Some(&id.to_string()),
        &format!(
            "Sinkronisasi channel (+{} baru, -{} dihapus, ~{} diperbarui)",
            payload.add_channels.len(),
            payload.remove_channel_numbers.len(),
            payload.update_channels.len()
        ),
        None,
    )
    .await;

    list_device_channels(State(state), auth_user, Path(id)).await
}
