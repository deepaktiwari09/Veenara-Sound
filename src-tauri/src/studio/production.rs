use super::*;
use anyhow::{bail, Context};
use serde_json::{json, Value};
use std::{
    io::{Seek, SeekFrom},
    sync::atomic::Ordering,
};
use tauri::ipc::{InvokeBody, Request};
use tempfile::TempDir;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS productions(
      id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,document TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,updated INTEGER NOT NULL DEFAULT(unixepoch()));",
    )?;
    Ok(())
}
#[tauri::command]
pub fn production_list(state: State<Studio>) -> Result<Vec<(i64, String)>, String> {
    state
        .db()
        .and_then(|db| {
            let mut stmt =
                db.prepare("SELECT id,title FROM productions ORDER BY updated DESC,id DESC")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .map_err(report)
}
#[tauri::command]
pub fn production_open(state: State<Studio>, id: i64) -> Result<Value, String> {
    state.db().and_then(|db|{
        let (revision,text):(i64,String)=db.query_row("SELECT revision,document FROM productions WHERE id=?",[id],|r|Ok((r.get(0)?,r.get(1)?)))?;
        Ok(json!({"id":id,"revision":revision,"document":serde_json::from_str::<Value>(&text)?}))
    }).map_err(report)
}
fn store(db: &Connection, id: i64, revision: i64, document: Value) -> Result<Value> {
    let title = document["title"]
        .as_str()
        .context("Name the production.")?
        .trim();
    let chapters = document["chapters"].as_array().context("Add chapters.")?;
    let text = document.to_string();
    ensure!(
        !title.is_empty()
            && title.len() <= 400
            && (1..=128).contains(&chapters.len())
            && text.len() <= 8_000_000,
        "Use a production title, 1–128 chapters and at most 8 MB of text."
    );
    if id == 0 {
        db.execute(
            "INSERT INTO productions(title,document) VALUES(?,?)",
            params![title, text],
        )?;
        return Ok(json!({"id":db.last_insert_rowid(),"revision":1}));
    }
    ensure!(db.execute("UPDATE productions SET title=?,document=?,updated=unixepoch(),revision=revision+1 WHERE id=? AND revision=?",params![title,text,id,revision])?==1,"Production changed elsewhere. Reopen or save a copy.");
    Ok(json!({"id":id,"revision":revision+1}))
}
#[tauri::command]
pub fn production_save(
    state: State<Studio>,
    id: i64,
    revision: i64,
    document: Value,
) -> Result<Value, String> {
    state
        .db()
        .and_then(|db| store(&db, id, revision, document))
        .map_err(report)
}
#[tauri::command]
pub fn production_delete(state: State<Studio>, id: i64, revision: i64) -> Result<(), String> {
    state
        .db()
        .and_then(|db| {
            ensure!(
                db.execute(
                    "DELETE FROM productions WHERE id=? AND revision=?",
                    params![id, revision]
                )? == 1,
                "Reopen this production first."
            );
            Ok(())
        })
        .map_err(report)
}

// Only accept canonical editor WAVs. Stage one render at a time so an entire book
// never has to fit in memory or cross the IPC boundary in one message.
#[derive(Default)]
pub struct Staging(pub(super) Mutex<Option<TempDir>>);
#[tauri::command]
pub fn production_reset(stage: State<Staging>, start: bool) -> Result<(), String> {
    *stage.0.lock().map_err(|_| "Restart Studio")? = if start {
        Some(tempfile::tempdir().map_err(|e| e.to_string())?)
    } else {
        None
    };
    Ok(())
}
pub(super) fn file(dir: &Path, index: usize, track: usize) -> PathBuf {
    dir.join(format!("{index:03}-{track:02}.wav"))
}
#[tauri::command]
pub async fn production_stage(app: tauri::AppHandle, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Expected WAV".into());
    };
    let number = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok()?.parse::<usize>().ok())
            .ok_or("Missing chapter or track")
    };
    let index = number("x-chapter")?;
    let track = number("x-track")?;
    let data = data.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        ensure!(index < 128 && track <= 16, "Invalid chapter or track.");
        editor::check_wave(&data)?;
        let stage = app.state::<Staging>();
        let guard = stage
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("Restart Studio."))?;
        let dir = guard.as_ref().context("Start a new production export.")?;
        fs::write(file(dir.path(), index, track), data)?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
fn clean(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_alphanumeric() || " -_".contains(c) {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect::<String>()
        .trim()
        .to_string()
}
fn metadata(name: &str) -> String {
    name.replace(['\r', '\n', '\0'], " ")
        .replace('\\', "\\\\")
        .replace('=', "\\=")
        .replace(';', "\\;")
        .replace('#', "\\#")
}
fn book(dir: &Path, out: &Path, title: &str, names: &[String], cancel: &AtomicBool) -> Result<()> {
    let mut start = 0u64;
    let mut tags = format!(";FFMETADATA1\ntitle={}\n", metadata(title));
    let pcm = dir.join("book.pcm");
    let mut stream = fs::File::create(&pcm)?;
    for (i, name) in names.iter().enumerate() {
        ensure!(!cancel.load(Ordering::Relaxed), "Canceled.");
        let mut wav = fs::File::open(file(dir, i, 0))?;
        wav.seek(SeekFrom::Start(44))?;
        let end = start + std::io::copy(&mut wav, &mut stream)? / 4;
        tags += &format!(
            "[CHAPTER]\nTIMEBASE=1/48000\nSTART={start}\nEND={end}\ntitle={}\n",
            metadata(name)
        );
        start = end;
    }
    drop(stream);
    let meta = dir.join("chapters.txt");
    fs::write(&meta, tags)?;
    let mut cmd = tools::ffmpeg()?;
    cmd.args(["-f", "s16le", "-ar", "48000", "-ac", "2", "-i"])
        .arg(pcm)
        .args(["-f", "ffmetadata", "-i"])
        .arg(meta)
        .args([
            "-map",
            "0:a:0",
            "-map_metadata",
            "1",
            "-map_chapters",
            "1",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            "-f",
            "ipod",
        ])
        .arg(out);
    changer::run(
        &mut cmd,
        cancel,
        7200,
        "Cannot encode chaptered AAC audiobook",
    )
}
fn export(
    dir: &Path,
    root: &Path,
    title: &str,
    names: &[String],
    preset: &str,
    cancel: &AtomicBool,
) -> Result<PathBuf> {
    ensure!(
        (1..=128).contains(&names.len()) && names.iter().all(|name| !name.trim().is_empty()),
        "Name every chapter."
    );
    ensure!(root.is_absolute(), "Select a workspace.");
    fs::create_dir_all(root)?;
    let result = tempfile::Builder::new()
        .prefix(&format!("{}-", clean(title)))
        .tempdir_in(root)?;
    if preset == "m4b" {
        book(
            dir,
            &result.path().join("Audiobook.m4b"),
            title,
            names,
            cancel,
        )?;
    } else {
        for (i, name) in names.iter().enumerate() {
            ensure!(!cancel.load(Ordering::Relaxed), "Canceled.");
            let base = format!("{:03}-{}", i + 1, clean(name));
            if preset == "stems" {
                let mut count = 0;
                for t in 1..=16 {
                    let wav = file(dir, i, t);
                    if wav.is_file() {
                        fs::copy(wav, result.path().join(format!("{base}-Stem-{t:02}.wav")))?;
                        count += 1;
                    }
                }
                ensure!(count > 0, "No stems for chapter {}", i + 1);
                continue;
            }
            let input = file(dir, i, 0);
            if preset == "wav" {
                fs::copy(input, result.path().join(format!("{base}.wav")))?;
                continue;
            }
            let codec: &[&str] = match preset {
                "mp3" => &["-c:a", "libmp3lame", "-b:a", "192k"],
                "m4a" => &["-c:a", "aac", "-b:a", "192k"],
                "flac" => &["-c:a", "flac"],
                _ => bail!("Unknown production preset."),
            };
            let mut cmd = tools::ffmpeg()?;
            tools::source(&mut cmd, &input)?;
            cmd.args(codec)
                .arg("-metadata")
                .arg(format!("title={name}"))
                .arg("-metadata")
                .arg(format!("album={title}"))
                .arg("-metadata")
                .arg(format!("track={}", i + 1))
                .arg(result.path().join(format!("{base}.{preset}")));
            changer::run(&mut cmd, cancel, 600, "Cannot encode chapter")?;
        }
    }
    ensure!(!cancel.load(Ordering::Relaxed), "Canceled.");
    Ok(result.keep())
}
#[tauri::command]
pub async fn production_finish(
    app: tauri::AppHandle,
    title: String,
    names: Vec<String>,
    preset: String,
) -> Result<PathBuf, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<PathBuf> {
        let state = app.state::<Studio>();
        let _lock = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Another job is running."))?;
        state.cancel.store(false, Ordering::Relaxed);
        let root = {
            let db = state.db()?;
            PathBuf::from(get(&db, "workspace")?.context("Select a workspace.")?)
                .join("Production exports")
        };
        let dir = app
            .state::<Staging>()
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("Restart Studio."))?
            .take()
            .context("Missing staged audio.")?;
        export(dir.path(), &root, &title, &names, &preset, &state.cancel)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn revisions_protect_chapter_order() -> Result<()> {
        let db = Connection::open_in_memory()?;
        init(&db)?;
        let first = json!({"title":"Story","chapters":["A","B"]});
        store(&db, 0, 0, first.clone())?;
        store(&db, 1, 1, json!({"title":"Story","chapters":["B","A"]}))?;
        assert!(store(&db, 1, 1, first).is_err());
        let text: String =
            db.query_row("SELECT document FROM productions WHERE id=1", [], |r| {
                r.get(0)
            })?;
        assert_eq!(serde_json::from_str::<Value>(&text)?["chapters"][0], "B");
        Ok(())
    }
    #[test]
    #[ignore = "requires DRAMA_FIXTURES, FFmpeg and ffprobe"]
    fn chapter_boundaries_and_presets() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let cancel = AtomicBool::new(false);
        let input = PathBuf::from(std::env::var("DRAMA_FIXTURES")?).join("01_neutral.wav");
        for i in 0..2 {
            let mut cmd = tools::ffmpeg()?;
            tools::source(&mut cmd, &input)?;
            cmd.args([
                "-t",
                if i == 0 { "1.25" } else { "2" },
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "pcm_s16le",
                "-bitexact",
            ])
            .arg(file(dir, i, 0));
            changer::run(&mut cmd, &cancel, 30, "Fixture conversion failed")?;
            editor::check_wave(&fs::read(file(dir, i, 0))?)?;
            fs::copy(file(dir, i, 0), file(dir, i, 1))?;
        }
        let names = ["Opening #1; A=B".into(), "दूसरा".into()];
        for preset in ["m4b", "mp3", "wav", "m4a", "flac", "stems"] {
            let folder = export(dir, dir, "Story", &names, preset, &cancel)?;
            if preset != "m4b" {
                assert_eq!(fs::read_dir(folder)?.count(), 2);
                continue;
            }
            let out = std::process::Command::new("ffprobe")
                .args(["-v", "error", "-show_chapters", "-of", "json"])
                .arg(folder.join("Audiobook.m4b"))
                .output()?;
            let chapters = &serde_json::from_slice::<Value>(&out.stdout)?["chapters"];
            assert_eq!(chapters.as_array().unwrap().len(), 2);
            assert_eq!(chapters[0]["tags"]["title"], names[0]);
            assert_eq!(chapters[1]["tags"]["title"], names[1]);
            assert_eq!(chapters[1]["start_time"], "1.250000");
            assert_eq!(chapters[1]["end_time"], "3.250000");
        }
        Ok(())
    }
}
