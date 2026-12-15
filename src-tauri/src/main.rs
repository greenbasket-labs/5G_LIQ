// Solana Liquidity Detector — Windows desktop backend.
// Responsibilities: provider HTTP (allow-listed hosts only), Windows Credential Manager, local SQLite history.
// There is no trading, wallet, signing, background scanning or polling code in this application.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Value};
use std::{sync::Mutex, time::{Duration, Instant}};
use tauri::{Manager, State};

const SERVICE: &str = "solana-liquidity-detector";
struct Db(Mutex<Connection>);

// ---------- credentials (Windows Credential Manager) ----------
fn entry(provider: &str) -> Result<keyring::Entry, String> {
    if provider != "dexpaprika" && provider != "geckoterminal" {
        return Err("Unknown provider".into());
    }
    keyring::Entry::new(SERVICE, provider).map_err(|e| e.to_string())
}
fn read_key(provider: &str) -> Option<String> {
    entry(provider).ok()?.get_password().ok().filter(|s| !s.is_empty())
}

#[tauri::command]
fn set_credential(provider: String, secret: String) -> Result<(), String> {
    let s = secret.trim();
    if s.is_empty() { return Err("The key is empty.".into()); }
    entry(&provider)?.set_password(s).map_err(|e| e.to_string())
}
#[tauri::command]
fn delete_credential(provider: String) -> Result<(), String> {
    match entry(&provider)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
#[tauri::command]
fn has_credential(provider: String) -> bool { read_key(&provider).is_some() }

// ---------- provider HTTP ----------
#[derive(Serialize)]
struct Fetched { status: u16, ms: u128, authenticated: bool, body: String }

#[tauri::command]
async fn provider_get(provider: String, path: String) -> Result<Fetched, String> {
    if !path.starts_with("/networks") || path.contains("..") || path.contains("://") || path.contains('\\') {
        return Err("Blocked request path".into());
    }
    let key = read_key(&provider);
    // (base url, optional auth header). A keyed DexPaprika call tries the standard host first, then the pro host on 401/403.
    let mut attempts: Vec<(String, Option<(&'static str, String)>)> = Vec::new();
    match provider.as_str() {
        "dexpaprika" => match &key {
            Some(k) => {
                attempts.push(("https://api.dexpaprika.com".into(), Some(("Authorization", k.clone()))));
                attempts.push(("https://api-pro.dexpaprika.com".into(), Some(("Authorization", k.clone()))));
            }
            None => attempts.push(("https://api.dexpaprika.com".into(), None)),
        },
        "geckoterminal" => match &key {
            Some(k) => attempts.push(("https://api.coingecko.com/api/v3/onchain".into(), Some(("x-cg-demo-api-key", k.clone())))),
            None => attempts.push(("https://api.geckoterminal.com/api/v2".into(), None)),
        },
        _ => return Err("Unknown provider".into()),
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .user_agent("SolanaLiquidityDetector/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let total = attempts.len();
    let mut last: Option<Fetched> = None;
    for (i, (base, header)) in attempts.into_iter().enumerate() {
        let mut req = client.get(format!("{base}{path}")).header("Accept", "application/json");
        let authed = header.is_some();
        if let Some((h, v)) = header { req = req.header(h, v); }
        let t = Instant::now();
        let resp = req.send().await.map_err(|e| format!("Network error: {e}"))?;
        let status = resp.status().as_u16();
        let body = resp.text().await.map_err(|e| e.to_string())?;
        let out = Fetched { status, ms: t.elapsed().as_millis(), authenticated: authed, body };
        if (status == 401 || status == 403) && i + 1 < total { last = Some(out); continue; }
        return Ok(out);
    }
    last.ok_or_else(|| "No request was made".into())
}

// ---------- scan history (SQLite) ----------
fn init_db(path: &std::path::Path) -> rusqlite::Result<Connection> {
    let c = Connection::open(path)?;
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS scans(
            id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, provider TEXT NOT NULL, input TEXT NOT NULL,
            pool_address TEXT NOT NULL, timeframe TEXT NOT NULL, candle_count INTEGER NOT NULL, series_hash TEXT NOT NULL,
            hunter_count INTEGER NOT NULL, tm_count INTEGER NOT NULL, record TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS lpe_predictions(
            id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, pool_address TEXT NOT NULL, timeframe TEXT NOT NULL,
            direction TEXT NOT NULL, status TEXT NOT NULL, created_t INTEGER NOT NULL, resolved_t INTEGER, record TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS hpe_studies(
            id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, timeframe TEXT NOT NULL, provider TEXT NOT NULL,
            tokens_ok INTEGER NOT NULL, samples INTEGER NOT NULL, record TEXT NOT NULL);",
    )?;
    Ok(c)
}

#[tauri::command]
fn save_scan(db: State<Db>, record: String) -> Result<i64, String> {
    let v: Value = serde_json::from_str(&record).map_err(|e| e.to_string())?;
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let n = |k: &str| v.get(k).and_then(|x| x.as_i64()).unwrap_or(0);
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO scans(created_at,provider,input,pool_address,timeframe,candle_count,series_hash,hunter_count,tm_count,record)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![s("createdAt"), s("provider"), s("input"), s("poolAddress"), s("timeframe"), n("candleCount"), s("seriesHash"), n("hunterCount"), n("tmCount"), record],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
fn list_scans(db: State<Db>) -> Result<Vec<Value>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let mut st = conn
        .prepare("SELECT id,created_at,provider,input,pool_address,timeframe,candle_count,hunter_count,tm_count,record FROM scans ORDER BY id DESC")
        .map_err(|e| e.to_string())?;
    let rows = st
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?, "created_at": r.get::<_, String>(1)?, "provider": r.get::<_, String>(2)?,
                "input": r.get::<_, String>(3)?, "pool_address": r.get::<_, String>(4)?, "timeframe": r.get::<_, String>(5)?,
                "candle_count": r.get::<_, i64>(6)?, "hunter_count": r.get::<_, i64>(7)?, "tm_count": r.get::<_, i64>(8)?,
                "address_type": serde_json::from_str::<Value>(&r.get::<_, String>(9).unwrap_or_default()).ok()
                    .and_then(|v| v.get("addressType").and_then(|x| x.as_str()).map(str::to_string)).unwrap_or_else(|| "token".to_string()),
                "forecast_count": serde_json::from_str::<Value>(&r.get::<_, String>(9).unwrap_or_default()).ok()
                    .and_then(|v| v.get("forecasts").and_then(|x| x.as_array()).map(|a| a.len() as i64)).unwrap_or(0)
            }))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
fn load_scan(db: State<Db>, id: i64) -> Result<String, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.query_row("SELECT record FROM scans WHERE id = ?1", params![id], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())
}

// Return immutable chart-evidence snapshots for the same token input and timeframe.
// Full scan records include each engine's exact output and projection paths as they appeared at scan time.
#[tauri::command]
fn list_token_forecasts(db: State<Db>, input: String, timeframe: String) -> Result<Vec<Value>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let mut st = conn.prepare(
        "SELECT id, created_at, record FROM scans WHERE lower(input) = lower(?1) AND timeframe = ?2 ORDER BY id ASC"
    ).map_err(|e| e.to_string())?;
    let rows = st.query_map(params![input.trim(), timeframe], |r| {
        let id: i64 = r.get(0)?;
        let created_at: String = r.get(1)?;
        let raw: String = r.get(2)?;
        let record: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!({}));
        Ok(json!({
            "scanId": id, "createdAt": created_at,
            "forecasts": record.get("forecasts").cloned().unwrap_or_else(|| json!([])),
            "agreement": record.get("agreement").cloned().unwrap_or(Value::Null),
            "detections": record.get("detections").cloned().unwrap_or_else(|| json!([])),
            "candles": record.get("candles").cloned().unwrap_or_else(|| json!([])),
            "lpeSnapshot": record.get("lpeSnapshot").cloned().unwrap_or(Value::Null),
            "hpeSnapshot": record.get("hpeSnapshot").cloned().unwrap_or(Value::Null),
            "lpePathSnapshot": record.get("lpePathSnapshot").cloned().unwrap_or(Value::Null),
            "hpePathSnapshot": record.get("hpePathSnapshot").cloned().unwrap_or(Value::Null)
        }))
    }).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

// ---------- Liquidity Projection Engine: prediction history and outcomes ----------
fn lpe_value(id: i64, record: &str) -> Value {
    let mut v: Value = serde_json::from_str(record).unwrap_or_else(|_| json!({}));
    if let Some(o) = v.as_object_mut() { o.insert("id".into(), json!(id)); }
    v
}

#[tauri::command]
fn lpe_save(db: State<Db>, record: String) -> Result<i64, String> {
    let v: Value = serde_json::from_str(&record).map_err(|e| e.to_string())?;
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let n = |k: &str| v.get(k).and_then(|x| x.as_i64());
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO lpe_predictions(created_at,pool_address,timeframe,direction,status,created_t,resolved_t,record) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![s("createdAt"), s("pool"), s("timeframe"), s("direction"), s("status"), n("createdT").unwrap_or(0), n("resolvedT"), record],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
fn lpe_update(db: State<Db>, id: i64, record: String) -> Result<(), String> {
    let v: Value = serde_json::from_str(&record).map_err(|e| e.to_string())?;
    let status = v.get("status").and_then(|x| x.as_str()).unwrap_or("VALID").to_string();
    let resolved = v.get("resolvedT").and_then(|x| x.as_i64());
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.execute("UPDATE lpe_predictions SET status = ?1, resolved_t = ?2, record = ?3 WHERE id = ?4", params![status, resolved, record, id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn lpe_query(conn: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Result<Vec<Value>, String> {
    let mut st = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = st
        .query_map(args, |r| Ok(lpe_value(r.get::<_, i64>(0)?, &r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
fn lpe_find_open(db: State<Db>, pool_address: String, timeframe: String) -> Result<Vec<Value>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    lpe_query(&conn, "SELECT id,record FROM lpe_predictions WHERE pool_address = ?1 AND timeframe = ?2 AND status = 'VALID' ORDER BY id DESC", &[&pool_address, &timeframe])
}

#[tauri::command]
fn lpe_get(db: State<Db>, id: i64) -> Result<Value, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    lpe_query(&conn, "SELECT id,record FROM lpe_predictions WHERE id = ?1", &[&id])?
        .into_iter().next().ok_or_else(|| "Prediction not found".to_string())
}

#[tauri::command]
fn lpe_list(db: State<Db>) -> Result<Vec<Value>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    lpe_query(&conn, "SELECT id,record FROM lpe_predictions ORDER BY id DESC LIMIT 2000", &[])
}

// ---------- History Prediction Engine: stored study results ----------
#[tauri::command]
fn hpe_save_study(db: State<Db>, record: String) -> Result<i64, String> {
    let v: Value = serde_json::from_str(&record).map_err(|e| e.to_string())?;
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let n = |k: &str| v.get(k).and_then(|x| x.as_i64()).unwrap_or(0);
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO hpe_studies(created_at,timeframe,provider,tokens_ok,samples,record) VALUES(?1,?2,?3,?4,?5,?6)",
        params![s("createdAt"), s("timeframe"), s("provider"), n("tokensOk"), n("samples"), record],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
fn hpe_latest_study(db: State<Db>, timeframe: String) -> Result<Option<Value>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    Ok(lpe_query(&conn, "SELECT id,record FROM hpe_studies WHERE timeframe = ?1 ORDER BY id DESC LIMIT 1", &[&timeframe])?.into_iter().next())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let conn = init_db(&dir.join("history.sqlite3"))?;
            app.manage(Db(Mutex::new(conn)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            provider_get, set_credential, delete_credential, has_credential, save_scan, list_scans, load_scan, list_token_forecasts,
            lpe_save, lpe_update, lpe_find_open, lpe_get, lpe_list, hpe_save_study, hpe_latest_study
        ])
        .run(tauri::generate_context!())
        .expect("error while running Solana Liquidity Detector");
}
