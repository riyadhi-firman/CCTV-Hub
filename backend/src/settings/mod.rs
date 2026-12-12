use crate::{
    audit::record_audit,
    auth::middleware::AuthUser,
    config::AppConfig,
    crypto::{decrypt_device_secret, encrypt_device_secret},
    db::DbPool,
    error::{AppError, AppResult},
    events::DeviceEventPublic,
    ssrf::parse_allowed_cidrs,
    state::AppState,
};
use axum::{
    extract::State,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::time::Duration;
use utoipa::ToSchema;

const DEFAULT_APP_NAME: &str = "CCTV Hub";
const DEFAULT_APP_SUBTITLE: &str = "Arsitektur Viewer-Only · Rekaman tersimpan di DVR/NVR";
const DEFAULT_ACCENT_COLOR: &str = "#3B82F6";
const DEFAULT_EVENTS: &str = "device_offline,device_online,video_loss,hdd_error";
const MAX_LOGO_LEN: usize = 700_000;

#[derive(Debug, Clone, FromRow)]
struct AppSettingsRow {
    app_name: String,
    app_subtitle: String,
    logo_data_url: Option<String>,
    accent_color: String,
    default_grid_layout: i32,
    telegram_enabled: bool,
    telegram_bot_token_enc: Option<String>,
    telegram_chat_id: Option<String>,
    telegram_notify_events: String,
    allowed_device_cidrs: Option<String>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PublicBrandingSettings {
    pub app_name: String,
    pub app_subtitle: String,
    pub logo_data_url: Option<String>,
    pub accent_color: String,
    pub default_grid_layout: i32,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct AppSettingsPublic {
    pub app_name: String,
    pub app_subtitle: String,
    pub logo_data_url: Option<String>,
    pub accent_color: String,
    pub default_grid_layout: i32,
    pub allowed_device_cidrs: String,
    pub telegram_enabled: bool,
    pub has_telegram_bot_token: bool,
    pub telegram_bot_token_masked: Option<String>,
    pub telegram_chat_id: Option<String>,
    pub telegram_notify_events: Vec<String>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateAppSettingsRequest {
    pub app_name: Option<String>,
    pub app_subtitle: Option<String>,
    pub logo_data_url: Option<String>,
    pub clear_logo: Option<bool>,
    pub accent_color: Option<String>,
    pub default_grid_layout: Option<i32>,
    pub allowed_device_cidrs: Option<String>,
    pub telegram_enabled: Option<bool>,
    pub telegram_bot_token: Option<String>,
    pub clear_telegram_bot_token: Option<bool>,
    pub telegram_chat_id: Option<String>,
    pub telegram_notify_events: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TelegramTestRequest {
    pub bot_token: Option<String>,
    pub chat_id: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TelegramTestResponse {
    pub ok: bool,
    pub message: String,
}

pub fn validate_safe_logo_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.len() > MAX_LOGO_LEN {
        return Err("Ukuran logo maksimal 500 KB".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Ok(trimmed.to_string());
    }
    let allowed_prefixes = [
        "data:image/png;base64,",
        "data:image/jpeg;base64,",
        "data:image/jpg;base64,",
        "data:image/webp;base64,",
        "data:image/gif;base64,",
        "data:image/svg+xml;base64,",
    ];
    if allowed_prefixes.iter().any(|p| lower.starts_with(p)) {
        if lower.starts_with("data:image/svg+xml;base64,") {
            let b64_part = &trimmed["data:image/svg+xml;base64,".len()..];
            use base64::Engine as _;
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(b64_part)
                .map_err(|_| "Data SVG logo tidak valid".to_string())?;
            let svg_lower = String::from_utf8_lossy(&decoded).to_ascii_lowercase();
            if svg_lower.contains("<script") || svg_lower.contains("onload=") || svg_lower.contains("onerror=") {
                return Err("File SVG tidak boleh mengandung skrip aktif".to_string());
            }
        }
        return Ok(trimmed.to_string());
    }
    Err("Format logo harus berupa URL http(s) atau gambar PNG/JPG/WEBP/GIF/SVG".to_string())
}

pub fn mask_bot_token(token: &str) -> String {
    let trimmed = token.trim();
    if trimmed.len() <= 8 {
        return "***".to_string();
    }
    let prefix: String = trimmed.chars().take(6).collect();
    let suffix: String = trimmed
        .chars()
        .rev()
        .take(4)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    format!("{prefix}***{suffix}")
}

fn parse_events_list(csv: &str) -> Vec<String> {
    csv.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect()
}

async fn ensure_settings_row(db: &DbPool) -> AppResult<AppSettingsRow> {
    let existing = sqlx::query_as::<_, AppSettingsRow>(
        r#"
        SELECT app_name, app_subtitle, logo_data_url, accent_color, default_grid_layout,
               telegram_enabled, telegram_bot_token_enc, telegram_chat_id,
               telegram_notify_events, allowed_device_cidrs, updated_at
        FROM app_settings
        WHERE id = 1
        "#,
    )
    .fetch_optional(db)
    .await?;

    if let Some(row) = existing {
        return Ok(row);
    }

    let now = Utc::now();
    sqlx::query(
        r#"
        INSERT INTO app_settings (
            id, app_name, app_subtitle, accent_color, default_grid_layout,
            telegram_enabled, telegram_notify_events, updated_at
        )
        VALUES (1, $1, $2, $3, 4, FALSE, $4, $5)
        ON CONFLICT (id) DO NOTHING
        "#,
    )
    .bind(DEFAULT_APP_NAME)
    .bind(DEFAULT_APP_SUBTITLE)
    .bind(DEFAULT_ACCENT_COLOR)
    .bind(DEFAULT_EVENTS)
    .bind(now)
    .execute(db)
    .await?;

    let row = sqlx::query_as::<_, AppSettingsRow>(
        r#"
        SELECT app_name, app_subtitle, logo_data_url, accent_color, default_grid_layout,
               telegram_enabled, telegram_bot_token_enc, telegram_chat_id,
               telegram_notify_events, allowed_device_cidrs, updated_at
        FROM app_settings
        WHERE id = 1
        "#,
    )
    .fetch_one(db)
    .await?;

    Ok(row)
}

pub async fn load_effective_allowed_cidrs(
    db: &DbPool,
    config: &AppConfig,
) -> anyhow::Result<Vec<ipnet::IpNet>> {
    if let Ok(row) = ensure_settings_row(db).await {
        if let Some(raw) = row.allowed_device_cidrs.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok((_norm, parsed)) = parse_allowed_cidrs(raw) {
                return Ok(parsed);
            }
        }
    }
    config.parsed_allowed_cidrs()
}

#[utoipa::path(
    get,
    path = "/api/v1/settings/public",
    responses((status = 200, body = PublicBrandingSettings))
)]
pub async fn get_public_settings(
    State(state): State<AppState>,
) -> AppResult<Json<PublicBrandingSettings>> {
    let row = ensure_settings_row(&state.db).await?;
    Ok(Json(PublicBrandingSettings {
        app_name: row.app_name,
        app_subtitle: row.app_subtitle,
        logo_data_url: row.logo_data_url,
        accent_color: row.accent_color,
        default_grid_layout: row.default_grid_layout,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/settings",
    responses((status = 200, body = AppSettingsPublic)),
    security(("bearer_auth" = []))
)]
pub async fn get_settings(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<AppSettingsPublic>> {
    if !auth_user.is_admin() {
        return Err(AppError::Forbidden);
    }
    let row = ensure_settings_row(&state.db).await?;
    let masked = row
        .telegram_bot_token_enc
        .as_deref()
        .and_then(|enc| decrypt_device_secret(&state.device_key, enc).ok())
        .map(|plain| mask_bot_token(&plain));

    let effective_cidrs = row
        .allowed_device_cidrs
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| state.config.allowed_device_cidrs.clone());

    Ok(Json(AppSettingsPublic {
        app_name: row.app_name,
        app_subtitle: row.app_subtitle,
        logo_data_url: row.logo_data_url,
        accent_color: row.accent_color,
        default_grid_layout: row.default_grid_layout,
        allowed_device_cidrs: effective_cidrs,
        telegram_enabled: row.telegram_enabled,
        has_telegram_bot_token: row.telegram_bot_token_enc.is_some(),
        telegram_bot_token_masked: masked,
        telegram_chat_id: row.telegram_chat_id,
        telegram_notify_events: parse_events_list(&row.telegram_notify_events),
        updated_at: row.updated_at,
    }))
}

#[utoipa::path(
    patch,
    path = "/api/v1/settings",
    request_body = UpdateAppSettingsRequest,
    responses((status = 200, body = AppSettingsPublic)),
    security(("bearer_auth" = []))
)]
pub async fn update_settings(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<UpdateAppSettingsRequest>,
) -> AppResult<Json<AppSettingsPublic>> {
    if !auth_user.is_admin() {
        return Err(AppError::Forbidden);
    }

    let current = ensure_settings_row(&state.db).await?;

    let next_name = match payload.app_name {
        Some(n) => {
            let t = n.trim().to_string();
            if t.is_empty() || t.len() > 80 {
                return Err(AppError::BadRequest(
                    "Nama aplikasi harus antara 1 hingga 80 karakter".to_string(),
                ));
            }
            t
        }
        None => current.app_name,
    };

    let next_subtitle = match payload.app_subtitle {
        Some(s) => {
            let t = s.trim().to_string();
            if t.len() > 160 {
                return Err(AppError::BadRequest(
                    "Subjudul maksimal 160 karakter".to_string(),
                ));
            }
            t
        }
        None => current.app_subtitle,
    };

    let next_logo = if payload.clear_logo.unwrap_or(false) {
        None
    } else if let Some(raw_logo) = payload.logo_data_url {
        let valid = validate_safe_logo_url(&raw_logo).map_err(AppError::BadRequest)?;
        if valid.is_empty() {
            None
        } else {
            Some(valid)
        }
    } else {
        current.logo_data_url
    };

    let next_color = match payload.accent_color {
        Some(c) => {
            let t = c.trim().to_string();
            if !(t.len() == 7 && t.starts_with('#') && t[1..].chars().all(|ch| ch.is_ascii_hexdigit())) {
                return Err(AppError::BadRequest(
                    "Warna aksen harus format hex #RRGGBB".to_string(),
                ));
            }
            t
        }
        None => current.accent_color,
    };

    let next_grid = match payload.default_grid_layout {
        Some(g) => {
            if ![1, 4, 9, 16].contains(&g) {
                return Err(AppError::BadRequest(
                    "Layout grid default harus 1, 4, 9, atau 16".to_string(),
                ));
            }
            g
        }
        None => current.default_grid_layout,
    };

    let next_tg_enabled = payload.telegram_enabled.unwrap_or(current.telegram_enabled);
    let next_tg_token_enc = if payload.clear_telegram_bot_token.unwrap_or(false) {
        None
    } else if let Some(raw_tok) = payload.telegram_bot_token {
        let trimmed = raw_tok.trim();
        if trimmed.is_empty() {
            current.telegram_bot_token_enc
        } else {
            Some(encrypt_device_secret(&state.device_key, trimmed).map_err(AppError::Internal)?)
        }
    } else {
        current.telegram_bot_token_enc
    };

    let next_chat_id = match payload.telegram_chat_id {
        Some(c) => {
            let t = c.trim().to_string();
            if t.is_empty() {
                None
            } else {
                Some(t)
            }
        }
        None => current.telegram_chat_id,
    };

    let allowed_events = [
        "device_offline",
        "device_online",
        "video_loss",
        "motion",
        "hdd_error",
    ];
    let next_events_csv = match payload.telegram_notify_events {
        Some(list) => list
            .into_iter()
            .filter(|e| allowed_events.contains(&e.as_str()))
            .collect::<Vec<_>>()
            .join(","),
        None => current.telegram_notify_events,
    };

    let (next_allowed_cidrs_db, parsed_cidrs_opt) = match payload.allowed_device_cidrs {
        Some(raw) => {
            let (norm, parsed) = parse_allowed_cidrs(&raw).map_err(AppError::BadRequest)?;
            (Some(norm), Some(parsed))
        }
        None => (current.allowed_device_cidrs, None),
    };

    let now = Utc::now();
    sqlx::query(
        r#"
        UPDATE app_settings
        SET app_name = $1,
            app_subtitle = $2,
            logo_data_url = $3,
            accent_color = $4,
            default_grid_layout = $5,
            telegram_enabled = $6,
            telegram_bot_token_enc = $7,
            telegram_chat_id = $8,
            telegram_notify_events = $9,
            allowed_device_cidrs = $10,
            updated_at = $11
        WHERE id = 1
        "#,
    )
    .bind(&next_name)
    .bind(&next_subtitle)
    .bind(&next_logo)
    .bind(&next_color)
    .bind(next_grid)
    .bind(next_tg_enabled)
    .bind(&next_tg_token_enc)
    .bind(&next_chat_id)
    .bind(&next_events_csv)
    .bind(&next_allowed_cidrs_db)
    .bind(now)
    .execute(&state.db)
    .await?;

    if let Some(parsed) = parsed_cidrs_opt {
        *state.allowed_cidrs.write().await = parsed;
    }

    record_audit(
        &state.db,
        Some(auth_user.id),
        &auth_user.username,
        "settings.update",
        "settings",
        Some("1"),
        &format!(
            "Memperbarui pengaturan aplikasi ({next_name}, telegram={next_tg_enabled})"
        ),
        None,
    )
    .await;

    get_settings(State(state), auth_user).await
}

pub async fn send_telegram_message(
    bot_token: &str,
    chat_id: &str,
    text: &str,
) -> Result<(), String> {
    let api_base = std::env::var("TELEGRAM_API_BASE_URL")
        .unwrap_or_else(|_| "https://api.telegram.org".to_string());
    let base = api_base.trim_end_matches('/');
    let url = format!("{base}/bot{}/sendMessage", bot_token.trim());

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| "Gagal menginisialisasi HTTP client Telegram".to_string())?;

    let resp = client
        .post(url)
        .json(&serde_json::json!({
            "chat_id": chat_id.trim(),
            "text": text,
            "disable_web_page_preview": true
        }))
        .send()
        .await
        .map_err(|_| "Gagal menghubungi API Telegram (timeout atau jaringan tidak tersedia)".to_string())?;

    if !resp.status().is_success() {
        return Err(format!(
            "Telegram Bot API menolak permintaan (HTTP {})",
            resp.status().as_u16()
        ));
    }

    Ok(())
}

#[utoipa::path(
    post,
    path = "/api/v1/settings/telegram/test",
    request_body = TelegramTestRequest,
    responses((status = 200, body = TelegramTestResponse)),
    security(("bearer_auth" = []))
)]
pub async fn test_telegram_handler(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<TelegramTestRequest>,
) -> AppResult<Json<TelegramTestResponse>> {
    if !auth_user.is_admin() {
        return Err(AppError::Forbidden);
    }

    let current = ensure_settings_row(&state.db).await?;

    let token = if let Some(raw) = payload.bot_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        raw.to_string()
    } else if let Some(enc) = current.telegram_bot_token_enc.as_deref() {
        decrypt_device_secret(&state.device_key, enc).map_err(AppError::Internal)?
    } else {
        return Err(AppError::BadRequest(
            "Bot Token Telegram belum diisi atau tersimpan".to_string(),
        ));
    };

    let chat_id = if let Some(cid) = payload.chat_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cid.to_string()
    } else if let Some(cid) = current.telegram_chat_id.as_deref().filter(|s| !s.is_empty()) {
        cid.to_string()
    } else {
        return Err(AppError::BadRequest(
            "Chat ID Telegram belum diisi".to_string(),
        ));
    };

    let msg = format!(
        "[{}] Pesan uji notifikasi Bot Telegram berhasil terhubung.",
        current.app_name
    );

    send_telegram_message(&token, &chat_id, &msg)
        .await
        .map_err(AppError::BadRequest)?;

    Ok(Json(TelegramTestResponse {
        ok: true,
        message: "Pesan uji berhasil dikirim ke Telegram".to_string(),
    }))
}

pub fn spawn_telegram_event_notification(
    db: DbPool,
    device_key: [u8; 32],
    evt: DeviceEventPublic,
) {
    tokio::spawn(async move {
        let Ok(row) = ensure_settings_row(&db).await else {
            return;
        };
        if !row.telegram_enabled {
            return;
        }
        let allowed = parse_events_list(&row.telegram_notify_events);
        if !allowed.iter().any(|e| e == &evt.event_type) {
            return;
        }
        let Some(enc) = row.telegram_bot_token_enc.as_deref() else {
            return;
        };
        let Some(chat_id) = row.telegram_chat_id.as_deref().filter(|s| !s.is_empty()) else {
            return;
        };
        let Ok(token) = decrypt_device_secret(&device_key, enc) else {
            return;
        };

        let text = format!(
            "[{}] {} ({})\nPerangkat: {}\nPesan: {}\nWaktu: {}",
            row.app_name,
            evt.event_type.to_uppercase(),
            evt.severity.to_uppercase(),
            evt.device_name,
            evt.message,
            evt.occurred_at.to_rfc3339()
        );

        if let Err(err) = send_telegram_message(&token, chat_id, &text).await {
            tracing::warn!(error = %err, "Failed to forward monitoring event to Telegram");
        }
    });
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/public", get(get_public_settings))
        .route("/", get(get_settings).patch(update_settings))
        .route("/telegram/test", post(test_telegram_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_safe_logos_and_rejects_xss() {
        assert!(validate_safe_logo_url("https://cdn.example.com/logo.png").is_ok());
        assert!(validate_safe_logo_url("data:image/png;base64,iVBORw0KGgo=").is_ok());
        assert!(validate_safe_logo_url("javascript:alert(1)").is_err());
        assert!(validate_safe_logo_url("data:text/html;base64,PHNjcmlwdD4=").is_err());

        use base64::Engine as _;
        let bad_svg = format!(
            "data:image/svg+xml;base64,{}",
            base64::engine::general_purpose::STANDARD
                .encode("<svg onload=\"alert(1)\"><script>evil()</script></svg>")
        );
        assert!(validate_safe_logo_url(&bad_svg).is_err());
    }

    #[test]
    fn masks_bot_token_without_exposing_secret() {
        let masked = mask_bot_token("123456789:ABCdefGHIjklMNOpqrSTUvwxYZ");
        assert_eq!(masked, "123456***wxYZ");
        assert!(!masked.contains("ABCdef"));
    }
}
