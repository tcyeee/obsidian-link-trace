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
use serde::{Deserialize, Serialize};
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
) -> ApiResult<impl IntoResponse> {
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
    Ok((StatusCode::NO_CONTENT, [("x-link-trace-reading", "1")]))
}

fn sample_key(page: &str, value: &str) -> ApiResult<Vec<u8>> {
    if value.len() != 32 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(Sha256::new()
        .chain_update(page)
        .chain_update(value)
        .finalize()
        .to_vec())
}

fn device(headers: &HeaderMap) -> &'static str {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if ua.contains("bot") || ua.contains("spider") || ua.contains("crawler") {
        "unknown"
    } else if ua.contains("ipad") || ua.contains("tablet") {
        "tablet"
    } else if ua.contains("iphone") || ua.contains("mobile") {
        "phone"
    } else if ua.contains("android") {
        "tablet"
    } else if ua.contains("windows nt") || ua.contains("macintosh") || ua.contains("x11") {
        "desktop"
    } else {
        "unknown"
    }
}

// Only accept province-level codes from an explicitly trusted reverse proxy.
fn region(headers: &HeaderMap) -> Option<&str> {
    if env::var("TRUST_REGION_HEADER").as_deref() != Ok("1") {
        return None;
    }
    let code = headers
        .get("x-link-trace-region")?
        .to_str()
        .ok()?
        .strip_prefix("CN-")?;
    "AH BJ CQ FJ GD GS GX GZ HA HB HE HI HK HL HN JL JS JX LN MO NM NX QH SC SD SH SN SX TJ TW XJ XZ YN ZJ"
        .split_whitespace().find(|&valid| valid == code)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Opening {
    visit: String,
    visitor: Option<String>,
}

async fn collect(
    State(pool): State<PgPool>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<StatusCode> {
    if !valid_id(&id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    // Preserve both legacy wire formats (empty, or a visitor ID).
    let (visit, visitor) = if body.starts_with(b"{") {
        let opening: Opening =
            serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
        (Some(sample_key(&id, &opening.visit)?), opening.visitor)
    } else if body.len() > 32 {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    } else {
        (
            None,
            (!body.is_empty()).then(|| String::from_utf8_lossy(&body).into_owned()),
        )
    };
    let visitor = visitor.as_deref().map(|v| sample_key(&id, v)).transpose()?;
    let mut tx = pool.begin().await.map_err(db_error)?;
    // Serialize hits on the page row. The ordinal and UTC day come from the
    // same opening, even if a report or a retry arrives after midnight.
    let (view_no, day, first_reading): (i64, NaiveDate, bool) = sqlx::query_as(
        "UPDATE pages SET views = views + 1,
            recent = array_prepend(clock_timestamp(), recent[1:4])
         WHERE id = $1 RETURNING views, (recent[1] AT TIME ZONE 'UTC')::date, reading_since IS NULL",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_error)?
    .ok_or(StatusCode::NOT_FOUND)?;
    if let Some(key) = visit {
        let inserted = sqlx::query(
            "INSERT INTO readings (page_id, visit_hash, view_no, day, device, region)
             VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (page_id, visit_hash) DO NOTHING",
        )
        .bind(&id)
        .bind(key)
        .bind(view_no)
        .bind(day)
        .bind(device(&headers))
        .bind(region(&headers))
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        if inserted.rows_affected() == 0 {
            tx.rollback().await.map_err(db_error)?;
            return Ok(StatusCode::NO_CONTENT);
        }
        if first_reading {
            sqlx::query("UPDATE pages SET reading_since = $2 WHERE id = $1")
                .bind(&id)
                .bind(day)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
        }
    }
    if let Some(hash) = &visitor {
        sqlx::query(
            "INSERT INTO page_visitors (page_id, visitor_hash, last_day) VALUES ($1,$2,$3)
             ON CONFLICT (page_id, visitor_hash) DO UPDATE SET last_day = EXCLUDED.last_day",
        )
        .bind(&id)
        .bind(hash)
        .bind(day)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    }
    sqlx::query(
        "INSERT INTO daily (page_id, day, views, measured) VALUES ($1,$2,1,$3)
         ON CONFLICT (page_id, day) DO UPDATE SET views = daily.views + 1,
            measured = daily.measured + EXCLUDED.measured",
    )
    .bind(id)
    .bind(day)
    .bind(i64::from(visitor.is_some()))
    .execute(&mut *tx)
    .await
    .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Report {
    visit: String,
    seq: i32,
    active_ms: i32,
    progress: Option<i16>,
    one_screen: Option<bool>,
}

async fn reading(
    State(pool): State<PgPool>,
    Path(id): Path<String>,
    body: Bytes,
) -> ApiResult<StatusCode> {
    let report: Report = serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
    if !valid_id(&id)
        || report.seq < 1
        || !(0..=86_400_000).contains(&report.active_ms)
        || report.progress.is_some_and(|p| !(0..=100).contains(&p))
        || report.progress.is_some() != report.one_screen.is_some()
        || (report.one_screen == Some(true) && report.progress != Some(100))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    // Snapshots replace, never add. Layout changes may correct the progress
    // downwards, so use sequence order rather than GREATEST(progress).
    sqlx::query(
        "UPDATE readings SET seq = $3, active_ms = GREATEST(active_ms, $4),
            progress = COALESCE($5, progress), one_screen = COALESCE($6, one_screen)
         WHERE page_id = $1 AND visit_hash = $2 AND seq < $3",
    )
    .bind(&id)
    .bind(sample_key(&id, &report.visit)?)
    .bind(report.seq)
    .bind(report.active_ms)
    .bind(report.progress)
    .bind(report.one_screen)
    .execute(&pool)
    .await
    .map_err(db_error)?;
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

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Point {
    day: NaiveDate,
    count: i64,
    measured: i64,
    active_ms: i64,
    duration_samples: i64,
    progress_samples: i64,
    reached_end: i64,
    one_screen: i64,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Visit {
    device: Option<String>,
    region: Option<String>,
    active_ms: Option<i32>,
    progress: Option<i16>,
    one_screen: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Detail {
    reading_since: Option<NaiveDate>,
    visits: Vec<Visit>,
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
    let (views, recent, reading_since): (i64, Vec<DateTime<Utc>>, Option<NaiveDate>) = sqlx::query_as(
        "SELECT views, ARRAY(SELECT t FROM unnest(recent) t WHERE t > now() - interval '30 days'), reading_since
         FROM pages WHERE id = $1 AND vault_id = $2",
    )
    .bind(&id)
    .bind(vault)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_error)?
    .ok_or(StatusCode::NOT_FOUND)?;
    let visits = sqlx::query_as::<_, Visit>(
        "SELECT device, region, active_ms, progress, one_screen
         FROM generate_series(0, $3::int - 1) AS i
         LEFT JOIN readings ON page_id = $1 AND view_no = $2::bigint - i ORDER BY i",
    )
    .bind(&id)
    .bind(views)
    .bind(recent.len() as i32)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_error)?;
    let daily = sqlx::query_as::<_, Point>(
        "WITH days AS (SELECT (now() AT TIME ZONE 'UTC')::date - i AS day FROM generate_series(0,29) AS i)
         SELECT days.day, COALESCE(daily.views,0) AS count, COALESCE(daily.measured,0) AS measured,
                COALESCE(sum(r.active_ms),0) AS active_ms, count(r.active_ms) AS duration_samples,
                count(r.progress) AS progress_samples, count(*) FILTER (WHERE r.progress = 100) AS reached_end,
                count(*) FILTER (WHERE r.one_screen) AS one_screen
         FROM days LEFT JOIN daily ON daily.day = days.day AND daily.page_id = $1
         LEFT JOIN readings r ON r.day = days.day AND r.page_id = $1
         GROUP BY days.day, daily.views, daily.measured ORDER BY days.day"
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
        reading_since,
        visits,
        visitors: [(7, week), (14, fortnight), (30, month)].into(),
        daily,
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
            "DELETE FROM readings WHERE day < (now() AT TIME ZONE 'UTC')::date - 29",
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
            post(collect).layer(DefaultBodyLimit::max(128)),
        )
        .route(
            "/v1/reading/{id}",
            post(reading).layer(DefaultBodyLimit::max(192)),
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
