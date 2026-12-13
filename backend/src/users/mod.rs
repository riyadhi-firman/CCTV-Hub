use crate::{
    audit::record_audit,
    auth::{
        middleware::AuthUser,
        models::{UserPublic, UserRole},
    },
    crypto::hash_password_argon2id,
    error::{AppError, AppResult},
    state::AppState,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, patch, put},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sqlx::FromRow;
use utoipa::ToSchema;
use uuid::Uuid;
use validator::Validate;

#[derive(Debug, FromRow)]
struct UserRecord {
    id: Uuid,
    username: String,
    display_name: String,
    role: String,
    is_active: bool,
    created_at: DateTime<Utc>,
}

impl TryFrom<UserRecord> for UserPublic {
    type Error = AppError;

    fn try_from(r: UserRecord) -> Result<Self, Self::Error> {
        let role = UserRole::from_db(&r.role)
            .ok_or_else(|| AppError::Internal(anyhow::anyhow!("Unknown user role in DB")))?;
        Ok(Self {
            id: r.id,
            username: r.username,
            display_name: r.display_name,
            role,
            is_active: r.is_active,
            created_at: r.created_at,
        })
    }
}

#[derive(Debug, Deserialize, Validate, ToSchema)]
pub struct CreateUserRequest {
    #[validate(length(min = 3, max = 64))]
    pub username: String,
    #[validate(length(min = 2, max = 128))]
    pub display_name: String,
    #[validate(length(min = 8, max = 128))]
    pub password: String,
    pub role: UserRole,
}

#[derive(Debug, Deserialize, Validate, ToSchema)]
pub struct UpdateUserRequest {
    #[validate(length(min = 2, max = 128))]
    pub display_name: Option<String>,
    pub role: Option<UserRole>,
    pub is_active: Option<bool>,
    #[validate(length(min = 8, max = 128))]
    pub password: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UserAccessRequest {
    pub device_ids: Vec<Uuid>,
    pub channel_ids: Vec<Uuid>,
}

#[derive(Debug, serde::Serialize, ToSchema)]
pub struct UserAccessResponse {
    pub device_ids: Vec<Uuid>,
    pub channel_ids: Vec<Uuid>,
}

#[utoipa::path(
    get,
    path = "/api/v1/users",
    responses((status = 200, body = Vec<UserPublic>)),
    security(("bearer_auth" = []))
)]
pub async fn list_users(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Vec<UserPublic>>> {
    if !auth_user.is_admin() {
        return Err(AppError::Forbidden);
    }

    let rows = sqlx::query_as::<_, UserRecord>(
        r#"
        SELECT id, username, display_name, role, is_active, created_at
        FROM users
        ORDER BY created_at ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(UserPublic::try_from(row)?);
    }
    Ok(Json(out))
}

#[utoipa::path(
    post,
    path = "/api/v1/users",
    request_body = CreateUserRequest,
    responses((status = 201, body = UserPublic)),
    security(("bearer_auth" = []))
)]
pub async fn create_user(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<CreateUserRequest>,
) -> AppResult<(StatusCode, Json<UserPublic>)> {
    if !auth_user.is_admin() {
        return Err(AppError::Forbidden);
    }
    payload
        .validate()
        .map_err(|e| AppError::BadRequest(format!("Validasi gagal: {e}")))?;

    let username = payload.username.trim().to_lowercase();
    let hash = hash_password_argon2id(&payload.password).map_err(AppError::Internal)?;
    let id = Uuid::new_v4();

    let row = sqlx::query_as::<_, UserRecord>(
        r#"
        INSERT INTO users (id, username, display_name, password_hash, role, is_active)
        VALUES ($1, $2, $3, $4, $5, TRUE)
        RETURNING id, username, display_name, role, is_active, created_at
        "#,
    )
    .bind(id)
    .bind(&username)
    .bind(payload.display_name.trim())
    .bind(&hash)
    .bind(payload.role.as_str())
    .fetch_one(&state.db)
    .await
    .map_err(|err| match err {
        sqlx::Error::Database(ref db_err) if db_err.is_unique_violation() => {
            AppError::Conflict("Username sudah terdaftar".to_string())
        }
        other => AppError::Database(other),
    })?;

    record_audit(
        &state.db,
        Some(auth_user.id),
        &auth_user.username,
        "user.create",
        "user",
        Some(&row.id.to_string()),
        &format!("Membuat akun {} ({})", row.username, row.role),
        None,
    )
    .await;

    Ok((StatusCode::CREATED, Json(UserPublic::try_from(row)?)))
}

#[utoipa::path(
    patch,
    path = "/api/v1/users/{id}",
    request_body = UpdateUserRequest,
    responses((status = 200, body = UserPublic)),
    security(("bearer_auth" = []))
)]
pub async fn update_user(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<UpdateUserRequest>,
) -> AppResult<Json<UserPublic>> {
    if !auth_user.is_admin() {
        return Err(AppError::Forbidden);
    }
    payload
        .validate()
        .map_err(|e| AppError::BadRequest(format!("Validasi gagal: {e}")))?;

    if id == auth_user.id && payload.is_active == Some(false) {
        return Err(AppError::BadRequest(
            "Tidak dapat menonaktifkan akun Anda sendiri".to_string(),
        ));
    }

    let existing = sqlx::query_as::<_, UserRecord>(
        "SELECT id, username, display_name, role, is_active, created_at FROM users WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Pengguna tidak ditemukan".to_string()))?;

    let display_name = payload
        .display_name
        .as_deref()
        .map(str::trim)
        .unwrap_or(&existing.display_name)
        .to_string();
    let role_str = payload
        .role
        .map(|r| r.as_str().to_string())
        .unwrap_or(existing.role);
    let is_active = payload.is_active.unwrap_or(existing.is_active);

    let updated = if let Some(new_pass) = payload.password.as_deref() {
        let hash = hash_password_argon2id(new_pass).map_err(AppError::Internal)?;
        sqlx::query_as::<_, UserRecord>(
            r#"
            UPDATE users
            SET display_name = $1, role = $2, is_active = $3, password_hash = $4, updated_at = CURRENT_TIMESTAMP
            WHERE id = $5
            RETURNING id, username, display_name, role, is_active, created_at
            "#,
        )
        .bind(&display_name)
        .bind(&role_str)
        .bind(is_active)
        .bind(&hash)
        .bind(id)
        .fetch_one(&state.db)
        .await?
    } else {
        sqlx::query_as::<_, UserRecord>(
            r#"
            UPDATE users
            SET display_name = $1, role = $2, is_active = $3, updated_at = CURRENT_TIMESTAMP
            WHERE id = $4
            RETURNING id, username, display_name, role, is_active, created_at
            "#,
        )
        .bind(&display_name)
        .bind(&role_str)
        .bind(is_active)
        .bind(id)
        .fetch_one(&state.db)
        .await?
    };

    record_audit(
        &state.db,
        Some(auth_user.id),
        &auth_user.username,
        "user.update",
        "user",
        Some(&updated.id.to_string()),
        &format!("Memperbarui akun {}", updated.username),
        None,
    )
    .await;

    Ok(Json(UserPublic::try_from(updated)?))
}

#[utoipa::path(
    delete,
    path = "/api/v1/users/{id}",
    responses((status = 204)),
    security(("bearer_auth" = []))
)]
pub async fn delete_user(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !auth_user.is_admin() {
        return Err(AppError::Forbidden);
    }
    if id == auth_user.id {
        return Err(AppError::BadRequest(
            "Tidak dapat menghapus akun Anda sendiri".to_string(),
        ));
    }

    let res = sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("Pengguna tidak ditemukan".to_string()));
    }

    record_audit(
        &state.db,
        Some(auth_user.id),
        &auth_user.username,
        "user.delete",
        "user",
        Some(&id.to_string()),
        "Menghapus akun pengguna",
        None,
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}

pub async fn get_user_access(State(state): State<AppState>, auth_user: AuthUser, Path(id): Path<Uuid>) -> AppResult<Json<UserAccessResponse>> {
    if !auth_user.is_admin() { return Err(AppError::Forbidden); }
    let device_ids = sqlx::query_scalar::<_, Uuid>("SELECT device_id FROM user_device_access WHERE user_id = $1 ORDER BY device_id").bind(id).fetch_all(&state.db).await?;
    let channel_ids = sqlx::query_scalar::<_, Uuid>("SELECT channel_id FROM user_channel_access WHERE user_id = $1 ORDER BY channel_id").bind(id).fetch_all(&state.db).await?;
    Ok(Json(UserAccessResponse { device_ids, channel_ids }))
}

pub async fn update_user_access(State(state): State<AppState>, auth_user: AuthUser, Path(id): Path<Uuid>, Json(payload): Json<UserAccessRequest>) -> AppResult<Json<UserAccessResponse>> {
    if !auth_user.is_admin() { return Err(AppError::Forbidden); }
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM user_device_access WHERE user_id = $1").bind(id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM user_channel_access WHERE user_id = $1").bind(id).execute(&mut *tx).await?;
    for device_id in &payload.device_ids { sqlx::query("INSERT INTO user_device_access (user_id, device_id) VALUES ($1, $2) ON CONFLICT DO NOTHING").bind(id).bind(device_id).execute(&mut *tx).await?; }
    for channel_id in &payload.channel_ids { sqlx::query("INSERT INTO user_channel_access (user_id, channel_id) VALUES ($1, $2) ON CONFLICT DO NOTHING").bind(id).bind(channel_id).execute(&mut *tx).await?; }
    tx.commit().await?;
    record_audit(&state.db, Some(auth_user.id), &auth_user.username, "user.access.update", "user", Some(&id.to_string()), "Memperbarui akses DVR/NVR dan channel", None).await;
    Ok(Json(UserAccessResponse { device_ids: payload.device_ids, channel_ids: payload.channel_ids }))
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(list_users).post(create_user))
        .route("/{id}", get(get_user_access).put(update_user_access).patch(update_user).delete(delete_user))
}
