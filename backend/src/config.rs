use anyhow::{Context, Result};
use figment::{providers::Env, Figment};
use ipnet::IpNet;
use rand::RngCore;
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct AppConfig {
    #[serde(default = "default_host")]
    pub server_host: String,
    #[serde(default = "default_port")]
    pub server_port: u16,
    #[serde(default = "default_database_url")]
    pub database_url: String,
    #[serde(default)]
    pub jwt_secret: String,
    #[serde(default)]
    pub device_encryption_key: String,
    #[serde(default)]
    pub cctv_admin_password: Option<String>,
    #[serde(default = "default_cors_origins")]
    pub cors_allowed_origins: String,
    #[serde(default = "default_allowed_cidrs")]
    pub allowed_device_cidrs: String,
    #[serde(default = "default_rate_limit_attempts")]
    pub login_rate_limit_max_attempts: u32,
    #[serde(default = "default_rate_limit_window")]
    pub login_rate_limit_window_secs: u64,
    #[serde(default = "default_mediamtx_api_url")]
    pub mediamtx_api_url: String,
    #[serde(default = "default_mediamtx_whep_base_url")]
    pub mediamtx_whep_base_url: String,
    #[serde(default = "default_mediamtx_hls_base_url")]
    pub mediamtx_hls_base_url: String,
    #[serde(default)]
    pub enable_h265_transcode: bool,
    #[serde(default = "default_health_check_interval")]
    pub health_check_interval_secs: u64,
}

fn default_host() -> String {
    "0.0.0.0".to_string()
}

fn default_port() -> u16 {
    8080
}

fn default_database_url() -> String {
    "postgres://cctvhub:change_me_db_password@localhost:5432/cctvhub".to_string()
}

fn default_cors_origins() -> String {
    "http://localhost:3000,http://localhost:5173,http://localhost,https://localhost,capacitor://localhost".to_string()
}

fn default_allowed_cidrs() -> String {
    "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16".to_string()
}

fn default_rate_limit_attempts() -> u32 {
    5
}

fn default_rate_limit_window() -> u64 {
    60
}

fn default_mediamtx_api_url() -> String {
    "http://localhost:9997".to_string()
}

fn default_mediamtx_whep_base_url() -> String {
    "http://localhost:8889".to_string()
}

fn default_mediamtx_hls_base_url() -> String {
    "http://localhost:8888".to_string()
}

fn default_health_check_interval() -> u64 {
    30
}

impl AppConfig {
    pub fn load() -> Result<Self> {
        let _ = dotenvy::dotenv();
        let mut cfg: Self = Figment::new()
            .merge(Env::raw())
            .extract()
            .context("Failed to parse configuration from environment")?;

        if cfg.jwt_secret.trim().is_empty() {
            let mut key = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut key);
            cfg.jwt_secret = hex::encode(key);
            tracing::warn!(
                "JWT_SECRET not set; generated ephemeral in-memory secret for this session"
            );
        }

        if cfg.device_encryption_key.trim().is_empty() {
            let mut key = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut key);
            cfg.device_encryption_key = hex::encode(key);
            tracing::warn!(
                "DEVICE_ENCRYPTION_KEY not set; generated ephemeral in-memory key (persisted device passwords will not decrypt across restarts)"
            );
        }

        Ok(cfg)
    }

    pub fn parsed_allowed_cidrs(&self) -> Result<Vec<IpNet>> {
        self.allowed_device_cidrs
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                s.parse::<IpNet>()
                    .with_context(|| format!("Invalid CIDR in ALLOWED_DEVICE_CIDRS: {s}"))
            })
            .collect()
    }

    pub fn parsed_cors_origins(&self) -> Vec<String> {
        self.cors_allowed_origins
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect()
    }

    pub fn decode_encryption_key(&self) -> Result<[u8; 32]> {
        let raw = self.device_encryption_key.trim();
        let bytes = if raw.len() == 64 {
            hex::decode(raw).context("DEVICE_ENCRYPTION_KEY hex decode failed")?
        } else {
            use base64::Engine as _;
            base64::engine::general_purpose::STANDARD
                .decode(raw)
                .context("DEVICE_ENCRYPTION_KEY must be 64-char hex or base64 32-byte key")?
        };
        if bytes.len() != 32 {
            anyhow::bail!(
                "DEVICE_ENCRYPTION_KEY must decode to exactly 32 bytes, got {}",
                bytes.len()
            );
        }
        let mut arr = [0u8; 32];
        arr.copy_from_slice(&bytes);
        Ok(arr)
    }
}
