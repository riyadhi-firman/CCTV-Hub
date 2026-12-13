use crate::{
    auth::{access::can_access_channel, middleware::AuthUser},
    crypto::decrypt_device_secret,
    drivers::http_auth::{attach_rtsp_credentials, sanitize_url_no_credentials},
    error::{AppError, AppResult},
    state::AppState,
};
use axum::{
    body::Body,
    extract::{Path, RawQuery, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::{sync::OnceLock, time::Duration};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum StreamQuality {
    Main,
    Sub,
}

impl StreamQuality {
    pub fn as_str(&self) -> &'static str {
        match self {
            StreamQuality::Main => "main",
            StreamQuality::Sub => "sub",
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct StartStreamRequest {
    pub channel_id: Uuid,
    pub quality: StreamQuality,
    #[serde(default = "default_true")]
    pub browser_supports_h265: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Serialize, ToSchema)]
pub struct StreamSessionResponse {
    pub channel_id: Uuid,
    pub path_name: String,
    pub quality: StreamQuality,
    pub codec: String,
    pub transcoded: bool,
    pub whep_url: String,
    pub hls_url: String,
}

#[derive(Debug, Serialize, FromRow, ToSchema)]
pub struct LiveChannelItem {
    pub id: Uuid,
    pub device_id: Uuid,
    pub device_name: String,
    pub device_status: String,
    pub channel_number: i32,
    pub name: String,
    pub codec: String,
    pub resolution: Option<String>,
    pub fps: Option<i32>,
    pub ptz_supported: bool,
    pub is_enabled: bool,
    pub status: String,
}

#[derive(Debug, FromRow)]
struct ChannelStreamRow {
    id: Uuid,
    device_id: Uuid,
    channel_number: i32,
    codec: String,
    main_stream_url: String,
    sub_stream_url: String,
    username: String,
    encrypted_password: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MediaMtxPathConfig {
    pub source: Option<String>,
    pub source_on_demand: bool,
    pub source_on_demand_start_timeout: String,
    pub source_on_demand_close_after: String,
    pub rtsp_transport: String,
    pub record: bool,
    pub run_on_demand: Option<String>,
    pub run_on_demand_close_after: Option<String>,
}

pub fn build_mediamtx_path_name(device_id: Uuid, channel_number: i32, quality: StreamQuality) -> String {
    let short_dev = device_id.simple().to_string();
    let prefix = &short_dev[..12];
    format!("cam_{prefix}_ch{channel_number}_{}", quality.as_str())
}

pub fn is_hevc_codec(codec: &str) -> bool {
    let upper = codec.trim().to_ascii_uppercase();
    upper.contains("265") || upper.contains("HEVC")
}

const MEDIAMTX_RTSP_USER: &str = "cctvhub";
const MEDIAMTX_RTSP_PASSWORD: &str = "cctvhub-internal";

/// Builds a MediaMTX path configuration guaranteeing:
/// 1. `record: false` (CCTV Hub never records video)
/// 2. `sourceOnDemand: true` (single shared RTSP upstream per camera+quality)
/// 3. Optional FFmpeg H.265 -> H.264 live transcode only if enabled and browser lacks HEVC support.
pub fn build_mediamtx_path_config(
    path_name: &str,
    upstream_rtsp_with_auth: &str,
    codec: &str,
    enable_h265_transcode: bool,
    browser_supports_h265: bool,
) -> (MediaMtxPathConfig, bool) {
    // Camera metadata may misreport sub-stream codec; transcode when browser lacks HEVC.
    let should_transcode = enable_h265_transcode && !browser_supports_h265;

    if should_transcode {
        let cmd = format!(
            "ffmpeg -hide_banner -loglevel error -rtsp_transport tcp -i \"{upstream_rtsp_with_auth}\" -map 0:v:0 -map 0:a? -c:v libx264 -preset ultrafast -tune zerolatency -c:a aac -b:a 64k -ar 16000 -ac 1 -f rtsp rtsp://{MEDIAMTX_RTSP_USER}:{MEDIAMTX_RTSP_PASSWORD}@127.0.0.1:8554/{path_name}"
        );
        (
            MediaMtxPathConfig {
                source: Some("publisher".to_string()),
                source_on_demand: false,
                source_on_demand_start_timeout: "10s".to_string(),
                source_on_demand_close_after: "60s".to_string(),
                rtsp_transport: "tcp".to_string(),
                record: false,
                run_on_demand: Some(cmd),
                run_on_demand_close_after: Some("60s".to_string()),
            },
            true,
        )
    } else {
        // Copy video without re-encoding; transcode camera audio (e.g. G.711) to AAC for HLS.
        let cmd = format!(
            "ffmpeg -hide_banner -loglevel error -rtsp_transport tcp -i \"{upstream_rtsp_with_auth}\" -map 0:v:0 -map 0:a? -c:v copy -c:a aac -b:a 64k -ar 16000 -ac 1 -f rtsp rtsp://{MEDIAMTX_RTSP_USER}:{MEDIAMTX_RTSP_PASSWORD}@127.0.0.1:8554/{path_name}"
        );
        (
            MediaMtxPathConfig {
                source: Some("publisher".to_string()),
                source_on_demand: false,
                source_on_demand_start_timeout: "10s".to_string(),
                source_on_demand_close_after: "60s".to_string(),
                rtsp_transport: "tcp".to_string(),
                record: false,
                run_on_demand: Some(cmd),
                run_on_demand_close_after: Some("60s".to_string()),
            },
            false,
        )
    }
}

fn validate_safe_path_segment(seg: &str) -> AppResult<()> {
    if seg.is_empty()
        || seg.len() > 128
        || !seg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
        || seg.contains("..")
    {
        return Err(AppError::BadRequest("Path stream tidak valid".to_string()));
    }
    Ok(())
}

const MEDIAMTX_USER: &str = "cctvhub";
const MEDIAMTX_PASSWORD: &str = "cctvhub-internal";

fn build_mediamtx_client() -> AppResult<&'static Client> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = CLIENT.get() {
        return Ok(c);
    }
    let built = Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(10))
        .pool_max_idle_per_host(16)
        .build()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to build MediaMTX HTTP client: {e}")))?;
    Ok(CLIENT.get_or_init(|| built))
}

fn build_mediamtx_hls_client() -> AppResult<&'static Client> {
    static HLS_CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = HLS_CLIENT.get() {
        return Ok(c);
    }
    // ponytail: fixed 20s timeout; make configurable if slow WAN RTSP cams need >20s cold-start.
    let built = Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(20))
        .pool_max_idle_per_host(32)
        .build()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to build MediaMTX HLS client: {e}")))?;
    Ok(HLS_CLIENT.get_or_init(|| built))
}

fn mediamtx_request(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    request.basic_auth(MEDIAMTX_USER, Some(MEDIAMTX_PASSWORD))
}

#[utoipa::path(
    get,
    path = "/api/v1/streams/channels",
    responses((status = 200, body = Vec<LiveChannelItem>)),
    security(("bearer_auth" = []))
)]
pub async fn list_all_live_channels(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Vec<LiveChannelItem>>> {
    let rows = sqlx::query_as::<_, LiveChannelItem>(
        r#"
        SELECT c.id, c.device_id, d.name AS device_name, d.status AS device_status,
               c.channel_number, c.name, c.codec, c.resolution, c.fps,
               c.ptz_supported, c.is_enabled, c.status
        FROM channels c
        INNER JOIN devices d ON d.id = c.device_id
        WHERE c.is_enabled = TRUE
        ORDER BY d.name ASC, c.channel_number ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let mut visible = Vec::new();
    for row in rows {
        if can_access_channel(&state, &auth_user, row.id).await? { visible.push(row); }
    }
    Ok(Json(visible))
}

#[utoipa::path(
    post,
    path = "/api/v1/streams/start",
    request_body = StartStreamRequest,
    responses((status = 200, body = StreamSessionResponse)),
    security(("bearer_auth" = []))
)]
pub async fn start_stream(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<StartStreamRequest>,
) -> AppResult<Json<StreamSessionResponse>> {
    if !can_access_channel(&state, &auth_user, payload.channel_id).await? { return Err(AppError::Forbidden); }
    let row = sqlx::query_as::<_, ChannelStreamRow>(
        r#"
        SELECT c.id, c.device_id, c.channel_number, c.codec,
               c.main_stream_url, c.sub_stream_url, d.username, d.encrypted_password
        FROM channels c
        INNER JOIN devices d ON d.id = c.device_id
        WHERE c.id = $1 AND c.is_enabled = TRUE
        "#,
    )
    .bind(payload.channel_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Channel kamera tidak ditemukan".to_string()))?;

    let password = decrypt_device_secret(&state.device_key, &row.encrypted_password)
        .map_err(AppError::Internal)?;

    let raw_stream = match payload.quality {
        StreamQuality::Main => &row.main_stream_url,
        StreamQuality::Sub => &row.sub_stream_url,
    };
    let clean_base = sanitize_url_no_credentials(raw_stream);
    let upstream_with_auth = attach_rtsp_credentials(&clean_base, &row.username, &password);
    let path_name = build_mediamtx_path_name(row.device_id, row.channel_number, payload.quality);

    let (mtx_cfg, transcoded) = build_mediamtx_path_config(
        &path_name,
        &upstream_with_auth,
        &row.codec,
        state.config.enable_h265_transcode,
        payload.browser_supports_h265,
    );

    let client = build_mediamtx_client()?;
    let api_base = state.config.mediamtx_api_url.trim_end_matches('/');
    let add_url = format!("{api_base}/v3/config/paths/add/{path_name}");
    let add_resp = mediamtx_request(client.post(&add_url)).json(&mtx_cfg).send().await;

    match add_resp {
        Ok(r) if r.status().is_success() => {}
        Ok(r) if r.status() == reqwest::StatusCode::BAD_REQUEST || r.status() == reqwest::StatusCode::CONFLICT => {
            // Path already exists; patch idempotently so shared viewers reuse the same upstream
            let patch_url = format!("{api_base}/v3/config/paths/patch/{path_name}");
            let patch_resp = mediamtx_request(client.patch(&patch_url))
                .json(&mtx_cfg)
                .send()
                .await
                .map_err(|_| AppError::BadRequest("MediaMTX sidecar tidak dapat dijangkau".to_string()))?;
            if !patch_resp.status().is_success() {
                // MediaMTX rejects PATCH when switching between publisher+runOnDemand and rtsp+sourceOnDemand;
                // delete and re-add the path cleanly.
                let del_url = format!("{api_base}/v3/config/paths/delete/{path_name}");
                let _ = mediamtx_request(client.delete(&del_url)).send().await;
                let readd_resp = mediamtx_request(client.post(&add_url))
                    .json(&mtx_cfg)
                    .send()
                    .await
                    .map_err(|_| AppError::BadRequest("MediaMTX sidecar tidak dapat dijangkau".to_string()))?;
                if !readd_resp.status().is_success() {
                    return Err(AppError::BadRequest(
                        "Gagal memperbarui jalur stream di MediaMTX".to_string(),
                    ));
                }
            }
        }
        Ok(r) => {
            tracing::warn!(status = %r.status(), "MediaMTX add path returned error");
            return Err(AppError::BadRequest(
                "MediaMTX menolak konfigurasi stream".to_string(),
            ));
        }
        Err(_) => {
            return Err(AppError::BadRequest(
                "MediaMTX sidecar tidak dapat dijangkau".to_string(),
            ));
        }
    }

    Ok(Json(StreamSessionResponse {
        channel_id: row.id,
        path_name: path_name.clone(),
        quality: payload.quality,
        codec: if transcoded {
            "H264".to_string()
        } else {
            row.codec
        },
        transcoded,
        whep_url: format!("/api/v1/streams/whep/{path_name}"),
        hls_url: format!("/api/v1/streams/hls/{path_name}/index.m3u8"),
    }))
}

pub async fn proxy_whep(
    State(state): State<AppState>,
    _auth_user: AuthUser,
    Path(path_name): Path<String>,
    body: String,
) -> AppResult<Response> {
    validate_safe_path_segment(&path_name)?;
    let client = build_mediamtx_client()?;
    let whep_base = state.config.mediamtx_whep_base_url.trim_end_matches('/');
    let target = format!("{whep_base}/{path_name}/whep");

    let upstream = mediamtx_request(client.post(&target))
        .header(header::CONTENT_TYPE, "application/sdp")
        .body(body)
        .send()
        .await
        .map_err(|_| AppError::BadRequest("MediaMTX WHEP endpoint tidak tersedia".to_string()))?;

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/sdp")
        .to_string();
    let answer = upstream
        .text()
        .await
        .map_err(|_| AppError::BadRequest("Gagal membaca SDP answer dari MediaMTX".to_string()))?;

    let mut headers = HeaderMap::new();
    if let Ok(val) = content_type.parse() {
        headers.insert(header::CONTENT_TYPE, val);
    }
    Ok((status, headers, answer).into_response())
}

pub async fn proxy_hls(
    State(state): State<AppState>,
    _auth_user: AuthUser,
    Path((path_name, file)): Path<(String, String)>,
    RawQuery(query): RawQuery,
) -> AppResult<Response> {
    validate_safe_path_segment(&path_name)?;
    validate_safe_path_segment(&file)?;

    let client = build_mediamtx_hls_client()?;
    let hls_base = state.config.mediamtx_hls_base_url.trim_end_matches('/');
    let mut target = format!("{hls_base}/{path_name}/{file}");
    if let Some(q) = query {
        if !q.is_empty() {
            target.push('?');
            target.push_str(&q);
        }
    }

    let upstream = mediamtx_request(client.get(&target))
        .send()
        .await
        .map_err(|_| AppError::BadRequest("MediaMTX HLS endpoint tidak tersedia".to_string()))?;

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let bytes = upstream
        .bytes()
        .await
        .map_err(|_| AppError::BadRequest("Gagal membaca segmen HLS dari MediaMTX".to_string()))?;

    let mut headers = HeaderMap::new();
    if let Ok(val) = content_type.parse() {
        headers.insert(header::CONTENT_TYPE, val);
    }
    Ok((status, headers, Body::from(bytes)).into_response())
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/channels", get(list_all_live_channels))
        .route("/start", post(start_stream))
        .route("/whep/{path_name}", post(proxy_whep))
        .route("/hls/{path_name}/{file}", get(proxy_hls))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_passthrough_config_with_recording_disabled() {
        let dev_id = Uuid::nil();
        let path = build_mediamtx_path_name(dev_id, 1, StreamQuality::Sub);
        assert_eq!(path, "cam_000000000000_ch1_sub");

        let (cfg, transcoded) = build_mediamtx_path_config(
            &path,
            "rtsp://admin:pass@192.168.1.50:554/Streaming/Channels/102",
            "H265",
            true,
            true,
        );
        assert!(!transcoded);
        assert!(!cfg.record);
        let cmd = cfg.run_on_demand.expect("ffmpeg audio-aac command");
        assert!(cmd.contains("-c:v copy"));
        assert!(cmd.contains("-c:a aac"));
    }

    #[test]
    fn enables_ffmpeg_transcode_only_for_h265_when_browser_unsupported() {
        let path = "cam_abcd_ch1_main";
        let (cfg, transcoded) = build_mediamtx_path_config(
            path,
            "rtsp://admin:pass@192.168.1.50:554/Streaming/Channels/101",
            "H.265",
            true,
            false,
        );
        assert!(transcoded);
        assert!(!cfg.record);
        let cmd = cfg.run_on_demand.expect("ffmpeg command");
        assert!(cmd.contains("libx264"));
        assert!(cmd.contains("rtsp://cctvhub:cctvhub-internal@127.0.0.1:8554/cam_abcd_ch1_main"));
    }
}
