use crate::{
    auth::{access::can_access_channel, middleware::AuthUser, models::UserRole},
    db::DbPool,
    error::{AppError, AppResult},
    state::AppState,
};
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::HeaderMap,
    response::Response,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use jsonwebtoken::{decode, DecodingKey, Validation};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use tokio::sync::broadcast;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, FromRow, ToSchema)]
pub struct DeviceEventPublic {
    pub id: Uuid,
    pub device_id: Uuid,
    pub device_name: String,
    pub channel_id: Option<Uuid>,
    pub event_type: String,
    pub severity: String,
    pub message: String,
    pub acknowledged: bool,
    pub occurred_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct EventsQuery {
    pub limit: Option<i64>,
    pub acknowledged: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct WsAuthQuery {
    pub token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Claims {
    sub: Uuid,
    username: String,
    role: UserRole,
}

pub async fn record_and_broadcast_event(
    db: &DbPool,
    event_tx: &broadcast::Sender<DeviceEventPublic>,
    device_id: Uuid,
    device_name: &str,
    channel_id: Option<Uuid>,
    event_type: &str,
    severity: &str,
    message: &str,
) -> Option<DeviceEventPublic> {
    let id = Uuid::new_v4();
    let now = Utc::now();

    let res = sqlx::query(
        r#"
        INSERT INTO device_events (id, device_id, channel_id, event_type, severity, message, acknowledged, occurred_at)
        VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7)
        "#,
    )
    .bind(id)
    .bind(device_id)
    .bind(channel_id)
    .bind(event_type)
    .bind(severity)
    .bind(message)
    .bind(now)
    .execute(db)
    .await;

    if let Err(err) = res {
        tracing::warn!(error = %err, "Failed to persist device event");
        return None;
    }

    let evt = DeviceEventPublic {
        id,
        device_id,
        device_name: device_name.to_string(),
        channel_id,
        event_type: event_type.to_string(),
        severity: severity.to_string(),
        message: message.to_string(),
        acknowledged: false,
        occurred_at: now,
    };

    let _ = event_tx.send(evt.clone());
    Some(evt)
}

#[utoipa::path(
    get,
    path = "/api/v1/events",
    responses((status = 200, body = Vec<DeviceEventPublic>)),
    security(("bearer_auth" = []))
)]
pub async fn list_events(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Query(query): Query<EventsQuery>,
) -> AppResult<Json<Vec<DeviceEventPublic>>> {
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let rows = sqlx::query_as::<_, DeviceEventPublic>(
        r#"
        SELECT e.id, e.device_id, d.name AS device_name, e.channel_id,
               e.event_type, e.severity, e.message, e.acknowledged, e.occurred_at
        FROM device_events e
        INNER JOIN devices d ON d.id = e.device_id
        WHERE ($1 IS NULL OR e.acknowledged = $1)
        ORDER BY e.occurred_at DESC
        LIMIT $2
        "#,
    )
    .bind(query.acknowledged)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    let mut visible = Vec::new();
    for row in rows {
        if let Some(channel_id) = row.channel_id {
            if can_access_channel(&state, &auth_user, channel_id).await? { visible.push(row); }
        } else if auth_user.is_admin() {
            visible.push(row);
        }
    }
    Ok(Json(visible))
}

#[utoipa::path(
    post,
    path = "/api/v1/events/{id}/ack",
    params(("id" = Uuid, Path, description = "ID event")),
    responses((status = 200, body = DeviceEventPublic)),
    security(("bearer_auth" = []))
)]
pub async fn acknowledge_event(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<DeviceEventPublic>> {
    if !auth_user.can_write() {
        return Err(AppError::Forbidden);
    }
    let event_channel = sqlx::query_scalar::<_, Option<Uuid>>("SELECT channel_id FROM device_events WHERE id = $1")
        .bind(id).fetch_optional(&state.db).await?
        .ok_or_else(|| AppError::NotFound("Event tidak ditemukan".to_string()))?;
    if let Some(channel_id) = event_channel {
        if !can_access_channel(&state, &auth_user, channel_id).await? { return Err(AppError::Forbidden); }
    } else if !auth_user.is_admin() { return Err(AppError::Forbidden); }

    let updated = sqlx::query(
        r#"
        UPDATE device_events
        SET acknowledged = TRUE
        WHERE id = $1
        "#,
    )
    .bind(id)
    .execute(&state.db)
    .await?;

    if updated.rows_affected() == 0 {
        return Err(AppError::NotFound("Event tidak ditemukan".to_string()));
    }

    let row = sqlx::query_as::<_, DeviceEventPublic>(
        r#"
        SELECT e.id, e.device_id, d.name AS device_name, e.channel_id,
               e.event_type, e.severity, e.message, e.acknowledged, e.occurred_at
        FROM device_events e
        INNER JOIN devices d ON d.id = e.device_id
        WHERE e.id = $1
        "#,
    )
    .bind(id)
    .fetch_one(&state.db)
    .await?;

    Ok(Json(row))
}

pub async fn ws_events_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<WsAuthQuery>,
) -> AppResult<Response> {
    let bearer = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(str::to_string);

    let token = bearer
        .or(query.token)
        .ok_or(AppError::Unauthorized)?;

    let mut validation = Validation::default();
    validation.validate_exp = true;
    let decoded = decode::<Claims>(
        &token,
        &DecodingKey::from_secret(state.config.jwt_secret.as_bytes()),
        &validation,
    )
    .map_err(|_| AppError::Unauthorized)?;

    let _ = (decoded.claims.sub, decoded.claims.username, decoded.claims.role);
    let rx = state.event_tx.subscribe();
    Ok(ws.on_upgrade(move |socket| handle_ws_socket(socket, rx)))
}

async fn handle_ws_socket(mut socket: WebSocket, mut rx: broadcast::Receiver<DeviceEventPublic>) {
    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Ok(evt) => {
                        if let Ok(json) = serde_json::to_string(&evt) {
                            if socket.send(Message::Text(json.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Ping(p))) => {
                        if socket.send(Message::Pong(p)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(list_events))
        .route("/{id}/ack", post(acknowledge_event))
        .route("/ws", get(ws_events_handler))
}
