pub mod channels;
pub mod handlers;
pub mod models;

use crate::state::AppState;
use axum::{
    routing::{get, post},
    Router,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(handlers::list_devices).post(handlers::create_device))
        .route("/probe", post(channels::probe_device_connection))
        .route("/probe-snapshot", post(channels::probe_snapshot))
        .route("/wizard-save", post(channels::wizard_save_device))
        .route(
            "/{id}",
            get(handlers::get_device)
                .patch(handlers::update_device)
                .delete(handlers::delete_device),
        )
        .route("/{id}/channels", get(channels::list_device_channels))
        .route(
            "/{id}/channels/{channel_number}/snapshot",
            get(channels::get_channel_snapshot),
        )
        .route("/{id}/resync/preview", post(channels::resync_preview))
        .route("/{id}/resync/apply", post(channels::resync_apply))
}
