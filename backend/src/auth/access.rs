use crate::{auth::middleware::AuthUser, error::AppResult, state::AppState};
use uuid::Uuid;

pub async fn can_access_device(state: &AppState, user: &AuthUser, device_id: Uuid) -> AppResult<bool> {
    if user.is_admin() { return Ok(true); }
    Ok(sqlx::query_scalar::<_, bool>("SELECT EXISTS (SELECT 1 FROM user_device_access WHERE user_id = $1 AND device_id = $2) OR EXISTS (SELECT 1 FROM channels c JOIN user_channel_access ca ON ca.channel_id = c.id WHERE ca.user_id = $1 AND c.device_id = $2)")
        .bind(user.id).bind(device_id).fetch_one(&state.db).await?)
}

pub async fn can_access_channel(state: &AppState, user: &AuthUser, channel_id: Uuid) -> AppResult<bool> {
    if user.is_admin() { return Ok(true); }
    Ok(sqlx::query_scalar::<_, bool>("SELECT EXISTS (SELECT 1 FROM channels c WHERE c.id = $2 AND (EXISTS (SELECT 1 FROM user_device_access da WHERE da.user_id = $1 AND da.device_id = c.device_id) OR EXISTS (SELECT 1 FROM user_channel_access ca WHERE ca.user_id = $1 AND ca.channel_id = c.id)))")
        .bind(user.id).bind(channel_id).fetch_one(&state.db).await?)
}
