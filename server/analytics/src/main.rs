use std::{env, time::Duration};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, postgres::PgPoolOptions};

type ApiResult<T> = Result<T, StatusCode>;

fn db_error(error: sqlx::Error) -> StatusCode {
    eprintln!("analytics database error: {error}");
    StatusCode::SERVICE_UNAVAILABLE
}

fn valid_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

#[derive(Serialize)]
struct Credentials {
    token: String,
}

async fn register(State(pool): State<PgPool>) -> ApiResult<Json<Credentials>> {
    let token = format!("{:x}", Sha256::digest(rand::random::<[u8; 32]>()));
    sqlx::query("INSERT INTO vaults (token_hash) VALUES ($1)")
        .bind(Sha256::digest(token.as_bytes()).to_vec())
        .execute(&pool)
        .await
        .map_err(db_error)?;
    Ok(Json(Credentials { token }))
}

async fn authenticate(pool: &PgPool, headers: &HeaderMap) -> ApiResult<i64> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|v| valid_id(v))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    sqlx::query_scalar("SELECT id FROM vaults WHERE token_hash = $1")
        .bind(Sha256::digest(token.as_bytes()).to_vec())
        .fetch_optional(pool)
        .await
        .map_err(db_error)?
        .ok_or(StatusCode::UNAUTHORIZED)
}

async fn add_page(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let vault = authenticate(&pool, &headers).await?;
    if !valid_id(&id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let result = sqlx::query(
        "INSERT INTO pages (id, vault_id) VALUES ($1,$2)
         ON CONFLICT (id) DO UPDATE SET vault_id = EXCLUDED.vault_id
         WHERE pages.vault_id = EXCLUDED.vault_id",
    )
    .bind(id)
    .bind(vault)
    .execute(&pool)
    .await
    .map_err(db_error)?;
    if result.rows_affected() == 0 {
        return Err(StatusCode::CONFLICT);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn collect(
    State(pool): State<PgPool>,
    Path(id): Path<String>,
    body: Bytes,
) -> ApiResult<StatusCode> {
    if !valid_id(&id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    // Old trackers and browsers without storage send an empty body.
    let visitor = if body.is_empty() {
        None
    } else if body.len() == 32 && body.iter().all(|b| b.is_ascii_hexdigit()) {
        Some(
            Sha256::new()
                .chain_update(id.as_bytes())
                .chain_update(&body)
                .finalize()
                .to_vec(),
        )
    } else {
        return Err(StatusCode::BAD_REQUEST);
    };
    // The page update serializes concurrent hits. Every aggregate uses the
    // same visit timestamp, even if the statement crosses midnight.
    let result = sqlx::query(
        "WITH hit AS (
            UPDATE pages SET views = views + 1,
                recent = array_prepend(clock_timestamp(), recent[1:4])
            WHERE id = $1 RETURNING id, (recent[1] AT TIME ZONE 'UTC')::date AS day
         ), visitor AS (
            INSERT INTO page_visitors (page_id, visitor_hash, last_day)
            SELECT id, $2, day FROM hit WHERE $2::bytea IS NOT NULL
            ON CONFLICT (page_id, visitor_hash) DO UPDATE SET last_day = EXCLUDED.last_day
         )
         INSERT INTO daily (page_id, day, views, measured)
         SELECT id, day, 1, ($2::bytea IS NOT NULL)::int FROM hit
         ON CONFLICT (page_id, day) DO UPDATE SET views = daily.views + 1,
            measured = daily.measured + EXCLUDED.measured",
    )
    .bind(id)
    .bind(visitor)
    .execute(&pool)
    .await
    .map_err(db_error)?;
    if result.rows_affected() == 0 {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    last_visit: Option<DateTime<Utc>>,
    id: String,
    views: i64,
}

async fn list(State(pool): State<PgPool>, headers: HeaderMap) -> ApiResult<Json<Vec<Summary>>> {
    let vault = authenticate(&pool, &headers).await?;
    sqlx::query_as::<_, (String, i64, Option<DateTime<Utc>>)>(
        "SELECT id, views, CASE WHEN recent[1] > now() - interval '30 days' THEN recent[1] END
         FROM pages WHERE vault_id = $1",
    )
    .bind(vault)
    .fetch_all(&pool)
    .await
    .map(|rows| {
        Json(
            rows.into_iter()
                .map(|(id, views, last_visit)| Summary {
                    id,
                    views,
                    last_visit,
                })
                .collect(),
        )
    })
    .map_err(db_error)
}

#[derive(Serialize)]
struct Point {
    day: NaiveDate,
    count: i64,
    measured: i64,
}

#[derive(Serialize)]
struct Detail {
    views: i64,
    recent: Vec<DateTime<Utc>>,
    daily: Vec<Point>,
    visitors: std::collections::BTreeMap<u8, i64>,
}

async fn detail(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Json<Detail>> {
    let vault = authenticate(&pool, &headers).await?;
    let mut tx = pool.begin().await.map_err(db_error)?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    let (views, recent) = sqlx::query_as(
        "SELECT views, ARRAY(SELECT t FROM unnest(recent) t WHERE t > now() - interval '30 days')
         FROM pages WHERE id = $1 AND vault_id = $2",
    )
    .bind(&id)
    .bind(vault)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_error)?
    .ok_or(StatusCode::NOT_FOUND)?;
    let daily = sqlx::query_as::<_, (NaiveDate, i64, i64)>(
        "WITH days AS (SELECT (now() AT TIME ZONE 'UTC')::date - i AS day FROM generate_series(0,29) AS i)
         SELECT days.day, COALESCE(daily.views,0) AS count, COALESCE(daily.measured,0)
         FROM days LEFT JOIN daily ON daily.day = days.day AND daily.page_id = $1 ORDER BY days.day"
    ).bind(&id).fetch_all(&mut *tx).await.map_err(db_error)?;
    let (week, fortnight, month): (i64, i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE last_day >= today - 6),
                count(*) FILTER (WHERE last_day >= today - 13), count(*)
         FROM page_visitors CROSS JOIN (SELECT (now() AT TIME ZONE 'UTC')::date AS today) d
         WHERE page_id = $1 AND last_day >= today - 29",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(Json(Detail {
        views,
        recent,
        visitors: [(7, week), (14, fortnight), (30, month)].into(),
        daily: daily
            .into_iter()
            .map(|(day, count, measured)| Point {
                day,
                count,
                measured,
            })
            .collect(),
    }))
}

async fn health(State(pool): State<PgPool>) -> ApiResult<StatusCode> {
    sqlx::query("SELECT 1")
        .execute(&pool)
        .await
        .map_err(db_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn no_cache(request: axum::extract::Request, next: Next) -> Response {
    let mut response = next.run(request).await.into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    response
}

async fn cleanup(pool: PgPool) {
    let mut timer = tokio::time::interval(Duration::from_secs(3600));
    loop {
        timer.tick().await;
        for statement in [
            "DELETE FROM page_visitors WHERE last_day < (now() AT TIME ZONE 'UTC')::date - 29",
            "DELETE FROM daily WHERE day < (now() AT TIME ZONE 'UTC')::date - 29",
            "UPDATE pages SET recent = ARRAY(SELECT t FROM unnest(recent) t WHERE t > now() - interval '30 days')
             WHERE recent[cardinality(recent)] <= now() - interval '30 days'",
        ] {
            if let Err(e) = sqlx::query(statement).execute(&pool).await { db_error(e); }
        }
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let pool = PgPoolOptions::new()
        .max_connections(8)
        .acquire_timeout(Duration::from_secs(3))
        .connect(&env::var("DATABASE_URL")?)
        .await?;
    sqlx::migrate::Migrator::new(std::path::Path::new("migrations"))
        .await?
        .run(&pool)
        .await?;
    tokio::spawn(cleanup(pool.clone()));
    let app = Router::new()
        .route("/healthz", get(health))
        .route("/v1/register", post(register))
        .route("/v1/pages/{id}", put(add_page))
        .route(
            "/v1/collect/{id}",
            post(collect).layer(DefaultBodyLimit::max(32)),
        )
        .route("/v1/stats", get(list))
        .route("/v1/stats/{id}", get(detail))
        .layer(middleware::from_fn(no_cache))
        .with_state(pool);
    let addr = env::var("LISTEN_ADDR").unwrap_or_else(|_| "127.0.0.1:8788".into());
    let listener = tokio::net::TcpListener::bind(addr).await?;
    eprintln!(
        "Link Trace analytics listening on {}",
        listener.local_addr()?
    );
    axum::serve(listener, app).await?;
    Ok(())
}
