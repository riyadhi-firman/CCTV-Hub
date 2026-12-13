pub mod audit;
pub mod auth;
pub mod config;
pub mod crypto;
pub mod db;
pub mod devices;
pub mod discovery;
pub mod drivers;
pub mod error;
pub mod events;
pub mod monitor;
pub mod openapi;
pub mod playback;
pub mod settings;
pub mod ssrf;
pub mod state;
pub mod streaming;
pub mod system;
pub mod users;

use crate::{openapi::ApiDoc, state::AppState};
use axum::{
    http::{header, HeaderValue, Method},
    routing::get,
    Json, Router,
};
use serde::Serialize;
use tower_http::{
    cors::CorsLayer,
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};
use utoipa::OpenApi;
use utoipa_swagger_ui::SwaggerUi;

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    service: &'static str,
    version: &'static str,
}

async fn health_check() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: "cctv-hub-backend",
        version: env!("CARGO_PKG_VERSION"),
    })
}

pub fn build_router(state: AppState) -> Router {
    let allowed_origins: Vec<HeaderValue> = state
        .config
        .parsed_cors_origins()
        .into_iter()
        .filter_map(|origin| origin.parse::<HeaderValue>().ok())
        .collect();

    let cors = CorsLayer::new()
        .allow_origin(allowed_origins)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::ACCEPT])
        .allow_credentials(true);

    let api_v1 = Router::new()
        .route("/health", get(health_check))
        .nest("/auth", auth::router())
        .nest("/users", users::router())
        .nest("/devices", devices::router())
        .nest("/discovery", discovery::router())
        .nest("/streams", streaming::router())
        .nest("/playback", playback::router())
        .nest("/events", events::router())
        .nest("/monitor", monitor::monitor_router())
        .nest("/ptz", monitor::ptz_router())
        .nest("/settings", settings::router())
        .nest("/system", system::router())
        .nest("/audit-logs", audit::router());

    Router::new()
        .route("/health", get(health_check))
        .nest("/api/v1", api_v1)
        .merge(SwaggerUi::new("/api/docs").url("/api/openapi.json", ApiDoc::openapi()))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ))
        .layer(TraceLayer::new_for_http())
        .layer(cors)
        .with_state(state)
}
