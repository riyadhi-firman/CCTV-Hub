use crate::{config::AppConfig, db::DbPool, events::DeviceEventPublic};
use ipnet::IpNet;
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{broadcast, Mutex, RwLock};

#[derive(Clone)]
pub struct AppState {
    pub db: DbPool,
    pub config: AppConfig,
    pub device_key: [u8; 32],
    pub allowed_cidrs: Arc<RwLock<Vec<IpNet>>>,
    pub login_limiter: Arc<LoginRateLimiter>,
    pub event_tx: broadcast::Sender<DeviceEventPublic>,
}

pub struct LoginRateLimiter {
    max_attempts: u32,
    window: Duration,
    buckets: Mutex<HashMap<String, Vec<Instant>>>,
}

impl LoginRateLimiter {
    pub fn new(max_attempts: u32, window_secs: u64) -> Self {
        Self {
            max_attempts,
            window: Duration::from_secs(window_secs),
            buckets: Mutex::new(HashMap::new()),
        }
    }

    pub async fn check_and_record(&self, key: &str) -> bool {
        let now = Instant::now();
        let mut buckets = self.buckets.lock().await;
        let entries = buckets.entry(key.to_string()).or_default();
        entries.retain(|ts| now.duration_since(*ts) < self.window);

        if entries.len() >= self.max_attempts as usize {
            return false;
        }
        entries.push(now);
        true
    }

    pub async fn reset(&self, key: &str) {
        let mut buckets = self.buckets.lock().await;
        buckets.remove(key);
    }
}
