mod agent;
mod changer;
mod dialogue;
mod dubbing;
mod editor;
mod effects;
mod hub;
mod moss;
mod production;
mod speech;
mod tools;
mod transcript;
mod translation;
mod voices;
mod workflows;
use anyhow::{ensure, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, Mutex},
};
use tauri::{Manager, State};

// Sound's existing stop controls apply to its current generation or setup,
// including time spent waiting for another editor.
static GENERATION_STOP: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static SETUP_STOP: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
fn heavy<T: Send + 'static>(
    engine: &'static str,
    task: impl FnOnce() -> Result<T> + Send + 'static,
) -> tauri::async_runtime::JoinHandle<Result<T>> {
    let stop = if engine == "Model setup" {
        &SETUP_STOP
    } else {
        &GENERATION_STOP
    };
    let epoch = stop.load(std::sync::atomic::Ordering::Acquire);
    let cancelled = move || stop.load(std::sync::atomic::Ordering::Acquire) != epoch;
    tauri::async_runtime::spawn_blocking(move || {
        let mut ticket = crate::engine::Ticket::new(engine).map_err(anyhow::Error::msg)?;
        ticket.wait(cancelled).map_err(anyhow::Error::msg)?;
        let result = task();
        ticket
            .finish(if result.is_ok() {
                "completed"
            } else if cancelled() {
                "cancelled"
            } else {
                "failed"
            })
            .map_err(anyhow::Error::msg)?;
        result
    })
}

struct Studio {
    db: Mutex<Connection>,
    data: PathBuf,
    transfer: Mutex<()>,
    paused: AtomicBool,
    cancel: AtomicBool,
}

#[derive(Serialize)]
struct Project {
    name: String,
    notes: String,
    updated: i64,
}

#[derive(Serialize)]
struct Snapshot {
    workspace: String,
    theme: String,
    compact: bool,
    projects: Vec<Project>,
    moss: Option<String>,
    managed: bool,
    storage: moss::Storage,
    drama: Option<String>,
    drama_runtime: Option<String>,
    seed_model: Option<String>,
    tools_runtime: Option<String>,
    asr_root: Option<String>,
    asr_runtime: Option<String>,
    translation_root: Option<String>,
}

fn report(error: anyhow::Error) -> String {
    log::error!("{error:#}");
    format!("{error:#}")
}

fn database(path: &Path, workspace: &Path) -> Result<Connection> {
    let db = Connection::open(path)?;
    let version: i32 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    ensure!(
        version <= 3,
        "This database requires a newer Studio version."
    );
    if version == 0 {
        db.execute_batch("BEGIN;
          CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE projects(workspace TEXT NOT NULL,name TEXT COLLATE NOCASE NOT NULL,
            notes TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL DEFAULT(unixepoch()),PRIMARY KEY(workspace,name));
          PRAGMA user_version=1; COMMIT;")?;
    }
    if version < 2 {
        db.execute_batch(
            "BEGIN;
        CREATE TABLE IF NOT EXISTS effects(
          id INTEGER PRIMARY KEY AUTOINCREMENT, settings TEXT NOT NULL, tags TEXT NOT NULL,
          favorite INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL DEFAULT(unixepoch()),
          audio BLOB NOT NULL);
        PRAGMA user_version=2; COMMIT;",
        )?;
    }
    if version < 3 {
        db.execute_batch("BEGIN;
        CREATE TABLE speech(id INTEGER PRIMARY KEY AUTOINCREMENT,recipe TEXT NOT NULL,created INTEGER NOT NULL DEFAULT(unixepoch()));
        CREATE TABLE speech_parts(take_id INTEGER NOT NULL,seq INTEGER NOT NULL,pcm BLOB NOT NULL,PRIMARY KEY(take_id,seq));
        PRAGMA user_version=3; COMMIT;")?;
    }
    db.execute(
        "INSERT OR IGNORE INTO settings VALUES ('workspace',?)",
        [workspace.to_string_lossy()],
    )?;
    voices::init(&db)?;
    changer::init(&db)?;
    editor::init(&db)?;
    dubbing::init(&db)?;
    agent::init(&db)?;
    workflows::init(&db)?;
    production::init(&db)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS screenplays(id TEXT PRIMARY KEY,title TEXT NOT NULL,document TEXT NOT NULL,updated INTEGER NOT NULL DEFAULT(unixepoch()));")?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS transcripts(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, document TEXT NOT NULL, updated INTEGER NOT NULL DEFAULT(unixepoch()));")?;
    Ok(db)
}
fn get(db: &Connection, key: &str) -> Result<Option<String>> {
    Ok(db
        .query_row("SELECT value FROM settings WHERE key=?", [key], |r| {
            r.get(0)
        })
        .optional()?)
}
fn put(db: &Connection, key: &str, value: &str) -> Result<()> {
    db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", [key, value])?;
    Ok(())
}
impl Studio {
    fn db(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        self.db
            .lock()
            .map_err(|_| anyhow::anyhow!("Restart Studio to reopen the database."))
    }
    fn snapshot(&self) -> Result<Snapshot> {
        let db = self.db()?;
        let workspace = get(&db, "workspace")?.unwrap_or_default();
        let mut stmt=db.prepare("SELECT name,notes,updated FROM projects WHERE workspace=? ORDER BY updated DESC,rowid DESC")?;
        let projects = stmt
            .query_map([&workspace], |r| {
                Ok(Project {
                    name: r.get(0)?,
                    notes: r.get(1)?,
                    updated: r.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let moss = get(&db, "moss")?;
        let storage = moss::storage(self, &db)?;
        Ok(Snapshot {
            workspace,
            projects,
            theme: get(&db, "theme")?.unwrap_or("light".into()),
            compact: get(&db, "compact")?.as_deref() == Some("true"),
            managed: moss
                .as_deref()
                .is_some_and(|p| storage.owned && Path::new(p) == storage.root),
            storage,
            moss,
            drama: get(&db, "drama")?,
            drama_runtime: get(&db, "drama_runtime")?,
            seed_model: get(&db, "seed_model")?,
            tools_runtime: get(&db, "tools_runtime")?,
            asr_root: get(&db, "asr_root")?,
            asr_runtime: get(&db, "asr_runtime")?,
            translation_root: get(&db, "translation_root")?,
        })
    }
}
#[tauri::command]
fn snapshot(state: State<Studio>) -> Result<Snapshot, String> {
    state.snapshot().map_err(report)
}

#[tauri::command]
fn preference(state: State<Studio>, key: String, value: String) -> Result<(), String> {
    (|| {
        match key.as_str() {
            "theme" => ensure!(matches!(value.as_str(), "light" | "dark"), "Invalid theme"),
            "compact" => ensure!(matches!(value.as_str(), "true" | "false"), "Invalid layout"),
            "workspace" => ensure!(
                Path::new(&value).is_absolute() && Path::new(&value).is_dir(),
                "Select an existing workspace folder."
            ),
            _ => anyhow::bail!("Unknown preference"),
        }
        let db = state.db()?;
        put(&db, &key, &value)
    })()
    .map_err(report)
}
#[tauri::command]
fn disconnect(state: State<Studio>, model: String) -> Result<(), String> {
    (|| {
        let _lock = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Finish model setup first."))?;
        ensure!(matches!(model.as_str(), "moss" | "drama"), "Unknown model");
        state.db()?.execute(
            "DELETE FROM settings WHERE key=?1 OR (?1='drama' AND key='drama_runtime')",
            [model],
        )?;
        Ok(())
    })()
    .map_err(report)
}
fn project(db: &Connection, workspace: &str, name: &str, notes: Option<String>) -> Result<()> {
    ensure!(
        get(db, "workspace")?.as_deref() == Some(workspace),
        "Workspace changed; reopen the project."
    );
    ensure!(
        !name.is_empty()
            && name.len() <= 120
            && name.trim() == name
            && !name.ends_with('.')
            && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
            && !name.chars().any(char::is_control),
        "Use a valid Windows folder name."
    );
    if let Some(text) = notes {
        ensure!(
            db.execute(
                "UPDATE projects SET notes=?,updated=unixepoch() WHERE workspace=? AND name=?",
                params![text, workspace, name]
            )? == 1,
            "Unknown project"
        );
    } else {
        let dir = Path::new(workspace).join(name);
        fs::create_dir(&dir)?;
        if let Err(e) = db.execute(
            "INSERT INTO projects(workspace,name) VALUES (?,?)",
            params![workspace, name],
        ) {
            let _ = fs::remove_dir(dir);
            return Err(e.into());
        }
    }
    Ok(())
}
#[tauri::command]
fn save_project(
    state: State<Studio>,
    workspace: String,
    name: String,
    notes: Option<String>,
) -> Result<(), String> {
    state
        .db()
        .and_then(|db| project(&db, &workspace, &name, notes))
        .map_err(report)
}

#[derive(Serialize)]
struct Hardware {
    cpu: String,
    ram: u64,
    free: u64,
    disk: Option<u64>,
    gpu: String,
    drivers: Vec<String>,
    capabilities: Vec<String>,
    ffmpeg: bool,
}
#[tauri::command]
async fn hardware(state: State<'_, Studio>) -> Result<Hardware, String> {
    let data = state
        .db()
        .and_then(|db| moss::destination(&state, &db))
        .map_err(report)?;
    tauri::async_runtime::spawn_blocking(move || {
        use std::os::windows::process::CommandExt;
        use sysinfo::System;
        let mut s = System::new();
        s.refresh_memory();
        s.refresh_cpu_all();
        let disk = fs2::available_space(&data).ok();
        let system=PathBuf::from(std::env::var_os("SystemRoot").unwrap_or("C:\\Windows".into())).join("System32");
        let drivers=["vulkan-1.dll","nvcuda.dll","amdhip64.dll","amdhip64_6.dll","amdhip64_7.dll"]
          .iter().filter(|dll|system.join(dll).is_file()).map(|dll|dll.to_string()).collect();
        let capabilities=[("SSE4.2",is_x86_feature_detected!("sse4.2")),("AVX",is_x86_feature_detected!("avx")),("AVX2",is_x86_feature_detected!("avx2")),("FMA",is_x86_feature_detected!("fma"))]
            .into_iter().filter(|(_,yes)|*yes).map(|(name,_)|name.to_string()).collect();
        let gpu = std::process::Command::new(system.join("WindowsPowerShell/v1.0/powershell.exe"))
            .creation_flags(0x08000000)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                r#"$cards=Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*' -ErrorAction SilentlyContinue
                Get-CimInstance Win32_VideoController | ForEach-Object {
                  $name=$_.Name
                  $mem=($cards | Where-Object DriverDesc -eq $name | Select-Object -First 1).'HardwareInformation.qwMemorySize'
                  if($mem){"$name ($($_.AdapterCompatibility)) - $([math]::Round($mem/1GB,1)) GiB dedicated"}else{"$name ($($_.AdapterCompatibility)) - VRAM unknown"}
                }"#,
            ])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default();
        let ffmpeg = std::env::var_os("PATH")
            .is_some_and(|p| std::env::split_paths(&p).any(|dir| dir.join("ffmpeg.exe").is_file()));
        Hardware {
            gpu,
            drivers,capabilities,
            cpu: s
                .cpus()
                .first()
                .map(|c| c.brand().to_owned())
                .unwrap_or_default(),
            ram: s.total_memory(),
            free: s.available_memory(),
            disk,
            ffmpeg,
        }
    })
    .await
    .map_err(|e| e.to_string())
}
pub fn run() {
    let context = tauri::generate_context!();
    if matches!(
        std::env::args_os()
            .nth(1)
            .as_deref()
            .and_then(|s| s.to_str()),
        Some("--mcp" | "--json-rpc")
    ) {
        if let Err(e) = agent::serve(&context.config().identifier) {
            eprintln!("{e:#}");
            std::process::exit(1)
        }
        return;
    }
    tauri::Builder::default()
        .on_page_load(|view, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                crate::engine_client::release(view.label());
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            fs::create_dir_all(&data)?;
            let documents = app.path().document_dir()?;
            let legacy = documents.join("Audio Agent Studio");
            let workspace = if legacy.is_dir() {
                legacy
            } else {
                documents.join("Veenara Sound")
            };
            fs::create_dir_all(&workspace)?;
            let db = database(&data.join("studio.sqlite"), &workspace)?;
            app.manage(production::Staging::default());
            app.manage(hub::Server::default());
            app.manage(Studio {
                db: Mutex::new(db),
                data,
                transfer: Mutex::new(()),
                paused: AtomicBool::new(false),
                cancel: AtomicBool::new(false),
            });
            log::info!("Studio database ready");
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                crate::engine_client::release(window.label());
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<Studio>();
                if state.transfer.try_lock().is_err() {
                    api.prevent_close();
                    state
                        .cancel
                        .store(true, std::sync::atomic::Ordering::Relaxed);
                    state
                        .paused
                        .store(true, std::sync::atomic::Ordering::Relaxed);
                    let handle = window.clone();
                    std::thread::spawn(move || {
                        let state = handle.state::<Studio>();
                        if let Ok(guard) = state.transfer.lock() {
                            drop(guard);
                        }
                        let _ = handle.destroy();
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            crate::engine_client::engine_job,
            snapshot,
            agent::agent_state,
            agent::agent_action,
            agent::agent_write,
            agent::agent_media,
            agent::agent_connect,
            workflows::workflow_list,
            workflows::workflow_open,
            workflows::workflow_save,
            workflows::workflow_delete,
            workflows::workflow_export,
            workflows::workflow_write,
            production::production_list,
            production::production_open,
            production::production_save,
            production::production_delete,
            production::production_stage,
            production::production_reset,
            production::production_finish,
            hub::hub_server,
            hub::hub_csv,
            hub::hub_export,
            preference,
            save_project,
            disconnect,
            hardware,
            moss::setup_moss,
            moss::manage,
            moss::discover,
            moss::set_storage,
            moss::pause,
            effects::generate,
            effects::cancel_generation,
            effects::library,
            effects::annotate,
            effects::preview,
            speech::connect_drama,
            speech::narrate,
            speech::speech_history,
            speech::speech_preview,
            speech::speech_export,
            voices::voice_list,
            voices::voice_save,
            voices::voice_audio,
            voices::voice_export,
            voices::voice_delete,
            voices::voice_alias,
            changer::changer_state,
            changer::setup_seed,
            changer::import_clips,
            changer::record_clip,
            changer::convert_clips,
            changer::clip_audio,
            changer::clip_export,
            changer::clip_remove,
            tools::setup_tools,
            tools::process_audio,
            tools::tools_preview,
            transcript::setup_asr,
            transcript::transcribe,
            transcript::align_cue,
            transcript::transcript_list,
            transcript::transcript_open,
            transcript::transcript_save,
            transcript::transcript_export,
            transcript::transcript_delete,
            dialogue::screenplays,
            dialogue::save_screenplay,
            dialogue::open_screenplay,
            dialogue::delete_screenplay,
            dialogue::scene_preview,
            dialogue::dialogue_export,
            editor::timeline_list,
            editor::timeline_save,
            editor::timeline_open,
            editor::timeline_delete,
            editor::timeline_put,
            editor::timeline_media,
            editor::timeline_export,
            translation::setup_translation,
            translation::translate_dialogue,
            dubbing::dub_import,
            dubbing::dub_list,
            dubbing::dub_open,
            dubbing::dub_save,
            dubbing::dub_delete,
            dubbing::dub_separate,
            dubbing::dub_preview,
            dubbing::dub_export,
            effects::export_audio
        ])
        .run(context)
        .expect("Unable to start Veenara Sound");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projects_survive_restart_and_stay_in_workspace() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("studio.sqlite");
        let workspace = dir.path().to_str().unwrap();
        let db = database(&path, dir.path())?;
        project(&db, workspace, "Take 1", None)?;
        assert!(project(&db, workspace, "Take 1", None).is_err());
        assert!(project(&db, workspace, "../escape", None).is_err());
        project(&db, workspace, "Take 1", Some("hello".into()))?;
        put(&db, "theme", "dark")?;
        drop(db);
        let db = database(&path, dir.path())?;
        assert_eq!(get(&db, "theme")?.as_deref(), Some("dark"));
        assert_eq!(
            db.query_row("SELECT notes FROM projects", [], |r| r.get::<_, String>(0))?,
            "hello"
        );
        put(&db, "workspace", "other")?;
        assert!(project(&db, workspace, "Take 1", Some(String::new())).is_err());
        Ok(())
    }
}
