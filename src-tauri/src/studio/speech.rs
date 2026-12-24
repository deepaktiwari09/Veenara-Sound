use super::*;
use anyhow::Context;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;

const MODEL_HASH: &str = "5CB86588EFF6404F4482830CFD3D69713F27115C02530A29F772535262FB7826";
const BINARIES: [(&str, &str); 11] = [
    (
        "audiocpp_cli.exe",
        "21ACF25E065BFCB46C1AB460162D476EB2C24D63F189EBA6BA70D39DD0832AAB",
    ),
    (
        "msvcp140.dll",
        "0F885B509A685D2BBFA652FED26B5FB31D88FBDAB0A978C641D1C7B8AA460AA9",
    ),
    (
        "msvcp140_1.dll",
        "BFAD5AEF4C63A669E3C140655CDFDF395B6C979B400A447BD5DCB65ED8826C3D",
    ),
    (
        "msvcp140_2.dll",
        "3EA06F0EE098B4823CB79599DF3780E7F23CCE52C19AAC31D2A0D47EFE33A5E9",
    ),
    (
        "msvcp140_atomic_wait.dll",
        "640B2AEFCED484D0368EEA5BDD06ADDD0658A3A70A49256E560D6923B404A479",
    ),
    (
        "msvcp140_codecvt_ids.dll",
        "F2069A52880EC885EE7F0511186100EB7FADA0411A2B4948FAFEA7735B878A18",
    ),
    (
        "vcomp140.dll",
        "55ABA23CDCD6484FBB06F4155B8CA75ADFCE7A881F10AFD0C49457165E677164",
    ),
    (
        "vcruntime140.dll",
        "D5E4D9A3E835FA679450145D6A7D94E36573A509317111904D9B3712C30D9066",
    ),
    (
        "vcruntime140_1.dll",
        "1F2D41C4AA5DB0BC33EBF7B66D72943A817D7CE6CBE880502A9403823633093F",
    ),
    (
        "vcruntime140_threads.dll",
        "219915CF20822F34D5E7C1FDD4E21AE7F3396881096C51036225FB8F84B47AFA",
    ),
    (
        "LICENSE",
        "7E125ADCED85B7F84C04371179D15D51FBD702CEFD060A37043FE38D6EB1722E",
    ),
];

fn verify(path: &Path, expected: &str) -> Result<()> {
    let mut file = fs::File::open(path).with_context(|| format!("Missing {}", path.display()))?;
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash)?;
    ensure!(
        format!("{:X}", hash.finalize()) == expected,
        "Unexpected file: {}. Use Drama-3 V2 Q2_K/Q8 and audio.cpp 0.9.4 Vulkan.",
        path.display()
    );
    Ok(())
}
fn prepare(model: &Path, runtime: &Path) -> Result<tempfile::TempDir> {
    ensure!(
        model.is_absolute() && runtime.is_absolute() && model.is_file() && runtime.is_dir(),
        "Choose a GGUF file and the audio.cpp runtime directory."
    );
    ensure!(
        model.metadata()?.len() == 17053647360,
        "Expected the 17.05 GB Drama-3 V2 Q2_K/Q8 GGUF."
    );
    let dir = runtime_copy(runtime)?;
    verify(model, MODEL_HASH)?;
    Ok(dir)
}
pub(super) fn runtime_copy(runtime: &Path) -> Result<tempfile::TempDir> {
    ensure!(
        runtime.is_absolute() && runtime.is_dir(),
        "Select the audio.cpp 0.9.4 Windows Vulkan runtime directory."
    );
    let dir = tempfile::tempdir()?;
    for (name, hash) in BINARIES {
        let dest = dir.path().join(name);
        fs::copy(runtime.join(name), &dest)
            .with_context(|| format!("Check the runtime directory for {name}"))?;
        verify(&dest, hash)?;
    }
    Ok(dir)
}
#[tauri::command]
pub async fn connect_drama(
    app: tauri::AppHandle,
    model: PathBuf,
    runtime: PathBuf,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Model busy"))?;
        prepare(&model, &runtime)?;
        let mut db = state.db()?;
        let tx = db.transaction()?;
        put(&tx, "drama", &model.to_string_lossy())?;
        put(&tx, "drama_runtime", &runtime.to_string_lossy())?;
        tx.commit()?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}

#[derive(Deserialize, Serialize, Clone, PartialEq)]
struct Line {
    text: String,
    pause: u32,
    seed: u32,
}
#[derive(Deserialize, Serialize)]
pub struct Script {
    #[serde(default)]
    voice: Option<i64>,
    source: String,
    language: String,
    style: String,
    speed: f32,
    volume: i32,
    dictionary: String,
    normalize: bool,
    lines: Vec<Line>,
}
#[derive(Serialize)]
pub struct Recording {
    id: i64,
    recipe: Script,
    created: i64,
}
impl Script {
    fn validate(&self) -> Result<()> {
        ensure!(
            (1..=64).contains(&self.lines.len())
                && self.source.len() <= 60000
                && self.dictionary.len() <= 8000,
            "Use 1–64 segments per narration."
        );
        ensure!(
            matches!(
                self.language.as_str(),
                "Auto" | "English" | "Hindi" | "Hinglish"
            ) && matches!(
                self.style.as_str(),
                "neutral" | "happy" | "sad" | "excited" | "whispering"
            ),
            "Unknown delivery preset."
        );
        ensure!(
            (0.75..=1.5).contains(&self.speed) && (-18..=6).contains(&self.volume),
            "Invalid audio controls."
        );
        for line in &self.lines {
            ensure!(
                !line.text.trim().is_empty()
                    && line.text.chars().count() <= 180
                    && line.pause <= 5000
                    && !line.text.contains('\0'),
                "Use up to 180 characters per sentence and five seconds per pause."
            );
        }
        Ok(())
    }
}

fn memory() -> u64 {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    sys.available_memory()
}
fn preflight() -> Result<()> {
    let free = memory();
    ensure!(free>=20<<30,"Drama-3 requires 20 GiB available RAM. Currently {:.1} GiB. Close unused apps and try again.",free as f64/1073741824.);
    Ok(())
}
fn process(wav: &Path, speed: f32, volume: i32) -> Result<Vec<u8>> {
    let out = Command::new(effects::ffmpeg()?)
        .creation_flags(0x08000000)
        .args(["-nostdin", "-v", "error", "-xerror", "-i"])
        .arg(wav)
        .args([
            "-af",
            &format!(
                "atempo={speed},volume={volume}dB,alimiter=limit=0.98:level=false:latency=true"
            ),
            "-ar",
            "44100",
            "-ac",
            "1",
            "-f",
            "s16le",
            "pipe:1",
        ])
        .output()?;
    ensure!(
        out.status.success()
            && out.stdout.len() > 4410
            && out
                .stdout
                .chunks_exact(2)
                .any(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs() > 15),
        "Silent or invalid Drama output. Try shorter text or another seed."
    );
    Ok(out.stdout)
}
fn render_line(
    model: &Path,
    dir: &Path,
    reference: Option<&str>,
    script: &Script,
    line: &Line,
    cancel: &AtomicBool,
) -> Result<Vec<u8>> {
    preflight()?;
    ensure!(!cancel.load(Ordering::Relaxed), "Speech canceled");
    let temp = tempfile::tempdir_in(dir)?;
    let wav = temp.path().join("voice.wav");
    let log = temp.path().join("run.log");
    let stdout = fs::File::create(&log)?;
    let prompt = if script.style == "neutral" {
        line.text.clone()
    } else {
        format!("[{}] {}", script.style, line.text)
    };
    let mut cmd = Command::new(dir.join("audiocpp_cli.exe"));
    if let Some(transcript) = reference {
        cmd.arg("--voice-ref")
            .arg(dir.join("reference.wav"))
            .arg("--request-option")
            .arg(format!("reference_text={transcript}"))
            .args([
                "--session-option",
                "fish_drama3.codec_encoder_f32_accumulation=true",
                "--session-option",
                "fish_drama3.codec_encoder_chunk_samples=65536",
                "--session-option",
                "fish_drama3.backbone_prefill_cache_mb=64",
                "--session-option",
                "fish_drama3.tower_prefill_cache_mb=64",
                "--request-option",
                "text_chunk_mode=endline",
                "--request-option",
                "skip_empty_chunks=false",
            ]);
    }
    let mut child = cmd
        .current_dir(dir)
        .creation_flags(0x08000000)
        .env("HF_HUB_OFFLINE", "1")
        .env("OMP_NUM_THREADS", "8")
        .env("TEMP", temp.path())
        .env("TMP", temp.path())
        .args([
            "--task",
            if reference.is_some() { "clon" } else { "tts" },
            "--family",
            "fish_drama3",
            "--backend",
            "vulkan",
            "--device",
            "0",
            "--mode",
            "offline",
            "--model",
        ])
        .arg(model)
        .args([
            "--text",
            &prompt,
            "--seed",
            &line.seed.to_string(),
            "--max-tokens",
            "512",
            "--threads",
            "8",
            "--metrics",
            "--log",
            "--load-progress",
            "0",
            "--session-option",
            "fish_drama3.cpu_expert_layers=8",
            "--session-option",
            if reference.is_some() {
                "fish_drama3.context_length=2048"
            } else {
                "fish_drama3.context_length=1024"
            },
            "--session-option",
            "fish_drama3.kv_cache_type=f16",
            "--request-option",
            "top_k=4097",
            "--request-option",
            "top_p=0.9",
            "--request-option",
            "temperature=1.0",
            "--request-option",
            if reference.is_some() {
                "text_chunk_size=256"
            } else {
                "text_chunk_size=128"
            },
            "--out-format",
            "float32",
            "--out",
        ])
        .arg(&wav)
        .stdin(Stdio::null())
        .stderr(stdout.try_clone()?)
        .stdout(stdout)
        .spawn()?;
    let start = Instant::now();
    let mut low = None;
    loop {
        if let Some(status) = child.try_wait()? {
            ensure!(
                status.success(),
                "Drama-3 failed ({status}). Check Vulkan and memory."
            );
            break;
        }
        if memory() >= 2 << 30 {
            low = None
        } else {
            low.get_or_insert_with(Instant::now);
        }
        if cancel.load(Ordering::Relaxed)
            || start.elapsed() > Duration::from_secs(300)
            || low.is_some_and(|t| t.elapsed() > Duration::from_secs(3))
        {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("Speech stopped: canceled, low RAM or five-minute segment timeout.");
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    let bytes = fs::read(log)?;
    let reports = String::from_utf8_lossy(&bytes);
    let mut results = reports
        .lines()
        .filter_map(|s| s.strip_prefix("custom_schema_output="))
        .peekable();
    ensure!(
        results.peek().is_some()
            && results.all(|s| serde_json::from_str::<serde_json::Value>(s)
                .is_ok_and(|v| v["data"]["reached_limit"] == false)),
        "Incomplete speech or token limit. Split this sentence and retry."
    );
    process(&wav, script.speed, script.volume)
}
fn read_script(db: &Connection, id: i64) -> Result<Script> {
    Ok(serde_json::from_str(&db.query_row::<String, _, _>(
        "SELECT recipe FROM speech WHERE id=?",
        [id],
        |r| r.get(0),
    )?)?)
}
fn publish(db: &mut Connection, script: &Script, parts: &[Vec<u8>]) -> Result<i64> {
    ensure!(script.lines.len() == parts.len(), "Missing speech segment");
    let tx = db.transaction()?;
    tx.execute(
        "INSERT INTO speech(recipe) VALUES(?)",
        [serde_json::to_string(script)?],
    )?;
    let id = tx.last_insert_rowid();
    for (i, part) in parts.iter().enumerate() {
        tx.execute(
            "INSERT INTO speech_parts VALUES(?,?,?)",
            params![id, i, part],
        )?;
    }
    tx.commit()?;
    Ok(id)
}
fn part(db: &Connection, id: i64, i: usize) -> Result<Vec<u8>> {
    Ok(db.query_row(
        "SELECT pcm FROM speech_parts WHERE take_id=? AND seq=?",
        params![id, i],
        |r| r.get(0),
    )?)
}
#[derive(Deserialize)]
pub struct Retry {
    id: i64,
    index: usize,
}
#[tauri::command]
pub async fn narrate(
    app: tauri::AppHandle,
    script: Script,
    retry: Option<Retry>,
) -> Result<i64, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<i64> {
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Wait for the active model job."))?;
        state.cancel.store(false, Ordering::Relaxed);
        script.validate()?;
        let (model, runtime) = {
            let db = state.db()?;
            if let Some(r) = &retry {
                let old = read_script(&db, r.id)?;
                ensure!(
                    r.index < old.lines.len()
                        && old.lines.len() == script.lines.len()
                        && old.speed == script.speed
                        && old.volume == script.volume
                        && old.style == script.style
                        && old.voice == script.voice
                        && old
                            .lines
                            .iter()
                            .enumerate()
                            .all(|(i, l)| i == r.index || l == &script.lines[i]),
                    "Retake settings do not match."
                );
            }
            let path = |key| -> Result<PathBuf> {
                Ok(PathBuf::from(
                    get(&db, key)?.context("Connect Drama-3 and audio.cpp in Models.")?,
                ))
            };
            (path("drama")?, path("drama_runtime")?)
        };
        effects::ffmpeg()?;
        preflight()?;
        let dir = prepare(&model, &runtime)?;
        let reference = if let Some(id) = script.voice {
            let db = state.db()?;
            voices::reference(&db, id, dir.path())?
        } else {
            None
        };
        let mut clips = vec![];
        for (i, line) in script.lines.iter().enumerate() {
            ensure!(!state.cancel.load(Ordering::Relaxed), "Speech canceled");
            if let Some(r) = retry.as_ref().filter(|r| r.index != i) {
                let db = state.db()?;
                clips.push(part(&db, r.id, i)?);
            } else {
                app.emit("speech-progress", (i + 1, script.lines.len()))?;
                clips.push(
                    render_line(
                        &model,
                        dir.path(),
                        reference.as_deref(),
                        &script,
                        line,
                        &state.cancel,
                    )
                    .with_context(|| format!("Segment {}", i + 1))?,
                );
            }
        }
        ensure!(!state.cancel.load(Ordering::Relaxed), "Speech canceled");
        let mut db = state.db()?;
        publish(&mut db, &script, &clips)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
pub(super) fn wave(pcm: &[u8]) -> Vec<u8> {
    let mut wav=b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x44\xAC\0\0\x88\x58\x01\0\x02\0\x10\0data\0\0\0\0".to_vec();
    wav.extend_from_slice(pcm);
    set_size(&mut wav);
    wav
}
fn set_size(wav: &mut [u8]) {
    let size = wav.len() as u32;
    wav[4..8].copy_from_slice(&(size - 8).to_le_bytes());
    wav[40..44].copy_from_slice(&(size - 44).to_le_bytes());
}
pub(super) fn joined(db: &Connection, id: i64) -> Result<Vec<u8>> {
    let script = read_script(db, id)?;
    let mut wav = wave(&[]);
    for (i, line) in script.lines.iter().enumerate() {
        wav.extend(part(db, id, i)?);
        wav.resize(wav.len() + line.pause as usize * 44100 / 1000 * 2, 0);
    }
    set_size(&mut wav);
    Ok(wav)
}
#[tauri::command]
pub fn speech_history(state: State<Studio>) -> Result<Vec<Recording>, String> {
    state
        .db()
        .and_then(|db| {
            let mut stmt = db.prepare("SELECT id,recipe,created FROM speech ORDER BY id DESC")?;
            let mut rows = stmt.query([])?;
            let mut items = vec![];
            while let Some(r) = rows.next()? {
                items.push(Recording {
                    id: r.get(0)?,
                    recipe: serde_json::from_str(&r.get::<_, String>(1)?)?,
                    created: r.get(2)?,
                });
            }
            Ok(items)
        })
        .map_err(report)
}
#[tauri::command]
pub async fn speech_preview(
    state: State<'_, Studio>,
    id: i64,
) -> Result<tauri::ipc::Response, String> {
    state
        .db()
        .and_then(|db| joined(&db, id))
        .map(tauri::ipc::Response::new)
        .map_err(report)
}
#[tauri::command]
pub async fn speech_export(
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
                .add_filter("Speech", &[ext])
                .set_file_name(format!("Speech-{id}.{ext}"))
                .blocking_save_file()
        })? {
            let path = file.into_path()?;
            ensure!(
                path.extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case(ext)),
                "Select a .{ext} file"
            );
            let bytes = app.state::<Studio>().db().and_then(|db| joined(&db, id))?;
            effects::write_audio(&path, &bytes, mp3)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn example() -> Script {
        Script {
            voice: None,
            source: "नमस्ते। Hello.".into(),
            language: "Hinglish".into(),
            style: "neutral".into(),
            speed: 1.,
            volume: 0,
            dictionary: String::new(),
            normalize: true,
            lines: vec![
                Line {
                    text: "नमस्ते।".into(),
                    seed: 123,
                    pause: 500,
                },
                Line {
                    text: "Hello.".into(),
                    seed: 124,
                    pause: 0,
                },
            ],
        }
    }
    #[test]
    fn validates_limits() {
        let mut s = example();
        assert!(s.validate().is_ok());
        s.lines[0].pause = 5001;
        assert!(s.validate().is_err());
        s.lines.clear();
        assert!(s.validate().is_err());
    }
    #[test]
    #[ignore = "requires two existing non-cloned Drama WAVs and FFmpeg"]
    fn narration_round_trip() -> Result<()> {
        let fixtures = PathBuf::from(std::env::var("DRAMA_FIXTURES")?);
        let dir = tempfile::tempdir()?;
        let dbpath = dir.path().join("test.sqlite");
        let mut db = database(&dbpath, dir.path())?;
        let clips = vec![
            process(&fixtures.join("01_neutral.wav"), 1., 0)?,
            process(&fixtures.join("02_happy.wav"), 1.1, -3)?,
        ];
        let id = publish(&mut db, &example(), &clips)?;
        drop(db);
        let db = database(&dbpath, dir.path())?;
        let wav = joined(&db, id)?;
        assert_eq!(wav.len(), 44 + clips[0].len() + 44100 + clips[1].len());
        assert!(wav[44 + clips[0].len()..44 + clips[0].len() + 44100]
            .iter()
            .all(|n| *n == 0));
        assert!(wav.ends_with(&clips[1]));
        for ext in ["wav", "mp3"] {
            let path = dir.path().join(format!("speech.{ext}"));
            effects::write_audio(&path, &wav, ext == "mp3")?;
            ensure!(
                Command::new(effects::ffmpeg()?)
                    .args(["-v", "error", "-xerror", "-i"])
                    .arg(path)
                    .args(["-f", "null", "-"])
                    .status()?
                    .success(),
                "Invalid export"
            );
        }
        Ok(())
    }
    #[test]
    #[ignore = "requires the pinned local Drama-3 runtime and weights"]
    fn local_package() -> Result<()> {
        prepare(
            Path::new(&std::env::var("DRAMA_MODEL")?),
            Path::new(&std::env::var("DRAMA_RUNTIME")?),
        )?;
        Ok(())
    }
}
