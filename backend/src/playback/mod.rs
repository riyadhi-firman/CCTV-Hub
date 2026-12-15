use crate::{
    auth::{access::can_access_channel, middleware::AuthUser},
    crypto::decrypt_device_secret,
    drivers::{
        driver_for_protocol,
        http_auth::{attach_rtsp_credentials, sanitize_url_no_credentials},
        DeviceCredentials, DriverError,
    },
    error::{AppError, AppResult},
    state::AppState,
    streaming::is_hevc_codec,
};
use axum::{
    extract::State,
    routing::post,
    Json, Router,
};
use chrono::{DateTime, Utc};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use std::time::Duration;
use utoipa::ToSchema;
use uuid::Uuid;

const MEDIAMTX_USER: &str = "cctvhub";
const MEDIAMTX_PASSWORD: &str = "cctvhub-internal";

fn mediamtx_request(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    request.basic_auth(MEDIAMTX_USER, Some(MEDIAMTX_PASSWORD))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PlaybackSearchRequest {
    pub channel_id: Uuid,
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RecordingSegmentPublic {
    pub segment_id: String,
    pub start_time: DateTime<Utc>,
    pub end_time: DateTime<Utc>,
    pub duration_secs: i64,
    pub recording_token: Option<String>,
    pub playback_preview: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PlaybackSearchResponse {
    pub channel_id: Uuid,
    pub device_name: String,
    pub channel_name: String,
    pub protocol: String,
    pub segments: Vec<RecordingSegmentPublic>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct StartPlaybackRequest {
    pub channel_id: Uuid,
    pub seek_time: DateTime<Utc>,
    pub end_time: DateTime<Utc>,
    #[serde(default = "default_speed")]
    pub speed: f32,
    #[serde(default = "default_true")]
    pub browser_supports_h265: bool,
}

fn default_speed() -> f32 {
    1.0
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PlaybackSessionResponse {
    pub channel_id: Uuid,
    pub path_name: String,
    pub seek_time: DateTime<Utc>,
    pub end_time: DateTime<Utc>,
    pub speed: f32,
    pub codec: String,
    pub transcoded: bool,
    pub whep_url: String,
    pub hls_url: String,
}

#[derive(Debug, FromRow)]
struct ChannelPlaybackRow {
    id: Uuid,
    device_id: Uuid,
    device_name: String,
    host: String,
    port: i32,
    rtsp_port: i32,
    protocol: String,
    username: String,
    encrypted_password: String,
    channel_number: i32,
    external_token: Option<String>,
    channel_name: String,
    codec: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaMtxPlaybackPathConfig {
    pub source: String,
    pub source_on_demand: bool,
    pub source_on_demand_start_timeout: String,
    pub source_on_demand_close_after: String,
    pub rtsp_transport: String,
    pub record: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_on_demand: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_on_demand_close_after: Option<String>,
}

pub fn build_playback_rtsp_url(
    protocol: &str,
    host: &str,
    rtsp_port: u16,
    channel_number: i32,
    external_token: Option<&str>,
    seek_time: DateTime<Utc>,
    end_time: DateTime<Utc>,
) -> String {
    match protocol {
        "isapi" => {
            let track_id = channel_number * 100 + 1;
            format!(
                "rtsp://{host}:{rtsp_port}/Streaming/tracks/{track_id}?starttime={}&endtime={}",
                seek_time.format("%Y%m%dT%H%M%SZ"),
                end_time.format("%Y%m%dT%H%M%SZ")
            )
        }
        "dahua" => format!(
            "rtsp://{host}:{rtsp_port}/cam/playback?channel={channel_number}&starttime={}&endtime={}",
            seek_time.format("%Y_%m_%d_%H_%M_%S"),
            end_time.format("%Y_%m_%d_%H_%M_%S")
        ),
        _ => {
            let token = external_token.unwrap_or("ch1");
            format!(
                "rtsp://{host}:{rtsp_port}/onvif/replay/{token}?starttime={}&endtime={}",
                seek_time.format("%Y%m%dT%H%M%SZ"),
                end_time.format("%Y%m%dT%H%M%SZ")
            )
        }
    }
}

pub fn build_playback_path_name(
    device_id: Uuid,
    channel_number: i32,
    seek_time: DateTime<Utc>,
    speed: f32,
) -> String {
    let short_dev = device_id.simple().to_string();
    let prefix = &short_dev[..12];
    let mut hasher = Sha256::new();
    hasher.update(format!("{}:{}:{}", channel_number, seek_time.timestamp(), speed));
    let digest = hex::encode(hasher.finalize());
    format!("pb_{prefix}_ch{channel_number}_{}", &digest[..10])
}

pub fn build_mediamtx_playback_config(
    path_name: &str,
    upstream_rtsp_with_auth: &str,
    codec: &str,
    speed: f32,
    enable_h265_transcode: bool,
    browser_supports_h265: bool,
) -> (MediaMtxPlaybackPathConfig, bool) {
    let needs_h265_transcode =
        enable_h265_transcode && !browser_supports_h265 && is_hevc_codec(codec);
    let needs_speed_scale = (speed - 1.0).abs() > 0.05;

    if needs_h265_transcode || needs_speed_scale {
        let vf_filter = if needs_speed_scale {
            format!("-vf \"setpts=PTS/{speed:.2}\" ")
        } else {
            String::new()
        };
        let audio_flags = if needs_speed_scale {
            "-an"
        } else {
            "-map 0:v:0 -map 0:a? -c:a aac -b:a 64k -ar 16000 -ac 1"
        };
        let cmd = format!(
            "ffmpeg -hide_banner -loglevel error -rtsp_transport tcp -i \"{upstream_rtsp_with_auth}\" {vf_filter}-c:v libx264 -preset ultrafast -tune zerolatency {audio_flags} -f rtsp rtsp://cctvhub:cctvhub-internal@127.0.0.1:8554/{path_name}"
        );
        (
            MediaMtxPlaybackPathConfig {
                source: "publisher".to_string(),
                source_on_demand: false,
                source_on_demand_start_timeout: "10s".to_string(),
                source_on_demand_close_after: "15s".to_string(),
                rtsp_transport: "tcp".to_string(),
                record: false,
                run_on_demand: Some(cmd),
                run_on_demand_close_after: Some("15s".to_string()),
            },
            true,
        )
    } else {
        let cmd = format!(
            "ffmpeg -hide_banner -loglevel error -rtsp_transport tcp -i \"{upstream_rtsp_with_auth}\" -map 0:v:0 -map 0:a? -c:v copy -c:a aac -b:a 64k -ar 16000 -ac 1 -f rtsp rtsp://cctvhub:cctvhub-internal@127.0.0.1:8554/{path_name}"
        );
        (
            MediaMtxPlaybackPathConfig {
                source: "publisher".to_string(),
                source_on_demand: false,
                source_on_demand_start_timeout: "10s".to_string(),
                source_on_demand_close_after: "15s".to_string(),
                rtsp_transport: "tcp".to_string(),
                record: false,
                run_on_demand: Some(cmd),
                run_on_demand_close_after: Some("15s".to_string()),
            },
            false,
        )
    }
}

fn map_driver_err(err: DriverError) -> AppError {
    match err {
        DriverError::AuthenticationFailed => {
            AppError::BadRequest("Autentikasi perangkat ditolak saat query rekaman".to_string())
        }
        DriverError::Unreachable => {
            AppError::BadRequest("Perangkat DVR/NVR tidak dapat dijangkau".to_string())
        }
        DriverError::Unsupported(m) | DriverError::ParseError(m) => AppError::BadRequest(m),
    }
}

#[utoipa::path(
    post,
    path = "/api/v1/playback/search",
    request_body = PlaybackSearchRequest,
    responses((status = 200, body = PlaybackSearchResponse)),
    security(("bearer_auth" = []))
)]
pub async fn search_recordings(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<PlaybackSearchRequest>,
) -> AppResult<Json<PlaybackSearchResponse>> {
    if !can_access_channel(&state, &auth_user, payload.channel_id).await? { return Err(AppError::Forbidden); }
    if payload.to <= payload.from {
        return Err(AppError::BadRequest(
            "Waktu akhir harus lebih besar dari waktu mulai".to_string(),
        ));
    }
    if (payload.to - payload.from).num_days() > 7 {
        return Err(AppError::BadRequest(
            "Rentang pencarian maksimal 7 hari per query".to_string(),
        ));
    }

    let row = sqlx::query_as::<_, ChannelPlaybackRow>(
        r#"
        SELECT c.id, c.device_id, d.name AS device_name, d.host, d.port, d.rtsp_port,
               d.protocol, d.username, d.encrypted_password, c.channel_number,
               c.external_token, c.name AS channel_name, c.codec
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

    let driver = driver_for_protocol(effective_proto);
    let raw_segments = driver
        .query_recordings(&creds, row.channel_number, payload.from, payload.to)
        .await
        .map_err(map_driver_err)?;

    let segments = raw_segments
        .into_iter()
        .enumerate()
        .filter_map(|(idx, seg)| {
            let start_time = seg.start_time.max(payload.from);
            let end_time = seg.end_time.min(payload.to);
            (end_time > start_time).then(|| RecordingSegmentPublic {
                segment_id: format!("seg_{}_{}", start_time.timestamp(), idx),
                duration_secs: (end_time - start_time).num_seconds(),
                start_time,
                end_time,
                recording_token: seg.recording_token,
                playback_preview: sanitize_url_no_credentials(&seg.playback_rtsp_url),
            })
        })
        .collect();

    Ok(Json(PlaybackSearchResponse {
        channel_id: row.id,
        device_name: row.device_name,
        channel_name: row.channel_name,
        protocol: effective_proto.to_string(),
        segments,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/playback/start",
    request_body = StartPlaybackRequest,
    responses((status = 200, body = PlaybackSessionResponse)),
    security(("bearer_auth" = []))
)]
pub async fn start_playback(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(payload): Json<StartPlaybackRequest>,
) -> AppResult<Json<PlaybackSessionResponse>> {
    if !can_access_channel(&state, &auth_user, payload.channel_id).await? { return Err(AppError::Forbidden); }
    if payload.end_time <= payload.seek_time {
        return Err(AppError::BadRequest(
            "Waktu akhir playback harus lebih besar dari waktu seek".to_string(),
        ));
    }
    if !(0.5..=8.0).contains(&payload.speed) {
        return Err(AppError::BadRequest(
            "Kecepatan playback harus antara 0.5x hingga 8x".to_string(),
        ));
    }

    let row = sqlx::query_as::<_, ChannelPlaybackRow>(
        r#"
        SELECT c.id, c.device_id, d.name AS device_name, d.host, d.port, d.rtsp_port,
               d.protocol, d.username, d.encrypted_password, c.channel_number,
               c.external_token, c.name AS channel_name, c.codec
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

    let effective_proto = if row.protocol == "auto" {
        "onvif"
    } else {
        row.protocol.as_str()
    };

    let raw_pb_url = build_playback_rtsp_url(
        effective_proto,
        &row.host,
        row.rtsp_port as u16,
        row.channel_number,
        row.external_token.as_deref(),
        payload.seek_time,
        payload.end_time,
    );
    let upstream_with_auth = attach_rtsp_credentials(&raw_pb_url, &row.username, &password);
    let path_name = build_playback_path_name(
        row.device_id,
        row.channel_number,
        payload.seek_time,
        payload.speed,
    );

    let (mtx_cfg, transcoded) = build_mediamtx_playback_config(
        &path_name,
        &upstream_with_auth,
        &row.codec,
        payload.speed,
        state.config.enable_h265_transcode,
        payload.browser_supports_h265,
    );

    let client = Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Failed to build MediaMTX HTTP client: {e}")))?;

    let api_base = state.config.mediamtx_api_url.trim_end_matches('/');
    let add_url = format!("{api_base}/v3/config/paths/add/{path_name}");
    let add_resp = mediamtx_request(client.post(&add_url)).json(&mtx_cfg).send().await;

    match add_resp {
        Ok(r) if r.status().is_success() => {}
        Ok(r) if r.status() == reqwest::StatusCode::BAD_REQUEST || r.status() == reqwest::StatusCode::CONFLICT => {
            let patch_url = format!("{api_base}/v3/config/paths/patch/{path_name}");
            let patch_resp = mediamtx_request(client.patch(&patch_url))
                .json(&mtx_cfg)
                .send()
                .await
                .map_err(|_| AppError::BadRequest("MediaMTX sidecar tidak dapat dijangkau".to_string()))?;
            if !patch_resp.status().is_success() {
                return Err(AppError::BadRequest(
                    "Gagal memperbarui jalur playback di MediaMTX".to_string(),
                ));
            }
        }
        _ => {
            return Err(AppError::BadRequest(
                "MediaMTX sidecar tidak dapat dijangkau".to_string(),
            ));
        }
    }

    Ok(Json(PlaybackSessionResponse {
        channel_id: row.id,
        path_name: path_name.clone(),
        seek_time: payload.seek_time,
        end_time: payload.end_time,
        speed: payload.speed,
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

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/search", post(search_recordings))
        .route("/start", post(start_playback))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_playback_rtsp_urls_and_no_record_config() {
        let seek = DateTime::parse_from_rfc3339("2026-12-12T08:00:00Z")
            .expect("valid")
            .with_timezone(&Utc);
        let end = DateTime::parse_from_rfc3339("2026-12-12T09:00:00Z")
            .expect("valid")
            .with_timezone(&Utc);

        let isapi_url = build_playback_rtsp_url("isapi", "192.168.1.64", 554, 2, None, seek, end);
        assert_eq!(
            isapi_url,
            "rtsp://192.168.1.64:554/Streaming/tracks/201?starttime=20261212T080000Z&endtime=20261212T090000Z"
        );

        let dahua_url = build_playback_rtsp_url("dahua", "192.168.1.108", 554, 1, None, seek, end);
        assert_eq!(
            dahua_url,
            "rtsp://192.168.1.108:554/cam/playback?channel=1&starttime=2026_12_12_08_00_00&endtime=2026_12_12_09_00_00"
        );

        let (cfg, transcoded) =
            build_mediamtx_playback_config("pb_test", &isapi_url, "H264", 4.0, true, true);
        assert!(transcoded);
        assert!(!cfg.record);
        assert!(cfg.run_on_demand.unwrap_or_default().contains("setpts=PTS/4.00"));
    }
}
