pub mod access;
pub mod handlers;
pub mod middleware;
pub mod models;

use crate::state::AppState;
use axum::{
    routing::{get, post},
    Router,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/bootstrap-status", get(handlers::bootstrap_status))
        .route("/bootstrap", post(handlers::bootstrap_admin))
        .route("/login", post(handlers::login))
        .route("/refresh", post(handlers::refresh))
        .route("/logout", post(handlers::logout))
        .route("/me", get(handlers::me))
}
