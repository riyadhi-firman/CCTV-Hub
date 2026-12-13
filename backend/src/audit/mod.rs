use crate::{
    auth::middleware::AuthUser,
    db::DbPool,
    error::{AppError, AppResult},
};
use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::state::AppState;

#[derive(Debug, Serialize, FromRow, ToSchema)]
pub struct AuditLogEntry {
    pub id: Uuid,
    pub actor_user_id: Option<Uuid>,
    pub actor_username: String,
    pub action: String,
    pub target_type: String,
    pub target_id: Option<String>,
    pub summary: String,
    pub source_ip: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct AuditQuery {
    pub limit: Option<i64>,
    pub action: Option<String>,
    pub actor: Option<String>,
}

pub async fn record_audit(
    db: &DbPool,
    actor_user_id: Option<Uuid>,
    actor_username: &str,
    action: &str,
    target_type: &str,
    target_id: Option<&str>,
    summary: &str,
    source_ip: Option<&str>,
) {
    let id = Uuid::new_v4();
    let res = sqlx::query(
        r#"
        INSERT INTO audit_logs (id, actor_user_id, actor_username, action, target_type, target_id, summary, source_ip)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(id)
    .bind(actor_user_id)
    .bind(actor_username)
    .bind(action)
    .bind(target_type)
    .bind(target_id)
    .bind(summary)
    .bind(source_ip)
    .execute(db)
    .await;

    if let Err(err) = res {
        tracing::error!(error = %err, action = action, target_type = target_type, target_id = ?target_id, "CRITICAL: failed to persist audit log entry");
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/audit-logs",
    responses((status = 200, body = Vec<AuditLogEntry>)),
    security(("bearer_auth" = []))
)]
pub async fn list_audit_logs(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Query(query): Query<AuditQuery>,
) -> AppResult<Json<Vec<AuditLogEntry>>> {
    if !auth_user.is_admin() {
        return Err(AppError::Forbidden);
    }

    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let action_filter = query
        .action
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));
    let actor_filter = query
        .actor
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));

    let rows = sqlx::query_as::<_, AuditLogEntry>(
        r#"
        SELECT id, actor_user_id, actor_username, action, target_type, target_id, summary, source_ip, created_at
        FROM audit_logs
        WHERE ($1 IS NULL OR LOWER(action) LIKE LOWER($1))
          AND ($2 IS NULL OR LOWER(actor_username) LIKE LOWER($2))
        ORDER BY created_at DESC
        LIMIT $3
        "#,
    )
    .bind(action_filter)
    .bind(actor_filter)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows))
}

pub fn router() -> Router<AppState> {
    Router::new().route("/", get(list_audit_logs))
}
