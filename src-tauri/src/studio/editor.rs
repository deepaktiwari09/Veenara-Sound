use super::*;
use anyhow::{bail, Context};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri_plugin_dialog::DialogExt;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch("
      CREATE TABLE IF NOT EXISTS timelines(id TEXT PRIMARY KEY, title TEXT NOT NULL, document TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS revisions(id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, title TEXT NOT NULL, document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS timeline_assets(id TEXT PRIMARY KEY, project TEXT NOT NULL, media BLOB NOT NULL);
    ")?;
    Ok(())
}
fn valid(id: &str) -> bool {
    id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}
#[tauri::command]
pub fn timeline_list(
    state: State<Studio>,
    project: Option<String>,
) -> Result<Vec<(String, String)>, String> {
    state
        .db()
        .and_then(|db| {
            let mut stmt = db.prepare(if project.is_some() {
                "SELECT CAST(id AS TEXT),title FROM revisions WHERE project=?1 ORDER BY id DESC"
            } else {
                "SELECT id,title FROM timelines WHERE ?1 IS NULL ORDER BY updated DESC,rowid DESC"
            })?;
            let rows = stmt.query_map([project], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .map_err(report)
}
fn save(db: &mut Connection, document: serde_json::Value, revision: Option<String>) -> Result<()> {
    let id = document["id"].as_str().context("Missing timeline ID")?;
    let title = document["title"]
        .as_str()
        .context("Missing timeline name")?;
    let text = serde_json::to_string(&document)?;
    ensure!(
        valid(id) && title.len() <= 500 && text.len() <= 4_000_000,
        "Timeline exceeds the size limit."
    );
    let tx = db.transaction()?;
    tx.execute("INSERT INTO timelines VALUES(?,?,?,unixepoch()) ON CONFLICT(id) DO UPDATE SET title=excluded.title,document=excluded.document,updated=unixepoch()",params![id,title,text])?;
    if let Some(name) = revision {
        ensure!(
            !name.trim().is_empty() && name.len() <= 500,
            "Name this snapshot."
        );
        tx.execute(
            "INSERT INTO revisions(project,title,document) VALUES(?,?,?)",
            params![id, name, text],
        )?;
    }
    tx.commit()?;
    Ok(())
}
#[tauri::command]
pub fn timeline_save(
    state: State<Studio>,
    document: serde_json::Value,
    revision: Option<String>,
) -> Result<(), String> {
    state
        .db()
        .and_then(|mut db| save(&mut db, document, revision))
        .map_err(report)
}
fn load(db: &Connection, id: &str, revision: Option<i64>) -> Result<serde_json::Value> {
    let text: String = if let Some(n) = revision {
        db.query_row(
            "SELECT document FROM revisions WHERE project=? AND id=?",
            params![id, n],
            |r| r.get(0),
        )?
    } else {
        db.query_row("SELECT document FROM timelines WHERE id=?", [id], |r| {
            r.get(0)
        })?
    };
    Ok(serde_json::from_str(&text)?)
}
#[tauri::command]
pub fn timeline_open(
    state: State<Studio>,
    id: String,
    revision: Option<i64>,
) -> Result<serde_json::Value, String> {
    state
        .db()
        .and_then(|db| load(&db, &id, revision))
        .map_err(report)
}
fn remove(db: &mut Connection, id: &str) -> Result<()> {
    let tx = db.transaction()?;
    tx.execute("DELETE FROM timeline_assets WHERE project=?", [id])?;
    tx.execute("DELETE FROM revisions WHERE project=?", [id])?;
    tx.execute("DELETE FROM timelines WHERE id=?", [id])?;
    tx.commit()?;
    Ok(())
}
#[tauri::command]
pub async fn timeline_delete(state: State<'_, Studio>, id: String) -> Result<(), String> {
    state
        .db()
        .and_then(|mut db| remove(&mut db, &id))
        .map_err(report)
}
fn body(request: &Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(data) if (1..=160 * 1024 * 1024).contains(&data.len()) => Ok(data.clone()),
        _ => Err("Choose a nonempty file up to 160 MiB.".into()),
    }
}
#[tauri::command]
pub async fn timeline_put(app: tauri::AppHandle, request: Request<'_>) -> Result<(), String> {
    let header = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|h| h.to_str().ok())
            .filter(|s| valid(s))
            .map(str::to_owned)
            .ok_or_else(|| "Invalid asset identifier".to_string())
    };
    let project = header("x-project")?;
    let id = header("x-asset")?;
    let bytes = body(&request)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let state = app.state::<Studio>();
        let db = state.db()?;
        ensure!(
            db.execute(
                "INSERT INTO timeline_assets SELECT ?,id,? FROM timelines WHERE id=?",
                params![id, bytes, project]
            )? == 1,
            "Save the project before importing."
        );
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[tauri::command]
pub async fn timeline_media(
    app: tauri::AppHandle,
    project: String,
    id: String,
) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Response> {
        let state = app.state::<Studio>();
        let bytes: Vec<u8> = state.db()?.query_row(
            "SELECT media FROM timeline_assets WHERE id=? AND project=?",
            params![id, project],
            |r| r.get(0),
        )?;
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
pub(super) fn check_wave(bytes: &[u8]) -> Result<()> {
    if bytes.len() <= 44
        || bytes.len() > 44 + 48000 * 4 * 300
        || !(bytes.len() - 44).is_multiple_of(4)
        || &bytes[..4] != b"RIFF"
        || &bytes[8..16] != b"WAVEfmt "
        || bytes[20..24] != [1, 0, 2, 0]
        || bytes[24..28] != 48000u32.to_le_bytes()
        || bytes[34..36] != [16, 0]
        || &bytes[36..40] != b"data"
        || bytes[40..44] != ((bytes.len() - 44) as u32).to_le_bytes()
    {
        bail!("Invalid stereo mix or duration.")
    }
    Ok(())
}
#[tauri::command]
pub async fn timeline_export(
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<Option<PathBuf>, String> {
    let bytes = body(&request)?;
    let track = request
        .headers()
        .get("x-track")
        .and_then(|v| v.to_str().ok()?.parse::<u32>().ok());
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<PathBuf>> {
        check_wave(&bytes)?;
        let name = track
            .map(|n| format!("Stem-{n:02}.wav"))
            .unwrap_or_else(|| "Final-mix.wav".into());
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("Stereo WAV", &["wav"])
            .set_file_name(name)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = file.into_path()?;
        ensure!(
            path.extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("wav")),
            "Choose a .wav filename."
        );
        effects::write_audio(&path, &bytes, false)?;
        Ok(Some(path))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn revision_and_media_survive_restart() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("editor.db");
        let mut db = database(&path, tmp.path())?;
        let id = "46829377-2ce1-4237-bc10-27863afeb787";
        let mut d = serde_json::json!({"id":id,"title":"test","clips":[{"start":150}]});
        save(&mut db, d.clone(), Some("first".into()))?;
        db.execute(
            "INSERT INTO timeline_assets VALUES('asset',?,zeroblob(16))",
            [id],
        )?;
        d["clips"][0]["start"] = 450.into();
        save(&mut db, d, None)?;
        drop(db);
        let mut db = database(&path, tmp.path())?;
        assert_eq!(load(&db, id, None)?["clips"][0]["start"], 450);
        assert_eq!(load(&db, id, Some(1))?["clips"][0]["start"], 150);
        assert!(load(&db, "other", Some(1)).is_err());
        remove(&mut db, id)?;
        assert!(load(&db, id, Some(1)).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM timeline_assets", [], |r| r
                .get::<_, i64>(0))?,
            0
        );
        Ok(())
    }
}
