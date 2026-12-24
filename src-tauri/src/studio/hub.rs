use super::*;
use anyhow::{bail, Context};
use axum::{
    body::Bytes,
    extract::DefaultBodyLimit,
    http::{HeaderMap, Method, StatusCode, Uri},
    Json, Router,
};
use serde_json::{json, Value};
use tokio::{net::TcpListener, sync::oneshot};
use uuid::Uuid;

struct Session {
    token: String,
    port: u16,
    stop: oneshot::Sender<()>,
}
#[derive(Default)]
pub struct Server(Mutex<Option<Session>>);
impl Server {
    pub(super) fn stop(&self) {
        if let Ok(mut guard) = self.0.lock() {
            guard.take();
        }
    }
}

fn route(db: &Connection, method: &Method, path: &str, body: &[u8]) -> Result<Value> {
    let (tool, args) = match (method.as_str(), path) {
        ("GET", "/v1/tools") => return Ok(json!(agent::catalog())),
        ("GET", "/v1/jobs") => ("audio.list_jobs", json!({})),
        ("POST", "/v1/jobs") => {
            let row: Value = serde_json::from_slice(body)?;
            let name = row["method"].as_str().context("Expected method and args")?;
            ensure!(
                !matches!(
                    name,
                    "audio.list_jobs" | "audio.get_job_status" | "audio.cancel_job"
                ),
                "Use GET or DELETE for existing jobs."
            );
            return agent::call(db, name, &row["args"], |_| Ok(()));
        }
        ("GET" | "DELETE", _) => {
            let id = path
                .strip_prefix("/v1/jobs/")
                .context("Unknown route")?
                .parse::<i64>()?;
            (
                if method == Method::GET {
                    "audio.get_job_status"
                } else {
                    "audio.cancel_job"
                },
                json!({"job":id}),
            )
        }
        _ => bail!("Unknown route"),
    };
    agent::call(db, tool, &args, |_| Ok(()))
}
fn request(
    app: &tauri::AppHandle,
    token: &str,
    headers: HeaderMap,
    method: Method,
    uri: Uri,
    bytes: Bytes,
) -> (StatusCode, Json<Value>) {
    let error = |code, msg: &str| (code, Json(json!({"error":msg})));
    if headers.contains_key("origin")
        || headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            != Some(token)
    {
        return error(StatusCode::UNAUTHORIZED, "Session token required");
    }
    let state = app.state::<Studio>();
    let Ok(db) = state.db() else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "Database unavailable");
    };
    let server = app.state::<Server>();
    let Ok(session) = server.0.lock() else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "Session unavailable");
    };
    if session.as_ref().is_none_or(|s| s.token != token) || !agent::enabled(&db).unwrap_or(false) {
        return error(StatusCode::FORBIDDEN, "Local clients disabled");
    }
    match route(&db, &method, uri.path(), &bytes) {
        Ok(v) => (
            if method == Method::POST {
                StatusCode::ACCEPTED
            } else {
                StatusCode::OK
            },
            Json(v),
        ),
        Err(e) => error(StatusCode::BAD_REQUEST, &e.to_string()),
    }
}
#[tauri::command]
pub async fn hub_server(app: tauri::AppHandle, action: String) -> Result<Value, String> {
    let server = app.state::<Server>();
    let new = if action == "start" {
        if !app
            .state::<Studio>()
            .db()
            .and_then(|db| agent::enabled(&db))
            .map_err(report)?
        {
            return Err("Enable local clients first.".into());
        }
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| e.to_string())?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let token = Uuid::new_v4().to_string();
        let client = app.clone();
        let secret = token.clone();
        let router = Router::new()
            .fallback(
                move |headers: HeaderMap, method: Method, uri: Uri, bytes: Bytes| {
                    let handle = client.clone();
                    let key = secret.clone();
                    async move {
                        tokio::task::spawn_blocking(move || {
                            request(&handle, &key, headers, method, uri, bytes)
                        })
                        .await
                        .unwrap_or_else(|_| {
                            (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                Json(json!({"error":"Request failed"})),
                            )
                        })
                    }
                },
            )
            .layer(DefaultBodyLimit::max(1_048_576));
        let (stop, rx) = oneshot::channel();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async {
                    let _ = rx.await;
                })
                .await;
        });
        Some(Session { port, token, stop })
    } else {
        None
    };
    let mut guard = server.0.lock().map_err(|_| "Restart Studio.")?;
    if action == "stop" || new.is_some() {
        if let Some(old) = guard.take() {
            let _ = old.stop.send(());
        }
        *guard = new;
    }
    Ok(guard
        .as_ref()
        .map(|s| json!({"url":format!("http://127.0.0.1:{}/v1",s.port),"token":s.token}))
        .unwrap_or(Value::Null))
}

fn csv_items(text: &str) -> Result<Vec<Value>> {
    ensure!(text.len() <= 1_048_576, "CSV exceeds 1 MiB.");
    let mut reader = csv::Reader::from_reader(text.as_bytes());
    let headers = reader.headers()?.iter().collect::<Vec<_>>();
    ensure!(
        headers == ["name", "script"] || headers == ["name", "script", "takes"],
        "Expected name,script or name,script,takes."
    );
    let mut items = vec![];
    for row in reader.records() {
        let row = row?;
        let mut takes = vec![];
        for id in row.get(2).unwrap_or("").split_whitespace() {
            takes.push(
                id.parse::<u64>()
                    .context("Separate take IDs with spaces.")?,
            );
        }
        items.push(json!({"name":row[0].trim(),"script":row[1].trim(),"takes":takes}));
        ensure!(items.len() <= 32, "Up to 32 rows per batch.")
    }
    ensure!(!items.is_empty(), "Add at least one row.");
    Ok(items)
}
#[tauri::command]
pub fn hub_csv(text: String) -> Result<Vec<Value>, String> {
    csv_items(&text).map_err(report)
}

fn xml(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
fn write_package(
    db: &Connection,
    stage: &Path,
    dir: &Path,
    doc: &Value,
    ms: u64,
    fps: u32,
) -> Result<()> {
    ensure!(
        (1..=300000).contains(&ms) && matches!(fps, 24 | 25 | 30 | 50 | 60),
        "Invalid timeline timing."
    );
    let id = doc["id"].as_str().context("Choose a timeline.")?;
    let title = xml(doc["title"].as_str().context("Missing title")?);
    let tracks = doc["tracks"].as_array().context("Missing tracks")?;
    let clips = doc["clips"].as_array().context("Missing clips")?;
    ensure!(
        !clips.is_empty() && tracks.len() <= 16,
        "Choose a populated timeline."
    );
    let mut assets = std::collections::BTreeSet::new();
    for c in clips
        .iter()
        .chain(doc.get("video").filter(|v| !v.is_null()))
    {
        let asset = c["asset"].as_str().context("Missing asset")?;
        Uuid::parse_str(asset)?;
        if assets.insert(asset) {
            let bytes: Vec<u8> = db.query_row(
                "SELECT media FROM timeline_assets WHERE project=? AND id=?",
                params![id, asset],
                |r| r.get(0),
            )?;
            fs::write(dir.join(format!("{asset}.media")), bytes)?;
        }
    }
    let mut resources = String::new();
    let mut lanes = String::new();
    let mut stems = vec![];
    let solo = tracks.iter().any(|t| t["solo"] == true);
    for (i, tr) in tracks.iter().enumerate() {
        if !clips.iter().any(|c| c["track"] == tr["id"]) {
            continue;
        }
        let n = i + 1;
        let name = xml(tr["name"].as_str().context("Missing track name")?);
        let file = format!("Stem-{n:02}.wav");
        let path = dir.join(&file);
        let size = fs::copy(production::file(stage, 0, n), &path)?;
        ensure!(size == 44 + ms * 192, "Stem duration mismatch.");
        let url = reqwest::Url::from_file_path(&path)
            .map_err(|_| anyhow::anyhow!("Invalid workspace path"))?;
        let src = xml(url.as_str());
        let enabled = tr["mute"] != true && (!solo || tr["solo"] == true);
        let on = u8::from(enabled);
        resources += &format!(
            r#"<asset id="a{n}" name="{name}" start="0s" duration="{ms}/1000s" hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000"><media-rep kind="original-media" src="{src}"/></asset>"#
        );
        lanes += &format!(
            r#"<asset-clip ref="a{n}" name="{name}" lane="-{n}" offset="0s" start="0s" duration="{ms}/1000s" enabled="{on}"/>"#
        );
        stems.push(json!({"name":tr["name"],"file":file,"enabled":enabled}));
    }
    ensure!(!stems.is_empty(), "No stems.");
    let frames = (ms * fps as u64).div_ceil(1000);
    fs::write(
        dir.join("Resolve.fcpxml"),
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10"><resources><format id="f1" frameDuration="1/{fps}s" width="1920" height="1080"/>{resources}</resources>
<library><event name="Studio"><project name="{title}"><sequence format="f1" duration="{frames}/{fps}s" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k"><spine><gap name="Audio" offset="0s" start="0s" duration="{frames}/{fps}s">{lanes}</gap></spine></sequence></project></event></library></fcpxml>"#
        ),
    )?;
    fs::write(
        dir.join("project.json"),
        serde_json::to_vec_pretty(&json!({"version":1,"timeline":doc,"fps":fps,"stems":stems}))?,
    )?;
    fs::write(dir.join("Blender.py"), include_str!("blender_import.py"))?;
    Ok(())
}
#[tauri::command]
pub async fn hub_export(
    app: tauri::AppHandle,
    document: Value,
    ms: u64,
    fps: u32,
) -> Result<PathBuf, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<PathBuf> {
        let stage = app
            .state::<production::Staging>()
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("Restart Studio."))?
            .take()
            .context("Missing staged stems.")?;
        let state = app.state::<Studio>();
        let db = state.db()?;
        let root =
            PathBuf::from(get(&db, "workspace")?.context("Select workspace.")?).join("Interchange");
        ensure!(root.is_absolute(), "Select workspace.");
        fs::create_dir_all(&root)?;
        let folder = tempfile::Builder::new()
            .prefix("Studio-")
            .tempdir_in(root)?;
        write_package(&db, stage.path(), folder.path(), &document, ms, fps)?;
        Ok(folder.keep())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn csv_preserves_quoted_screenplays() -> Result<()> {
        let rows = csv_items(
            "\u{feff}name,script,takes\r\n\"A, B\",\"M: \"\"Hello\"\"\n[SFX: Bell]\",3 1\r\n",
        )?;
        assert_eq!(
            rows[0],
            json!({"name":"A, B","script":"M: \"Hello\"\n[SFX: Bell]","takes":[3,1]})
        );
        assert!(csv_items("name,script\nA,B,C").is_err());
        assert!(csv_items("name,script,takes\nA,B,-2").is_err());
        Ok(())
    }
    #[test]
    fn api_jobs_follow_desktop_permissions() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = database(&dir.path().join("test.sqlite"), dir.path())?;
        let submit = || {
            route(
                &db,
                &Method::POST,
                "/v1/jobs",
                br#"{"method":"audio.create_project","args":{"title":"Hello"}}"#,
            )
        };
        assert!(submit().is_err());
        put(&db, "agent_enabled", "1")?;
        let result = submit()?;
        assert_eq!(result["status"], "pending");
        let path = format!("/v1/jobs/{}", result["job"]);
        route(&db, &Method::DELETE, &path, &[])?;
        assert_eq!(route(&db, &Method::GET, &path, &[])?["status"], "canceled");
        assert!(route(
            &db,
            &Method::POST,
            "/v1/jobs",
            br#"{"method":"approve","args":{}}"#
        )
        .is_err());
        Ok(())
    }
}
