use super::*;
use anyhow::Context;
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request};
use tauri_plugin_dialog::DialogExt;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS workflows(
        id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,definition TEXT NOT NULL,
        checkpoint TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,updated INTEGER NOT NULL DEFAULT(unixepoch()));")?;
    Ok(())
}
fn save(
    db: &Connection,
    id: i64,
    revision: i64,
    definition: Value,
    checkpoint: Value,
) -> Result<Value> {
    let title = definition["title"]
        .as_str()
        .context("Name this workflow.")?
        .trim();
    let text = definition.to_string();
    let data = checkpoint.to_string();
    ensure!(
        !title.is_empty()
            && title.len() <= 320
            && definition["version"] == 1
            && text.len() <= 1_048_576
            && data.len() <= 4_194_304,
        "Check workflow name, version and size."
    );
    if id == 0 {
        db.execute(
            "INSERT INTO workflows(title,definition,checkpoint) VALUES(?,?,?)",
            params![title, text, data],
        )?;
        return Ok(json!({"id":db.last_insert_rowid(),"revision":1}));
    }
    ensure!(db.execute("UPDATE workflows SET title=?,definition=?,checkpoint=?,revision=revision+1,updated=unixepoch() WHERE id=? AND revision=?",params![title,text,data,id,revision])?==1,"Workflow changed elsewhere. Reopen it or save a copy.");
    Ok(json!({"id":id,"revision":revision+1}))
}
#[tauri::command]
pub fn workflow_save(
    state: State<Studio>,
    id: i64,
    revision: i64,
    definition: Value,
    checkpoint: Value,
) -> Result<Value, String> {
    state
        .db()
        .and_then(|db| save(&db, id, revision, definition, checkpoint))
        .map_err(report)
}
#[tauri::command]
pub fn workflow_list(state: State<Studio>) -> Result<Vec<(i64, String)>, String> {
    state
        .db()
        .and_then(|db| {
            let mut stmt =
                db.prepare("SELECT id,title FROM workflows ORDER BY updated DESC,id DESC")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .map_err(report)
}
fn load(db: &Connection, id: i64) -> Result<Value> {
    let (revision, definition, checkpoint): (i64, String, String) = db.query_row(
        "SELECT revision,definition,checkpoint FROM workflows WHERE id=?",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    Ok(
        json!({"id":id,"revision":revision,"definition":serde_json::from_str::<Value>(&definition)?,"checkpoint":serde_json::from_str::<Value>(&checkpoint)?}),
    )
}
#[tauri::command]
pub fn workflow_open(state: State<Studio>, id: i64) -> Result<Value, String> {
    state.db().and_then(|db| load(&db, id)).map_err(report)
}
#[tauri::command]
pub fn workflow_delete(state: State<Studio>, id: i64, revision: i64) -> Result<(), String> {
    state
        .db()
        .and_then(|db| {
            ensure!(
                db.execute(
                    "DELETE FROM workflows WHERE id=? AND revision=?",
                    params![id, revision]
                )? == 1,
                "Reopen this workflow before deleting."
            );
            Ok(())
        })
        .map_err(report)
}
#[tauri::command]
pub async fn workflow_export(
    app: tauri::AppHandle,
    job: Option<i64>,
    definition: Value,
) -> Result<Option<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<PathBuf>> {
        let Some(file) = agent::destination(&app, job, Some("json"), || {
            app.dialog()
                .file()
                .add_filter("Workflow JSON", &["json"])
                .set_file_name("workflow.json")
                .blocking_save_file()
        })?
        else {
            return Ok(None);
        };
        let path = file.into_path()?;
        ensure!(
            path.extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("json")),
            "Choose a JSON filename."
        );
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().context("Select a folder")?)?;
        serde_json::to_writer(&mut tmp, &definition)?;
        tmp.persist_noclobber(&path)
            .context("Choose a new workflow filename.")?;
        Ok(Some(path))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[tauri::command]
pub async fn workflow_write(
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<PathBuf, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected WAV".into());
    };
    let number = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok()?.parse::<i64>().ok())
            .ok_or("Missing workflow metadata")
    };
    let id = number("x-job")?;
    let item = number("x-item")?;
    let track = number("x-track")?;
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<PathBuf> {
        editor::check_wave(&bytes)?;
        ensure!(
            (1..=32).contains(&item) && (0..=16).contains(&track),
            "Invalid output index."
        );
        let folder = {
            let state = app.state::<Studio>();
            let db = state.db()?;
            db.query_row("SELECT 1 FROM workflows WHERE id=?", [id], |_| Ok(()))?;
            PathBuf::from(get(&db, "workspace")?.context("Select a workspace.")?)
                .join("Workflow exports")
                .join(format!("Workflow-{id}"))
                .join(format!("Item-{item:02}"))
        };
        ensure!(folder.is_absolute(), "Select a workspace.");
        fs::create_dir_all(&folder)?;
        let file = tempfile::NamedTempFile::new_in(&folder)?;
        fs::write(file.path(), bytes)?;
        let name = if track == 0 {
            "Mix".to_owned()
        } else {
            format!("Stem-{track:02}")
        };
        tools::publish(file.path(), &folder, &name, "wav")
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checkpoints_survive_restart_and_reject_stale_writers() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("flows.sqlite");
        let db = Connection::open(&path)?;
        init(&db)?;
        let definition = json!({"title":"Scene","version":1});
        save(&db, 0, 0, definition.clone(), Value::Null)?;
        save(&db, 1, 1, definition.clone(), json!({"takes":[12]}))?;
        drop(db);
        let db = Connection::open(path)?;
        assert!(save(&db, 1, 1, definition, Value::Null).is_err());
        assert_eq!(load(&db, 1)?["checkpoint"]["takes"][0], 12);
        Ok(())
    }
}
