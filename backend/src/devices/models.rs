use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;
use validator::Validate;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum DeviceProtocol {
    Auto,
    Onvif,
    Isapi,
    Dahua,
    Rtsp,
}

impl DeviceProtocol {
    pub fn as_str(&self) -> &'static str {
        match self {
            DeviceProtocol::Auto => "auto",
            DeviceProtocol::Onvif => "onvif",
            DeviceProtocol::Isapi => "isapi",
            DeviceProtocol::Dahua => "dahua",
            DeviceProtocol::Rtsp => "rtsp",
        }
    }

    pub fn from_db(raw: &str) -> Self {
        match raw {
            "onvif" => DeviceProtocol::Onvif,
            "isapi" => DeviceProtocol::Isapi,
            "dahua" => DeviceProtocol::Dahua,
            "rtsp" => DeviceProtocol::Rtsp,
            _ => DeviceProtocol::Auto,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DeviceStatus {
    Pending,
    Online,
    Offline,
    AuthError,
}

impl DeviceStatus {
    pub fn from_db(raw: &str) -> Self {
        match raw {
            "online" => DeviceStatus::Online,
            "offline" => DeviceStatus::Offline,
            "auth_error" => DeviceStatus::AuthError,
            _ => DeviceStatus::Pending,
        }
    }
}

/// Public device representation.
/// Security invariant: NEVER contains `password` or `encrypted_password`.
#[derive(Debug, Serialize, ToSchema)]
pub struct DevicePublic {
    pub id: Uuid,
    pub name: String,
    pub host: String,
    pub port: i32,
    pub rtsp_port: i32,
    pub protocol: DeviceProtocol,
    pub brand: Option<String>,
    pub model: Option<String>,
    pub serial_number: Option<String>,
    pub firmware_version: Option<String>,
    pub username: String,
    pub has_credentials: bool,
    pub status: DeviceStatus,
    pub channel_count: i64,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, Validate, ToSchema)]
pub struct CreateDeviceRequest {
    #[validate(length(min = 1, max = 128))]
    pub name: String,
    #[validate(length(min = 1, max = 255))]
    pub host: String,
    #[validate(range(min = 1, max = 65535))]
    pub port: i32,
    #[validate(range(min = 1, max = 65535))]
    pub rtsp_port: Option<i32>,
    pub protocol: Option<DeviceProtocol>,
    #[validate(length(max = 64))]
    pub brand: Option<String>,
    #[validate(length(min = 1, max = 128))]
    pub username: String,
    #[validate(length(min = 1, max = 256))]
    pub password: String,
}

#[derive(Debug, Deserialize, Validate, ToSchema)]
pub struct UpdateDeviceRequest {
    #[validate(length(min = 1, max = 128))]
    pub name: Option<String>,
    #[validate(length(min = 1, max = 255))]
    pub host: Option<String>,
    #[validate(range(min = 1, max = 65535))]
    pub port: Option<i32>,
    #[validate(range(min = 1, max = 65535))]
    pub rtsp_port: Option<i32>,
    pub protocol: Option<DeviceProtocol>,
    #[validate(length(max = 64))]
    pub brand: Option<String>,
    #[validate(length(min = 1, max = 128))]
    pub username: Option<String>,
    #[validate(length(min = 1, max = 256))]
    pub password: Option<String>,
}
