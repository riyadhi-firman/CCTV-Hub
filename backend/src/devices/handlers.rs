use crate::{
    audit::record_audit,
    auth::{access::can_access_device, middleware::AuthUser},
    crypto::encrypt_device_secret,
    devices::models::{
        CreateDeviceRequest, DeviceProtocol, DevicePublic, DeviceStatus, UpdateDeviceRequest,
    },
    error::{AppError, AppResult},
    ssrf::validate_device_host,
    state::AppState,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use sqlx::FromRow;
use uuid::Uuid;
use validator::Validate;

#[derive(Debug, FromRow)]
struct DeviceRow {
    id: Uuid,
    name: String,
    host: String,
    port: i32,
    rtsp_port: i32,
    protocol: String,
    brand: Option<String>,
    model: Option<String>,
    serial_number: Option<String>,
    firmware_version: Option<String>,
    username: String,
    encrypted_password: String,
    status: String,
    channel_count: i64,
    last_seen_at: Option<DateTime<Utc>>,
    last_error: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<DeviceRow> for DevicePublic {
    fn from(r: DeviceRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            host: r.host,
            port: r.port,
            rtsp_port: r.rtsp_port,
            protocol: DeviceProtocol::from_db(&r.protocol),
            brand: r.brand,
            model: r.model,
            serial_number: r.serial_number,
            firmware_version: r.firmware_version,
            username: r.username,
            has_credentials: !r.encrypted_password.is_empty(),
            status: DeviceStatus::from_db(&r.status),
            channel_count: r.channel_count,
            last_seen_at: r.last_seen_at,
            last_error: r.last_error,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/devices",
    responses((status = 200, body = Vec<DevicePublic>)),
    security(("bearer_auth" = []))
)]
pub async fn list_devices(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Vec<DevicePublic>>> {
    let rows = sqlx::query_as::<_, DeviceRow>(
        r#"
        SELECT
            d.id, d.name, d.host, d.port, d.rtsp_port, d.protocol, d.brand,
            d.model, d.serial_number, d.firmware_version, d.username, d.encrypted_password,
            d.status, d.last_seen_at, d.last_error, d.created_at, d.updated_at,
            COUNT(c.id) AS channel_count
        FROM devices d
        LEFT JOIN channels c ON c.device_id = d.id
        GROUP BY d.id
        ORDER BY d.created_at DESC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let mut visible = Vec::new();
    for row in rows {
        if can_access_device(&state, &auth_user, row.id).await? {
            visible.push(DevicePublic::from(row));
        }
    }
    Ok(Json(visible))
}

#[utoipa::path(
    get,
    path = "/api/v1/devices/{id}",
    responses((status = 200, body = DevicePublic)),
    security(("bearer_auth" = []))
)]
pub async fn get_device(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<DevicePublic>> {
    if !can_access_device(&state, &auth_user, id).await? { return Err(AppError::Forbidden); }
    let row = sqlx::query_as::<_, DeviceRow>(
        r#"
        SELECT
            d.id, d.name, d.host, d.port, d.rtsp_port, d.protocol, d.brand,
            d.model, d.serial_number, d.firmware_version, d.username, d.encrypted_password,
            d.status, d.last_seen_at, d.last_error, d.created_at, d.updated_at,
            COUNT(c.id) AS channel_count
        FROM devices d
        LEFT JOIN channels c ON c.device_id = d.id
        WHERE d.id = $1
        GROUP BY d.id
        "#,
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Perangkat DVR/NVR tidak ditemukan".to_string()))?;

    Ok(Json(DevicePublic::from(row)))
}

#[utoipa::path(
    post,
    path = "/api/v1/devices",
    request_body = CreateDeviceRequest,
    responses((status = 201, body = DevicePublic)),
    security(("bearer_auth" = []))
)]
pub async fn create_device(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<CreateDeviceRequest>,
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
    let protocol = payload.protocol.unwrap_or(DeviceProtocol::Auto);
    let rtsp_port = payload.rtsp_port.unwrap_or(554);
    let id = Uuid::new_v4();

    let inserted = sqlx::query_as::<_, DeviceRow>(
        r#"
        INSERT INTO devices (
            id, name, host, port, rtsp_port, protocol, brand, username, encrypted_password, status, created_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', $10)
        RETURNING
            id, name, host, port, rtsp_port, protocol, brand,
            model, serial_number, firmware_version, username, encrypted_password,
            status, last_seen_at, last_error, created_at, updated_at,
            0::BIGINT AS channel_count
        "#,
    )
    .bind(id)
    .bind(payload.name.trim())
    .bind(host)
    .bind(payload.port)
    .bind(rtsp_port)
    .bind(protocol.as_str())
    .bind(payload.brand.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(payload.username.trim())
    .bind(&encrypted_pw)
    .bind(auth_user.id)
    .fetch_one(&state.db)
    .await
    .map_err(|err| match err {
        sqlx::Error::Database(ref db_err) if db_err.is_unique_violation() => {
            AppError::Conflict("Perangkat dengan host dan port ini sudah terdaftar".to_string())
        }
        other => AppError::Database(other),
    })?;

    record_audit(
        &state.db,
        Some(auth_user.id),
        &auth_user.username,
        "device.create",
        "device",
        Some(&inserted.id.to_string()),
        &format!("Menambahkan perangkat {} ({}:{})", inserted.name, inserted.host, inserted.port),
        None,
    )
    .await;

    Ok((StatusCode::CREATED, Json(DevicePublic::from(inserted))))
}

#[utoipa::path(
    patch,
    path = "/api/v1/devices/{id}",
    request_body = UpdateDeviceRequest,
    responses((status = 200, body = DevicePublic)),
    security(("bearer_auth" = []))
)]
pub async fn update_device(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<UpdateDeviceRequest>,
) -> AppResult<Json<DevicePublic>> {
    if !auth_user.can_manage_devices() {
        return Err(AppError::Forbidden);
    }
    payload
        .validate()
        .map_err(|e| AppError::BadRequest(format!("Validasi gagal: {e}")))?;

    let existing = sqlx::query_as::<_, DeviceRow>(
        r#"
        SELECT
            d.id, d.name, d.host, d.port, d.rtsp_port, d.protocol, d.brand,
            d.model, d.serial_number, d.firmware_version, d.username, d.encrypted_password,
            d.status, d.last_seen_at, d.last_error, d.created_at, d.updated_at,
            COUNT(c.id) AS channel_count
        FROM devices d
        LEFT JOIN channels c ON c.device_id = d.id
        WHERE d.id = $1
        GROUP BY d.id
        "#,
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Perangkat DVR/NVR tidak ditemukan".to_string()))?;

    let next_host = payload
        .host
        .as_deref()
        .map(str::trim)
        .unwrap_or(&existing.host)
        .to_string();
    let next_port = payload.port.unwrap_or(existing.port);
    let port_u16 = u16::try_from(next_port)
        .map_err(|_| AppError::BadRequest("Port tidak valid".to_string()))?;
    let allowed_cidrs = state.allowed_cidrs.read().await.clone();
    validate_device_host(&next_host, port_u16, &allowed_cidrs).await?;

    let next_encrypted_pw = match payload.password.as_deref() {
        Some(raw) => encrypt_device_secret(&state.device_key, raw).map_err(AppError::Internal)?,
        None => existing.encrypted_password,
    };

    let next_name = payload
        .name
        .as_deref()
        .map(str::trim)
        .unwrap_or(&existing.name)
        .to_string();
    let next_rtsp_port = payload.rtsp_port.unwrap_or(existing.rtsp_port);
    let next_protocol = payload
        .protocol
        .map(|p| p.as_str().to_string())
        .unwrap_or(existing.protocol);
    let next_brand = match payload.brand {
        Some(ref b) => {
            let t = b.trim();
            if t.is_empty() { None } else { Some(t.to_string()) }
        }
        None => existing.brand,
    };
    let next_username = payload
        .username
        .as_deref()
        .map(str::trim)
        .unwrap_or(&existing.username)
        .to_string();

    let updated = sqlx::query_as::<_, DeviceRow>(
        r#"
        UPDATE devices
        SET name = $1, host = $2, port = $3, rtsp_port = $4, protocol = $5,
            brand = $6, username = $7, encrypted_password = $8, updated_at = CURRENT_TIMESTAMP
        WHERE id = $9
        RETURNING
            id, name, host, port, rtsp_port, protocol, brand,
            model, serial_number, firmware_version, username, encrypted_password,
            status, last_seen_at, last_error, created_at, updated_at,
            0::BIGINT AS channel_count
        "#,
    )
    .bind(&next_name)
    .bind(&next_host)
    .bind(next_port)
    .bind(next_rtsp_port)
    .bind(&next_protocol)
    .bind(&next_brand)
    .bind(&next_username)
    .bind(&next_encrypted_pw)
    .bind(id)
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state.db,
        Some(auth_user.id),
        &auth_user.username,
        "device.update",
        "device",
        Some(&updated.id.to_string()),
        &format!("Memperbarui perangkat {} ({}:{})", updated.name, updated.host, updated.port),
        None,
    )
    .await;

    let mut out = DevicePublic::from(updated);
    out.channel_count = existing.channel_count;
    Ok(Json(out))
}

#[utoipa::path(
    delete,
    path = "/api/v1/devices/{id}",
    responses((status = 204)),
    security(("bearer_auth" = []))
)]
pub async fn delete_device(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !auth_user.can_manage_devices() {
        return Err(AppError::Forbidden);
    }

    let res = sqlx::query("DELETE FROM devices WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("Perangkat DVR/NVR tidak ditemukan".to_string()));
    }

    record_audit(
        &state.db,
        Some(auth_user.id),
        &auth_user.username,
        "device.delete",
        "device",
        Some(&id.to_string()),
        "Menghapus perangkat DVR/NVR",
        None,
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}
