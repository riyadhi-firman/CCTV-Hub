pub mod dahua;
pub mod http_auth;
pub mod isapi;
pub mod onvif;
pub mod rtsp;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use zeroize::Zeroize;

#[derive(Debug, Clone, Zeroize)]
#[zeroize(drop)]
pub struct DeviceCredentials {
    pub host: String,
    pub port: u16,
    pub rtsp_port: u16,
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceSystemInfo {
    pub protocol: String,
    pub brand: Option<String>,
    pub model: Option<String>,
    pub serial_number: Option<String>,
    pub firmware_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedChannel {
    pub channel_number: i32,
    pub external_token: Option<String>,
    pub name: String,
    pub codec: String,
    pub resolution: Option<String>,
    pub fps: Option<i32>,
    pub main_stream_url: String,
    pub sub_stream_url: String,
    pub ptz_supported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordingSegment {
    pub start_time: DateTime<Utc>,
    pub end_time: DateTime<Utc>,
    pub playback_rtsp_url: String,
    pub recording_token: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PtzCommand {
    PanLeft,
    PanRight,
    TiltUp,
    TiltDown,
    ZoomIn,
    ZoomOut,
    Stop,
}

#[derive(Debug, Error)]
pub enum DriverError {
    #[error("Authentication failed on device")]
    AuthenticationFailed,
    #[error("Connection timeout or unreachable")]
    Unreachable,
    #[error("Unsupported capability: {0}")]
    Unsupported(String),
    #[error("Protocol parse error: {0}")]
    ParseError(String),
}

/// Core abstraction implemented by OnvifDriver, HikvisionIsapiDriver, DahuaDriver, GenericRtspDriver.
#[async_trait]
pub trait DeviceDriver: Send + Sync {
    fn protocol_name(&self) -> &'static str;
    async fn probe_info(&self, creds: &DeviceCredentials) -> Result<DeviceSystemInfo, DriverError>;
    async fn detect_channels(
        &self,
        creds: &DeviceCredentials,
    ) -> Result<Vec<DetectedChannel>, DriverError>;
    async fn fetch_snapshot(
        &self,
        creds: &DeviceCredentials,
        channel_number: i32,
    ) -> Result<Vec<u8>, DriverError>;
    async fn query_recordings(
        &self,
        _creds: &DeviceCredentials,
        _channel_number: i32,
        _from: DateTime<Utc>,
        _to: DateTime<Utc>,
    ) -> Result<Vec<RecordingSegment>, DriverError> {
        Err(DriverError::Unsupported(
            "Playback query implemented in Milestone M4".to_string(),
        ))
    }
    async fn ptz_control(
        &self,
        _creds: &DeviceCredentials,
        _channel_token: &str,
        _cmd: PtzCommand,
        _speed: f32,
    ) -> Result<(), DriverError> {
        Err(DriverError::Unsupported(
            "PTZ implemented in Milestone M5".to_string(),
        ))
    }
}

pub fn driver_for_protocol(protocol: &str) -> Box<dyn DeviceDriver> {
    match protocol {
        "onvif" => Box::new(onvif::OnvifDriver),
        "isapi" => Box::new(isapi::HikvisionIsapiDriver),
        "dahua" => Box::new(dahua::DahuaDriver),
        _ => Box::new(rtsp::GenericRtspDriver),
    }
}

/// Auto-detect protocol in strict priority order:
/// ONVIF -> Hikvision ISAPI -> Dahua HTTP API -> Generic RTSP.
pub async fn auto_probe_device(
    preferred_protocol: &str,
    creds: &DeviceCredentials,
) -> Result<(Box<dyn DeviceDriver>, DeviceSystemInfo, Vec<DetectedChannel>), DriverError> {
    if preferred_protocol != "auto" {
        let driver = driver_for_protocol(preferred_protocol);
        let info = driver.probe_info(creds).await?;
        let channels = driver.detect_channels(creds).await?;
        return Ok((driver, info, channels));
    }

    let order: [&str; 4] = ["onvif", "isapi", "dahua", "rtsp"];
    let mut saw_auth_err = false;

    for proto in order {
        let driver = driver_for_protocol(proto);
        match driver.probe_info(creds).await {
            Ok(info) => {
                let channels = driver.detect_channels(creds).await.unwrap_or_default();
                return Ok((driver, info, channels));
            }
            Err(DriverError::AuthenticationFailed) => {
                saw_auth_err = true;
            }
            Err(_) => continue,
        }
    }

    if saw_auth_err {
        Err(DriverError::AuthenticationFailed)
    } else {
        Err(DriverError::Unreachable)
    }
}
