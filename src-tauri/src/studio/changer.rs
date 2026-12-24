use super::*;
use anyhow::Context;
use serde::Deserialize;
use std::{
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;

const SEED: moss::Asset = (
    "seed-vc-mlx-q8_0.gguf",
    3120809440,
    "17aaccb16e230a5b105187b7bccf3a67ec9899047cddac255c335c73091a88c8",
);
const BASE:&str="https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/11e3c47bb075d56ca5ecce2a71efd10a912188a9/SeedVC-MLX-GGUF/";
const RATE: usize = 88200;
pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS changer_clips(
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, source INTEGER, recipe TEXT,
      pcm BLOB NOT NULL, created INTEGER NOT NULL DEFAULT(unixepoch()));",
    )?;
    Ok(())
}
#[derive(Deserialize, Serialize)]
pub struct Options {
    voice: Option<i64>,
    pitch: i32,
    clean: bool,
    actor: bool,
    steps: u32,
    backend: String,
}
#[derive(Serialize)]
pub struct Clip {
    id: i64,
    name: String,
    source: Option<i64>,
    recipe: Option<Options>,
    seconds: f64,
    created: i64,
}
#[derive(Serialize)]
pub struct Inventory {
    clips: Vec<Clip>,
    model: Option<String>,
    runtime: Option<String>,
}
#[tauri::command]
pub fn changer_state(state: State<Studio>) -> Result<Inventory, String> {
    state.db().and_then(|db|{
        let mut stmt=db.prepare("SELECT id,name,source,recipe,length(pcm),created FROM changer_clips ORDER BY id DESC")?;
        let mut rows=stmt.query([])?;
        let mut clips=vec![];
        while let Some(r)=rows.next()?{
            let recipe=r.get::<_,Option<String>>(3)?.map(|s|serde_json::from_str(&s)).transpose()?;
            clips.push(Clip{id:r.get(0)?,name:r.get(1)?,source:r.get(2)?,recipe,seconds:r.get::<_,i64>(4)? as f64/RATE as f64,created:r.get(5)?});
        }
        Ok(Inventory{clips,model:get(&db,"seed_model")?,runtime:get(&db,"seed_runtime")?.or(get(&db,"drama_runtime")?)})
    }).map_err(report)
}
#[tauri::command]
pub async fn setup_seed(
    app: tauri::AppHandle,
    model: Option<PathBuf>,
    runtime: PathBuf,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let state = app.state::<Studio>();
        let _lock = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Model busy"))?;
        state.paused.store(false, Ordering::Relaxed);
        speech::runtime_copy(&runtime)?;
        let path = if let Some(path) = model {
            ensure!(
                path.is_absolute() && path.is_file(),
                "Select the Seed-VC Q8_0 GGUF."
            );
            moss::verify(&path, SEED)?;
            path
        } else {
            let folder = state.data.join("seed-vc");
            fs::create_dir_all(&folder)?;
            moss::download(&folder, &[SEED], BASE, &state.paused, |fraction| {
                let _ = app.emit("seed-progress", fraction);
            })?;
            folder.join(SEED.0)
        };
        let mut db = state.db()?;
        let tx = db.transaction()?;
        put(&tx, "seed_model", &path.to_string_lossy())?;
        put(&tx, "seed_runtime", &runtime.to_string_lossy())?;
        tx.commit()?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
pub(super) fn run(
    cmd: &mut Command,
    cancel: &AtomicBool,
    timeout: u64,
    message: &str,
) -> Result<()> {
    capture(cmd, cancel, timeout, message, Stdio::null())
}
pub(super) fn capture(
    cmd: &mut Command,
    cancel: &AtomicBool,
    timeout: u64,
    message: &str,
    output: Stdio,
) -> Result<()> {
    ensure!(!cancel.load(Ordering::Relaxed), "Canceled");
    let mut child = cmd
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(output)
        .stderr(Stdio::null())
        .spawn()?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                ensure!(status.success(), "{message} ({status})");
                return Ok(());
            }
            Ok(None)
                if !cancel.load(Ordering::Relaxed)
                    && start.elapsed() < Duration::from_secs(timeout) =>
            {
                std::thread::sleep(Duration::from_millis(125));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                anyhow::bail!("Job canceled or timed out.");
            }
        }
    }
}
fn pcm(path: &Path, filters: &str, cancel: &AtomicBool) -> Result<Vec<u8>> {
    let temp = tempfile::tempdir()?;
    let out = temp.path().join("audio.pcm");
    let mut cmd = Command::new(effects::ffmpeg()?);
    cmd.args([
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "wav,mp3,flac,ogg,mp4,mov,matroska,webm,aac,avi,asf,mpeg,mpegts,aiff,ac3",
        "-i",
    ])
    .arg(path)
    .args([
        "-map", "0:a:0", "-vn", "-t", "31", "-af", filters, "-ar", "44100", "-ac", "1", "-f",
        "s16le",
    ])
    .arg(&out);
    run(
        &mut cmd,
        cancel,
        90,
        "FFmpeg could not process the first audio track. Check file format and filter availability",
    )?;
    let bytes = fs::read(out)?;
    check_audio(&bytes)?;
    Ok(bytes)
}
fn check_audio(bytes: &[u8]) -> Result<()> {
    ensure!(
        (RATE..=30 * RATE).contains(&bytes.len()) && bytes.len().is_multiple_of(2),
        "Use clips of 1–30 seconds."
    );
    ensure!(
        bytes
            .chunks_exact(2)
            .any(|s| i16::from_le_bytes([s[0], s[1]]).unsigned_abs() > 32),
        "No audible signal."
    );
    Ok(())
}
fn save(
    db: &Connection,
    name: &str,
    source: Option<i64>,
    recipe: Option<&Options>,
    bytes: &[u8],
) -> Result<i64> {
    check_audio(bytes)?;
    let json = recipe.map(serde_json::to_string).transpose()?;
    db.execute(
        "INSERT INTO changer_clips(name,source,recipe,pcm) VALUES(?,?,?,?)",
        params![name, source, json, bytes],
    )?;
    Ok(db.last_insert_rowid())
}
#[tauri::command]
pub fn record_clip(state: State<Studio>, request: tauri::ipc::Request<'_>) -> Result<i64, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected PCM audio".into());
    };
    state
        .db()
        .and_then(|db| save(&db, "Microphone", None, None, bytes))
        .map_err(report)
}
#[tauri::command]
pub async fn import_clips(
    app: tauri::AppHandle,
    paths: Option<Vec<PathBuf>>,
) -> Result<Vec<i64>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<i64>> {
        let Some(paths) = paths
            .map(|rows| {
                rows.into_iter()
                    .map(tauri_plugin_dialog::FilePath::Path)
                    .collect()
            })
            .or_else(|| {
                app.dialog()
                    .file()
                    .add_filter(
                        "Audio or video",
                        &[
                            "wav", "mp3", "flac", "ogg", "m4a", "aac", "mp4", "mov", "mkv", "webm",
                            "avi", "wma", "aiff",
                        ],
                    )
                    .blocking_pick_files()
            })
        else {
            return Ok(vec![]);
        };
        ensure!(paths.len() <= 16, "Choose up to 16 files.");
        let state = app.state::<Studio>();
        let _lock = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Model busy"))?;
        state.cancel.store(false, Ordering::Relaxed);
        let mut clips = vec![];
        for file in paths {
            let path = file.into_path()?;
            let name = path
                .file_name()
                .context("Invalid filename")?
                .to_string_lossy()
                .into_owned();
            let bytes = pcm(&path, "anull", &state.cancel).with_context(|| name.clone())?;
            clips.push((name, bytes));
        }
        let mut db = state.db()?;
        let tx = db.transaction()?;
        let ids = clips
            .iter()
            .map(|(name, bytes)| save(&tx, name, None, None, bytes))
            .collect::<Result<Vec<_>>>()?;
        tx.commit()?;
        Ok(ids)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
fn transform(
    dir: &Path,
    model: Option<&Path>,
    bytes: &[u8],
    opts: &Options,
    cancel: &AtomicBool,
) -> Result<Vec<u8>> {
    let raw = dir.join("original.wav");
    let input = dir.join("input.wav");
    let output = dir.join("output.wav");
    if output.exists() {
        fs::remove_file(&output)?;
    }
    fs::write(&raw, speech::wave(bytes))?;
    if opts.clean {
        let clean = pcm(&raw, "afftdn=nr=10:nf=-40:tn=1", cancel)?;
        fs::write(&input, speech::wave(&clean))?;
    } else {
        fs::rename(raw, &input)?;
    }
    let processed = if let Some(path) = model {
        let mut cmd = Command::new(dir.join("audiocpp_cli.exe"));
        cmd.current_dir(dir)
            .env("HF_HUB_OFFLINE", "1")
            .env("TEMP", dir)
            .env("TMP", dir)
            .args([
                "--task",
                "vc",
                "--family",
                "seed_vc",
                "--task-route",
                "v2_vc",
                "--backend",
                &opts.backend,
                "--mode",
                "offline",
                "--model",
            ])
            .arg(path)
            .arg("--audio")
            .arg(&input)
            .arg("--voice-ref")
            .arg(dir.join("reference.wav"))
            .args([
                "--seed",
                "123",
                "--threads",
                "8",
                "--num-inference-steps",
                &opts.steps.to_string(),
                "--request-option",
                if opts.actor {
                    "intelligibility_guidance_scale=0.9"
                } else {
                    "intelligibility_guidance_scale=0.7"
                },
                "--request-option",
                if opts.actor {
                    "similarity_guidance_scale=0.5"
                } else {
                    "similarity_guidance_scale=0.7"
                },
                "--out",
            ])
            .arg(&output);
        run(
            &mut cmd,
            cancel,
            900,
            "Seed-VC failed. Try CPU, a shorter clip or another reference",
        )?;
        output
    } else {
        input
    };
    let mut filters = vec![];
    if opts.pitch != 0 {
        filters.push(format!(
            "rubberband=pitch={:.8}:formant={}",
            2f64.powf(opts.pitch as f64 / 12.),
            if opts.actor { "preserved" } else { "shifted" }
        ));
    }
    filters.push("alimiter=limit=0.98:level=false:latency=true".into());
    if opts.actor {
        // Trim in the destination sample domain; Seed-VC runs at a lower rate.
        filters.push(format!(
            "aresample=44100,apad,atrim=end_sample={}",
            bytes.len() / 2
        ));
    }
    pcm(&processed, &filters.join(","), cancel)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn options() -> Options {
        Options {
            voice: None,
            pitch: -3,
            actor: true,
            clean: true,
            steps: 10,
            backend: "vulkan".into(),
        }
    }
    #[test]
    #[ignore = "requires DRAMA_FIXTURES and FFmpeg with rubberband"]
    fn video_to_actor_take() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("sample.mp4");
        let input = PathBuf::from(std::env::var("DRAMA_FIXTURES")?).join("01_neutral.wav");
        let cancel = AtomicBool::new(false);
        let mut cmd = Command::new(effects::ffmpeg()?);
        cmd.args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=black:s=64x64:r=5",
            "-i",
        ])
        .arg(input)
        .args(["-t", "4", "-c:v", "mpeg4", "-c:a", "aac"])
        .arg(&path);
        run(&mut cmd, &cancel, 30, "Fixture preparation failed")?;
        let source = pcm(&path, "anull", &cancel)?;
        let converted = transform(temp.path(), None, &source, &options(), &cancel)?;
        assert_eq!(source.len(), converted.len());
        assert_ne!(source, converted);
        let db = database(&temp.path().join("studio.db"), temp.path())?;
        let id = save(&db, "sample", None, None, &source)?;
        let result = save(&db, "sample", Some(id), Some(&options()), &converted)?;
        assert_eq!(&audio(&db, id)?[44..], source);
        assert_eq!(&audio(&db, result)?[44..], converted);
        cancel.store(true, Ordering::Relaxed);
        assert!(transform(temp.path(), None, &source, &options(), &cancel).is_err());
        Ok(())
    }
    #[test]
    #[ignore = "requires Seed-VC GGUF, audio.cpp runtime and existing speech fixtures"]
    fn local_seed_vc() -> Result<()> {
        let root = PathBuf::from(std::env::var("DRAMA_FIXTURES")?);
        let model = PathBuf::from(std::env::var("SEED_MODEL")?);
        moss::verify(&model, SEED)?;
        let dir = speech::runtime_copy(Path::new(&std::env::var("DRAMA_RUNTIME")?))?;
        let cancel = AtomicBool::new(false);
        let mut source = pcm(&root.join("01_neutral.wav"), "anull", &cancel)?;
        // An odd sample count catches one-sample drift during resampling.
        if source.len().is_multiple_of(4) {
            source.truncate(source.len() - 2);
        }
        let target = pcm(&root.join("02_happy.wav"), "anull", &cancel)?;
        fs::write(dir.path().join("reference.wav"), speech::wave(&target))?;
        let mut opts = options();
        opts.clean = false;
        opts.pitch = 0;
        opts.backend = std::env::var("SEED_BACKEND").unwrap_or(opts.backend);
        let converted = transform(dir.path(), Some(&model), &source, &opts, &cancel)?;
        assert_ne!(source, converted);
        assert_eq!(source.len(), converted.len());
        Ok(())
    }
}
#[tauri::command]
pub async fn convert_clips(
    app: tauri::AppHandle,
    ids: Vec<i64>,
    options: Options,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        ensure!(
            (1..=16).contains(&ids.len())
                && (-12..=12).contains(&options.pitch)
                && (5..=60).contains(&options.steps)
                && matches!(options.backend.as_str(), "cpu" | "vulkan"),
            "Invalid conversion options."
        );
        ensure!(
            options.voice.is_some() || options.pitch != 0 || options.clean,
            "Choose a reference, pitch shift or cleanup."
        );
        let state = app.state::<Studio>();
        let _lock = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Model busy"))?;
        state.cancel.store(false, Ordering::Relaxed);
        let (dir, model) = if let Some(id) = options.voice {
            let (model, runtime) = {
                let db = state.db()?;
                (
                    PathBuf::from(get(&db, "seed_model")?.context("Connect Seed-VC first.")?),
                    PathBuf::from(
                        get(&db, "seed_runtime")?.context("Choose the audio.cpp runtime.")?,
                    ),
                )
            };
            let dir = speech::runtime_copy(&runtime)?;
            let db = state.db()?;
            ensure!(
                voices::reference(&db, id, dir.path())?.is_some(),
                "Choose a Voice Lab profile with audio."
            );
            drop(db);
            moss::verify(&model, SEED)?;
            (dir, Some(model))
        } else {
            (tempfile::tempdir()?, None)
        };
        for (n, id) in ids.iter().enumerate() {
            app.emit("conversion-progress", (n + 1, ids.len()))?;
            let (name, bytes): (String, Vec<u8>) = state.db()?.query_row(
                "SELECT name,pcm FROM changer_clips WHERE id=? AND source IS NULL",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let converted = transform(
                dir.path(),
                model.as_deref(),
                &bytes,
                &options,
                &state.cancel,
            )
            .with_context(|| name.clone())?;
            ensure!(!state.cancel.load(Ordering::Relaxed), "Conversion canceled");
            let db = state.db()?;
            save(&db, &name, Some(*id), Some(&options), &converted)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
fn audio(db: &Connection, id: i64) -> Result<Vec<u8>> {
    let bytes: Vec<u8> = db.query_row("SELECT pcm FROM changer_clips WHERE id=?", [id], |r| {
        r.get(0)
    })?;
    Ok(speech::wave(&bytes))
}
#[tauri::command]
pub async fn clip_audio(state: State<'_, Studio>, id: i64) -> Result<tauri::ipc::Response, String> {
    state
        .db()
        .and_then(|db| audio(&db, id))
        .map(tauri::ipc::Response::new)
        .map_err(report)
}
#[tauri::command]
pub fn clip_remove(state: State<Studio>, id: i64) -> Result<(), String> {
    state.db().and_then(|db|{
        ensure!(db.execute("DELETE FROM changer_clips WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM changer_clips WHERE source=?1)",[id])?==1,"Remove converted takes before deleting their original.");
        Ok(())
    }).map_err(report)
}
#[tauri::command]
pub async fn clip_export(
    app: tauri::AppHandle,
    job: Option<i64>,
    id: i64,
    mp3: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let ext = if mp3 { "mp3" } else { "wav" };
        if let Some(file) = agent::destination(&app, job, Some(ext), || {
            app.dialog()
                .file()
                .add_filter("Voice", &[ext])
                .set_file_name(format!("Voice-{id}.{ext}"))
                .blocking_save_file()
        })? {
            let path = file.into_path()?;
            ensure!(
                path.extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case(ext)),
                "Select a .{ext} file."
            );
            let bytes = app.state::<Studio>().db().and_then(|db| audio(&db, id))?;
            effects::write_audio(&path, &bytes, mp3)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
