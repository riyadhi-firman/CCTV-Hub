use anyhow::Context;
use cctv_hub_backend::{
    build_router,
    config::AppConfig,
    db::init_pool,
    events::DeviceEventPublic,
    monitor::spawn_health_monitor_worker,
    settings::load_effective_allowed_cidrs,
    state::{AppState, LoginRateLimiter},
};
use std::{net::SocketAddr, sync::Arc};
use tokio::{
    signal,
    sync::{broadcast, RwLock},
};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::registry()
        .with(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("cctv_hub_backend=info,tower_http=info")),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let config = AppConfig::load().context("Failed to load application configuration")?;
    let device_key = config.decode_encryption_key()?;

    let db = init_pool(&config.database_url).await?;
    let allowed_cidrs = load_effective_allowed_cidrs(&db, &config).await?;
    let (event_tx, _) = broadcast::channel::<DeviceEventPublic>(256);

    let state = AppState {
        db,
        login_limiter: Arc::new(LoginRateLimiter::new(
            config.login_rate_limit_max_attempts,
            config.login_rate_limit_window_secs,
        )),
        config: config.clone(),
        device_key,
        allowed_cidrs: Arc::new(RwLock::new(allowed_cidrs)),
        event_tx,
    };

    spawn_health_monitor_worker(state.clone());

    let bind_addr: SocketAddr = format!("{}:{}", config.server_host, config.server_port)
        .parse()
        .context("Invalid SERVER_HOST/SERVER_PORT address")?;

    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind(bind_addr)
        .await
        .with_context(|| format!("Failed to bind TCP listener on {bind_addr}"))?;

    tracing::info!(address = %bind_addr, "CCTV Hub Rust backend listening");

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    .context("Server terminated unexpectedly")?;

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(err) = signal::ctrl_c().await {
            tracing::error!(error = %err, "Failed to install Ctrl+C handler");
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match signal::unix::signal(signal::unix::SignalKind::terminate()) {
            Ok(mut sig) => {
                sig.recv().await;
            }
            Err(err) => {
                tracing::error!(error = %err, "Failed to install SIGTERM handler");
            }
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }

    tracing::info!("Graceful shutdown signal received");
}
