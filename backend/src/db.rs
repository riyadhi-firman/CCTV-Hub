use anyhow::{Context, Result};

#[cfg(feature = "postgres")]
pub type DbPool = sqlx::PgPool;

#[cfg(all(feature = "sqlite", not(feature = "postgres")))]
pub type DbPool = sqlx::SqlitePool;

#[cfg(feature = "postgres")]
pub async fn init_pool(database_url: &str) -> Result<DbPool> {
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(15)
        .connect(database_url)
        .await
        .context("Failed to connect to PostgreSQL")?;
    sqlx::migrate!("./migrations/postgres")
        .run(&pool)
        .await
        .context("Failed to run PostgreSQL migrations")?;
    Ok(pool)
}

#[cfg(all(feature = "sqlite", not(feature = "postgres")))]
pub async fn init_pool(database_url: &str) -> Result<DbPool> {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(5)
        .connect(database_url)
        .await
        .context("Failed to connect to SQLite")?;
    sqlx::migrate!("./migrations/sqlite")
        .run(&pool)
        .await
        .context("Failed to run SQLite migrations")?;
    Ok(pool)
}
