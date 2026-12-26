mod geo;

use geo::GeoIp;
use std::{env, net::IpAddr, time::Duration};

use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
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

#[derive(Deserialize)]
struct Registration {
    #[serde(default)]
    details: bool,
}

async fn add_page(
    Extension(geo): Extension<GeoIp>,
    State(pool): State<PgPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(options): Query<Registration>,
) -> ApiResult<impl IntoResponse> {
    let vault = authenticate(&pool, &headers).await?;
    if !valid_id(&id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let details = options.details && geo.trust_ip;
    let result = sqlx::query(
        "INSERT INTO pages (id, vault_id, visit_details) VALUES ($1,$2,$3)
         ON CONFLICT (id) DO UPDATE SET visit_details = EXCLUDED.visit_details
         WHERE pages.vault_id = EXCLUDED.vault_id",
    )
    .bind(id)
    .bind(vault)
    .bind(details)
    .execute(&pool)
    .await
    .map_err(db_error)?;
    if result.rows_affected() == 0 {
        return Err(StatusCode::CONFLICT);
    }
    Ok((
        StatusCode::NO_CONTENT,
        [
            ("x-link-trace-reading", "1"),
            ("x-link-trace-details", if details { "1" } else { "0" }),
        ],
    ))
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Opening {
    visit: String,
    visitor: Option<String>,
    details: Option<VisitContext>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VisitContext {
    width: Option<i32>,
    height: Option<i32>,
    utc_offset: Option<i16>,
}

fn client_ip(headers: &HeaderMap) -> Option<IpAddr> {
    // The trusted proxy must replace, not append, a single address.
    let mut values = headers.get_all("x-link-trace-ip").iter();
    let ip = values.next()?.to_str().ok()?.parse::<IpAddr>().ok()?;
    values.next().is_none().then(|| ip.to_canonical())
}

fn primary_language(headers: &HeaderMap) -> Option<&str> {
    let tag = headers
        .get(header::ACCEPT_LANGUAGE)?
        .to_str()
        .ok()?
        .split([',', ';'])
        .next()?
        .trim();
    (!tag.is_empty()
        && tag.len() <= 35
        && tag.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
    .then_some(tag)
}

async fn collect(
    Extension(geo): Extension<GeoIp>,
    State(pool): State<PgPool>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<StatusCode> {
    if !valid_id(&id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    // Preserve both legacy wire formats (empty, or a visitor ID).
    let (visit, visitor, context) = if body.starts_with(b"{") {
        let opening: Opening =
            serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
        (
            Some(sample_key(&id, &opening.visit)?),
            opening.visitor,
            opening.details,
        )
    } else if body.len() > 32 {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    } else {
        (
            None,
            (!body.is_empty()).then(|| String::from_utf8_lossy(&body).into_owned()),
            None,
        )
    };
    let visitor = visitor.as_deref().map(|v| sample_key(&id, v)).transpose()?;
    let mut tx = pool.begin().await.map_err(db_error)?;
    // Serialize hits on the page row. The ordinal and UTC day come from the
    // same opening, even if a report or a retry arrives after midnight.
    let (view_no, opened, first_reading, details): (i64, DateTime<Utc>, bool, bool) =
        sqlx::query_as(
            "UPDATE pages SET views = views + 1,
            recent = array_prepend(clock_timestamp(), recent[1:4])
         WHERE id = $1 RETURNING views, recent[1], reading_since IS NULL, visit_details",
        )
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_error)?
        .ok_or(StatusCode::NOT_FOUND)?;
    let day = opened.date_naive();
    if let Some(key) = visit {
        let context = context.filter(|_| details && geo.trust_ip);
        let ip = context.as_ref().and_then(|_| client_ip(&headers));
        let region = geo.region(
            ip,
            headers
                .get("x-link-trace-region")
                .and_then(|v| v.to_str().ok()),
        );
        let dimension = |n: i32| (1..=65535).contains(&n);
        // HeaderValue::to_str accepts visible ASCII only, so byte truncation is safe.
        let user_agent = context
            .as_ref()
            .and_then(|_| headers.get(header::USER_AGENT)?.to_str().ok())
            .map(|ua| &ua[..ua.len().min(512)]);
        let inserted = sqlx::query(
            "INSERT INTO readings (page_id, visit_hash, view_no, day, device, region,
                opened_at, ip, visitor_hash, user_agent, language, viewport_width, viewport_height, utc_offset_minutes)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text::inet,$9,$10,$11,$12,$13,$14) ON CONFLICT (page_id, visit_hash) DO NOTHING",
        )
        .bind(&id)
        .bind(key)
        .bind(view_no)
        .bind(day)
        .bind(device(&headers))
        .bind(region)
        .bind(context.as_ref().map(|_| opened))
        .bind(ip.map(|address| address.to_string()))
        .bind(context.as_ref().and(visitor.as_ref()))
        .bind(user_agent)
        .bind(context.as_ref().and_then(|_| primary_language(&headers)))
        .bind(context.as_ref().and_then(|c| c.width).filter(|&v| dimension(v)))
        .bind(context.as_ref().and_then(|c| c.height).filter(|&v| dimension(v)))
        .bind(context.as_ref().and_then(|c| c.utc_offset).filter(|v| (-840..=840).contains(v)))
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
        "SELECT id, views, CASE WHEN recent[1] >= ((now() AT TIME ZONE 'UTC')::date - 89)::timestamp AT TIME ZONE 'UTC' THEN recent[1] END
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
    #[serde(skip_serializing_if = "Option::is_none")]
    visitor_key: Option<String>,
    device: Option<String>,
    region: Option<String>,
    ip: Option<String>,
    active_ms: Option<i32>,
    progress: Option<i16>,
    one_screen: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Detail {
    reading_since: Option<NaiveDate>,
    visits: Vec<Visit>,
    older_before: Option<i64>,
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
        "SELECT views, ARRAY(SELECT t FROM unnest(recent) t WHERE t >= ((now() AT TIME ZONE 'UTC')::date - 89)::timestamp AT TIME ZONE 'UTC'), reading_since
         FROM pages WHERE id = $1 AND vault_id = $2",
    )
    .bind(&id)
    .bind(vault)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_error)?
    .ok_or(StatusCode::NOT_FOUND)?;
    let before = views - recent.len() as i64 + 1;
    let has_older = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM readings WHERE page_id = $1 AND view_no < $2
            AND opened_at IS NOT NULL AND day >= (now() AT TIME ZONE 'UTC')::date - 89)",
    )
    .bind(&id)
    .bind(before)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_error)?;
    let visits = sqlx::query_as::<_, Visit>(
        "SELECT device, region, host(ip) AS ip, encode(visitor_hash, 'hex') AS visitor_key, active_ms, progress, one_screen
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
        "WITH days AS (SELECT (now() AT TIME ZONE 'UTC')::date - i AS day FROM generate_series(0,89) AS i)
         SELECT days.day, COALESCE(daily.views,0) AS count, COALESCE(daily.measured,0) AS measured,
                COALESCE(sum(r.active_ms),0) AS active_ms, count(r.active_ms) AS duration_samples,
                count(r.progress) AS progress_samples, count(*) FILTER (WHERE r.progress = 100) AS reached_end,
                count(*) FILTER (WHERE r.one_screen) AS one_screen
         FROM days LEFT JOIN daily ON daily.day = days.day AND daily.page_id = $1
         LEFT JOIN readings r ON r.day = days.day AND r.page_id = $1
         GROUP BY days.day, daily.views, daily.measured ORDER BY days.day"
    ).bind(&id).fetch_all(&mut *tx).await.map_err(db_error)?;
    let (week, fortnight, month, quarter): (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE last_day >= today - 6),
                count(*) FILTER (WHERE last_day >= today - 13),
                count(*) FILTER (WHERE last_day >= today - 29), count(*)
         FROM page_visitors CROSS JOIN (SELECT (now() AT TIME ZONE 'UTC')::date AS today) d
         WHERE page_id = $1 AND last_day >= today - 89",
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
        older_before: has_older.then_some(before),
        visitors: [(7, week), (14, fortnight), (30, month), (90, quarter)].into(),
        daily,
    }))
}

#[derive(Deserialize)]
struct HistoryQuery {
    before: i64,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct HistoryEntry {
    view_no: i64,
    opened_at: DateTime<Utc>,
    #[sqlx(flatten)]
    #[serde(flatten)]
    visit: Visit,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct History {
    entries: Vec<HistoryEntry>,
    older_before: Option<i64>,
}

async fn history(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<HistoryQuery>,
) -> ApiResult<Json<History>> {
    let vault = authenticate(&pool, &headers).await?;
    if !valid_id(&id) || query.before <= 0 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut rows = sqlx::query_as::<_, HistoryEntry>(
        "SELECT view_no, opened_at, device, region, host(ip) AS ip, encode(visitor_hash, 'hex') AS visitor_key, active_ms, progress, one_screen
         FROM readings JOIN pages ON pages.id = readings.page_id
         WHERE page_id = $1 AND vault_id = $2 AND view_no < $3 AND opened_at IS NOT NULL
            AND day >= (now() AT TIME ZONE 'UTC')::date - 89
         ORDER BY view_no DESC LIMIT 26",
    )
    .bind(id)
    .bind(vault)
    .bind(query.before)
    .fetch_all(&pool)
    .await
    .map_err(db_error)?;
    let older_before = (rows.len() > 25).then(|| rows[24].view_no);
    rows.truncate(25);
    Ok(Json(History {
        entries: rows,
        older_before,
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
            "DELETE FROM page_visitors WHERE last_day < (now() AT TIME ZONE 'UTC')::date - 89",
            "DELETE FROM readings WHERE day < (now() AT TIME ZONE 'UTC')::date - 89",
            "DELETE FROM daily WHERE day < (now() AT TIME ZONE 'UTC')::date - 89",
            "UPDATE pages SET recent = ARRAY(SELECT t FROM unnest(recent) t WHERE t >= ((now() AT TIME ZONE 'UTC')::date - 89)::timestamp AT TIME ZONE 'UTC')
             WHERE recent[cardinality(recent)] < ((now() AT TIME ZONE 'UTC')::date - 89)::timestamp AT TIME ZONE 'UTC'",
        ] {
            if let Err(e) = sqlx::query(statement).execute(&pool).await { db_error(e); }
        }
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let geo = GeoIp::load()?;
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
            post(collect).layer(DefaultBodyLimit::max(256)),
        )
        .route(
            "/v1/reading/{id}",
            post(reading).layer(DefaultBodyLimit::max(192)),
        )
        .route("/v1/stats", get(list))
        .route("/v1/stats/{id}", get(detail))
        .route("/v1/stats/{id}/visits", get(history))
        .layer(Extension(geo))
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
