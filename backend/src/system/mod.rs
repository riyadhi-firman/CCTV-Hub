use crate::{auth::middleware::AuthUser, error::AppResult, state::AppState};
use axum::{routing::get, Json, Router};
use serde::Serialize;
use std::{
    process::Command,
    sync::{Mutex, OnceLock},
};
use utoipa::ToSchema;

#[derive(Debug, Serialize, ToSchema)]
pub struct CpuMetrics {
    pub percent: f64,
    pub cores: usize,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BytesMetrics {
    pub used_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SystemMetrics {
    pub cpu: CpuMetrics,
    pub ram: BytesMetrics,
    pub disk: BytesMetrics,
    pub uptime_secs: u64,
}

static PREV_CPU: OnceLock<Mutex<Option<(u64, u64)>>> = OnceLock::new();

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn read_cpu_metrics() -> CpuMetrics {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);

    let mut percent = 0.0;
    if let Ok(stat) = std::fs::read_to_string("/proc/stat") {
        if let Some(line) = stat.lines().next() {
            let nums: Vec<u64> = line
                .split_whitespace()
                .skip(1)
                .filter_map(|s| s.parse::<u64>().ok())
                .collect();
            if nums.len() >= 4 {
                let idle = nums[3] + nums.get(4).copied().unwrap_or(0);
                let total: u64 = nums.iter().sum();

                let lock = PREV_CPU.get_or_init(|| Mutex::new(None));
                if let Ok(mut prev) = lock.lock() {
                    if let Some((prev_idle, prev_total)) = *prev {
                        if total > prev_total {
                            let d_total = (total - prev_total) as f64;
                            let d_idle = idle.saturating_sub(prev_idle) as f64;
                            percent = ((d_total - d_idle) / d_total * 100.0).clamp(0.0, 100.0);
                        }
                    } else if total > 0 {
                        percent = ((total - idle) as f64 / total as f64 * 100.0).clamp(0.0, 100.0);
                    }
                    *prev = Some((idle, total));
                }
            }
        }
    }

    CpuMetrics {
        percent: round1(percent),
        cores,
    }
}

fn read_ram_metrics() -> BytesMetrics {
    let mut total_kb: u64 = 0;
    let mut avail_kb: Option<u64> = None;
    let mut free_kb: u64 = 0;

    if let Ok(meminfo) = std::fs::read_to_string("/proc/meminfo") {
        for line in meminfo.lines() {
            let mut parts = line.split_whitespace();
            let key = parts.next().unwrap_or("");
            let val = parts.next().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
            match key {
                "MemTotal:" => total_kb = val,
                "MemAvailable:" => avail_kb = Some(val),
                "MemFree:" => free_kb = val,
                _ => {}
            }
        }
    }

    let total_bytes = total_kb.saturating_mul(1024);
    let avail_bytes = avail_kb.unwrap_or(free_kb).saturating_mul(1024);
    let used_bytes = total_bytes.saturating_sub(avail_bytes);
    let percent = if total_bytes > 0 {
        round1(used_bytes as f64 / total_bytes as f64 * 100.0)
    } else {
        0.0
    };

    BytesMetrics {
        used_bytes,
        total_bytes,
        percent,
    }
}

fn read_disk_metrics() -> BytesMetrics {
    // ponytail: shells out to `df -k -P /` to avoid adding `libc` crate; replace with statvfs if libc is added.
    if let Ok(out) = Command::new("df").args(["-k", "-P", "/"]).output() {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            if let Some(line) = stdout.lines().nth(1) {
                let cols: Vec<&str> = line.split_whitespace().collect();
                if cols.len() >= 4 {
                    let total_kb = cols[1].parse::<u64>().unwrap_or(0);
                    let used_kb = cols[2].parse::<u64>().unwrap_or(0);
                    let total_bytes = total_kb.saturating_mul(1024);
                    let used_bytes = used_kb.saturating_mul(1024);
                    let percent = if total_bytes > 0 {
                        round1(used_bytes as f64 / total_bytes as f64 * 100.0)
                    } else {
                        0.0
                    };
                    return BytesMetrics {
                        used_bytes,
                        total_bytes,
                        percent,
                    };
                }
            }
        }
    }
    BytesMetrics {
        used_bytes: 0,
        total_bytes: 0,
        percent: 0.0,
    }
}

fn read_uptime_secs() -> u64 {
    std::fs::read_to_string("/proc/uptime")
        .ok()
        .and_then(|s| s.split_whitespace().next().map(str::to_string))
        .and_then(|v| v.parse::<f64>().ok())
        .map(|f| f as u64)
        .unwrap_or(0)
}

#[utoipa::path(
    get,
    path = "/api/v1/system/metrics",
    tag = "System",
    security(("bearer_auth" = [])),
    responses(
        (status = 200, description = "Metrik CPU, RAM, dan Disk server", body = SystemMetrics),
        (status = 401, description = "Unauthorized")
    )
)]
pub async fn get_system_metrics(_auth: AuthUser) -> AppResult<Json<SystemMetrics>> {
    Ok(Json(SystemMetrics {
        cpu: read_cpu_metrics(),
        ram: read_ram_metrics(),
        disk: read_disk_metrics(),
        uptime_secs: read_uptime_secs(),
    }))
}

pub fn router() -> Router<AppState> {
    Router::new().route("/metrics", get(get_system_metrics))
}
