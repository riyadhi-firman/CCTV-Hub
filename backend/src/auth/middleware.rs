use crate::{
    auth::models::UserRole,
    error::AppError,
    state::AppState,
};
use axum::{
    extract::FromRequestParts,
    http::{header::AUTHORIZATION, request::Parts},
};
use jsonwebtoken::{decode, DecodingKey, Validation};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize)]
pub struct AccessClaims {
    pub sub: Uuid,
    pub username: String,
    pub role: UserRole,
    pub exp: usize,
    pub iat: usize,
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub id: Uuid,
    pub username: String,
    pub role: UserRole,
}

impl AuthUser {
    pub fn is_admin(&self) -> bool {
        self.role == UserRole::Admin
    }

    pub fn can_manage_devices(&self) -> bool {
        matches!(self.role, UserRole::Admin | UserRole::Operator)
    }

    pub fn can_write(&self) -> bool {
        matches!(self.role, UserRole::Admin | UserRole::Operator)
    }
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let auth_header = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .ok_or(AppError::Unauthorized)?;

        let token = auth_header
            .strip_prefix("Bearer ")
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .ok_or(AppError::Unauthorized)?;

        let mut validation = Validation::default();
        validation.validate_exp = true;

        let token_data = decode::<AccessClaims>(
            token,
            &DecodingKey::from_secret(state.config.jwt_secret.as_bytes()),
            &validation,
        )
        .map_err(|_| AppError::Unauthorized)?;

        let current = sqlx::query_as::<_, (String, bool)>(
            "SELECT role, is_active FROM users WHERE id = $1",
        )
        .bind(token_data.claims.sub)
        .fetch_optional(&state.db)
        .await
        .map_err(|_| AppError::Unauthorized)?
        .filter(|(_, active)| *active)
        .ok_or(AppError::Unauthorized)?;
        let role = UserRole::from_db(&current.0).ok_or(AppError::Unauthorized)?;

        Ok(AuthUser {
            id: token_data.claims.sub,
            username: token_data.claims.username,
            role,
        })
    }
}
