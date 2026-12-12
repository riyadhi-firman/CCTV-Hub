use crate::{
    audit::record_audit,
    auth::{
        middleware::{AccessClaims, AuthUser},
        models::{
            AuthTokenResponse, BootstrapAdminRequest, BootstrapStatusResponse, LoginRequest,
            RefreshRequest, UserPublic, UserRole,
        },
    },
    crypto::{hash_password_argon2id, sha256_hex, verify_password_argon2id},
    error::{AppError, AppResult},
    state::AppState,
};
use axum::{
    extract::{ConnectInfo, State},
    Json,
};
use chrono::{DateTime, Duration, Utc};
use jsonwebtoken::{encode, EncodingKey, Header};
use rand::RngCore;
use sqlx::FromRow;
use std::net::SocketAddr;
use uuid::Uuid;
use validator::Validate;

const ACCESS_TTL_SECS: i64 = 900; // 15 minutes
const REFRESH_TTL_DAYS: i64 = 7;

#[derive(Debug, FromRow)]
struct UserRow {
    id: Uuid,
    username: String,
    display_name: String,
    password_hash: String,
    role: String,
    is_active: bool,
    created_at: DateTime<Utc>,
}

impl UserRow {
    fn into_public(self) -> AppResult<UserPublic> {
        let role = UserRole::from_db(&self.role)
            .ok_or_else(|| AppError::Internal(anyhow::anyhow!("Unknown user role in DB")))?;
        Ok(UserPublic {
            id: self.id,
            username: self.username,
            display_name: self.display_name,
            role,
            is_active: self.is_active,
            created_at: self.created_at,
        })
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/auth/bootstrap-status",
    responses((status = 200, body = BootstrapStatusResponse))
)]
pub async fn bootstrap_status(State(state): State<AppState>) -> AppResult<Json<BootstrapStatusResponse>> {
    let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users")
        .fetch_one(&state.db)
        .await?;

    let env_admin_configured = state
        .config
        .cctv_admin_password
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    Ok(Json(BootstrapStatusResponse {
        needs_setup: count.0 == 0 && !env_admin_configured,
        env_admin_configured,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/bootstrap",
    request_body = BootstrapAdminRequest,
    responses((status = 201, body = AuthTokenResponse))
)]
pub async fn bootstrap_admin(
    State(state): State<AppState>,
    Json(payload): Json<BootstrapAdminRequest>,
) -> AppResult<Json<AuthTokenResponse>> {
    payload
        .validate()
        .map_err(|e| AppError::BadRequest(format!("Validasi gagal: {e}")))?;

    if state
        .config
        .cctv_admin_password
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
    {
        return Err(AppError::Conflict(
            "Admin awal telah dikonfigurasi melalui environment variable".to_string(),
        ));
    }

    let existing_count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users")
        .fetch_one(&state.db)
        .await?;
    if existing_count.0 > 0 {
        return Err(AppError::Conflict(
            "Setup awal sudah selesai; silakan login dengan akun yang ada".to_string(),
        ));
    }

    let username = payload.username.trim().to_lowercase();
    let password_hash = hash_password_argon2id(&payload.password).map_err(AppError::Internal)?;
    let user_id = Uuid::new_v4();

    let row = sqlx::query_as::<_, UserRow>(
        r#"
        INSERT INTO users (id, username, display_name, password_hash, role, is_active)
        VALUES ($1, $2, $3, $4, 'admin', TRUE)
        RETURNING id, username, display_name, password_hash, role, is_active, created_at
        "#,
    )
    .bind(user_id)
    .bind(&username)
    .bind(payload.display_name.trim())
    .bind(&password_hash)
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state.db,
        Some(row.id),
        &row.username,
        "auth.bootstrap",
        "user",
        Some(&row.id.to_string()),
        "Inisialisasi akun admin awal",
        None,
    )
    .await;

    issue_tokens(&state, row).await.map(Json)
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/login",
    request_body = LoginRequest,
    responses((status = 200, body = AuthTokenResponse))
)]
pub async fn login(
    State(state): State<AppState>,
    addr: Option<ConnectInfo<SocketAddr>>,
    Json(payload): Json<LoginRequest>,
) -> AppResult<Json<AuthTokenResponse>> {
    payload
        .validate()
        .map_err(|e| AppError::BadRequest(format!("Validasi gagal: {e}")))?;

    let ip_key = addr
        .map(|a| a.0.ip().to_string())
        .unwrap_or_else(|| "unknown".to_string());
    let username = payload.username.trim().to_lowercase();
    let limiter_key = format!("{ip_key}:{username}");

    if !state.login_limiter.check_and_record(&limiter_key).await {
        return Err(AppError::RateLimited);
    }

    // Support optional env-configured admin bootstrap override when DB has no users yet
    if let Some(env_pass) = state
        .config
        .cctv_admin_password
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        let existing_count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users")
            .fetch_one(&state.db)
            .await?;
        if existing_count.0 == 0 && username == "admin" && payload.password == env_pass {
            let hash = hash_password_argon2id(env_pass).map_err(AppError::Internal)?;
            let row = sqlx::query_as::<_, UserRow>(
                r#"
                INSERT INTO users (id, username, display_name, password_hash, role, is_active)
                VALUES ($1, 'admin', 'Administrator', $2, 'admin', TRUE)
                RETURNING id, username, display_name, password_hash, role, is_active, created_at
                "#,
            )
            .bind(Uuid::new_v4())
            .bind(&hash)
            .fetch_one(&state.db)
            .await?;

            state.login_limiter.reset(&limiter_key).await;
            return issue_tokens(&state, row).await.map(Json);
        }
    }

    let user = sqlx::query_as::<_, UserRow>(
        r#"
        SELECT id, username, display_name, password_hash, role, is_active, created_at
        FROM users
        WHERE username = $1
        "#,
    )
    .bind(&username)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::InvalidCredentials)?;

    if !user.is_active {
        return Err(AppError::Forbidden);
    }

    let valid = verify_password_argon2id(&payload.password, &user.password_hash)
        .map_err(AppError::Internal)?;
    if !valid {
        return Err(AppError::InvalidCredentials);
    }

    state.login_limiter.reset(&limiter_key).await;

    record_audit(
        &state.db,
        Some(user.id),
        &user.username,
        "auth.login",
        "user",
        Some(&user.id.to_string()),
        "Login berhasil",
        Some(&ip_key),
    )
    .await;

    issue_tokens(&state, user).await.map(Json)
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/refresh",
    request_body = RefreshRequest,
    responses((status = 200, body = AuthTokenResponse))
)]
pub async fn refresh(
    State(state): State<AppState>,
    Json(payload): Json<RefreshRequest>,
) -> AppResult<Json<AuthTokenResponse>> {
    let raw_token = payload
        .refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or(AppError::Unauthorized)?;

    let token_hash = sha256_hex(raw_token);

    #[derive(FromRow)]
    struct TokenRow {
        id: Uuid,
        user_id: Uuid,
        expires_at: DateTime<Utc>,
        revoked_at: Option<DateTime<Utc>>,
    }

    let stored = sqlx::query_as::<_, TokenRow>(
        r#"
        SELECT id, user_id, expires_at, revoked_at
        FROM refresh_tokens
        WHERE token_hash = $1
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::Unauthorized)?;

    if stored.revoked_at.is_some() || stored.expires_at < Utc::now() {
        return Err(AppError::Unauthorized);
    }

    // Rotate refresh token: revoke old token immediately
    sqlx::query("UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE id = $1")
        .bind(stored.id)
        .execute(&state.db)
        .await?;

    let user = sqlx::query_as::<_, UserRow>(
        r#"
        SELECT id, username, display_name, password_hash, role, is_active, created_at
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(stored.user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::Unauthorized)?;

    if !user.is_active {
        return Err(AppError::Forbidden);
    }

    issue_tokens(&state, user).await.map(Json)
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/logout",
    request_body = RefreshRequest,
    responses((status = 204)),
    security(("bearer_auth" = []))
)]
pub async fn logout(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<RefreshRequest>,
) -> AppResult<axum::http::StatusCode> {
    if let Some(raw_token) = payload.refresh_token.as_deref().filter(|t| !t.trim().is_empty()) {
        let token_hash = sha256_hex(raw_token.trim());
        sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE token_hash = $1 AND user_id = $2",
        )
        .bind(&token_hash)
        .bind(auth_user.id)
        .execute(&state.db)
        .await?;
    }
    Ok(axum::http::StatusCode::NO_CONTENT)
}

#[utoipa::path(
    get,
    path = "/api/v1/auth/me",
    responses((status = 200, body = UserPublic)),
    security(("bearer_auth" = []))
)]
pub async fn me(State(state): State<AppState>, auth_user: AuthUser) -> AppResult<Json<UserPublic>> {
    let row = sqlx::query_as::<_, UserRow>(
        r#"
        SELECT id, username, display_name, password_hash, role, is_active, created_at
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(auth_user.id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::Unauthorized)?;

    row.into_public().map(Json)
}

async fn issue_tokens(state: &AppState, user: UserRow) -> AppResult<AuthTokenResponse> {
    let public_user = user.into_public()?;
    let now = Utc::now();
    let exp = (now + Duration::seconds(ACCESS_TTL_SECS)).timestamp() as usize;

    let claims = AccessClaims {
        sub: public_user.id,
        username: public_user.username.clone(),
        role: public_user.role,
        exp,
        iat: now.timestamp() as usize,
    };

    let access_token = encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(state.config.jwt_secret.as_bytes()),
    )
    .map_err(|e| AppError::Internal(anyhow::anyhow!("JWT encode failed: {e}")))?;

    let mut raw_refresh_bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut raw_refresh_bytes);
    let raw_refresh = hex::encode(raw_refresh_bytes);
    let refresh_hash = sha256_hex(&raw_refresh);
    let refresh_expires = now + Duration::days(REFRESH_TTL_DAYS);

    sqlx::query(
        r#"
        INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
        VALUES ($1, $2, $3, $4)
        "#,
    )
    .bind(Uuid::new_v4())
    .bind(public_user.id)
    .bind(&refresh_hash)
    .bind(refresh_expires)
    .execute(&state.db)
    .await?;

    Ok(AuthTokenResponse {
        access_token,
        refresh_token: raw_refresh,
        token_type: "Bearer".to_string(),
        expires_in_secs: ACCESS_TTL_SECS,
        user: public_user,
    })
}
