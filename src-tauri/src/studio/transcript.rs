use super::*;
use anyhow::{bail, Context};
use serde::Deserialize;
use std::{io::Write, process::Command, sync::atomic::Ordering};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;

const CLI: moss::Asset = (
    "whisper-bin-x64.zip",
    8194445,
    "49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a",
);
const ASR: moss::Asset = (
    "ggml-large-v3-turbo-q5_0.bin",
    574041195,
    "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
);
const DIAR: moss::Asset = (
    "nemotron-3-diarization-q8_0.gguf",
    106675136,
    "9a737455bd10123bcf1e036d9a0b07b6e8c42e7d0dd1a5ee4141dc386db46d0b",
);
const ALIGN: moss::Asset = (
    "qwen3-forced-aligner-0.6b-q8_0.gguf",
    1142622368,
    "d37d7be5f34ee71a495fe7f391267f1cab88e91b7b7b257df07061eecdea936e",
);
const PACKAGES:[(moss::Asset,&str);4]=[
    (CLI,"https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/"),
    (ASR,"https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/"),
    (DIAR,"https://huggingface.co/audio-cpp/Nemotron-3-Diarization-GGUF/resolve/647d39feaa0e91dca5ce355a95403837b76dff56/"),
    (ALIGN,"https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/11e3c47bb075d56ca5ecce2a71efd10a912188a9/Qwen3-ForcedAligner-0.6B-GGUF/"),
];

fn unpack(root: &Path, dir: &Path) -> Result<()> {
    let archive = dir.join(CLI.0);
    fs::copy(root.join(CLI.0), &archive)?;
    moss::verify(&archive, CLI)?;
    let mut zip = zip::ZipArchive::new(fs::File::open(archive)?)?;
    for i in 0..zip.len() {
        let mut item = zip.by_index(i)?;
        let Some(name) = item.name().strip_prefix("Release/") else {
            continue;
        };
        if name.contains(['/', '\\']) || !(name == "whisper-cli.exe" || name.ends_with(".dll")) {
            continue;
        }
        let mut dest = fs::File::create_new(dir.join(name))?;
        std::io::copy(&mut item, &mut dest)?;
    }
    ensure!(
        dir.join("whisper-cli.exe").is_file() && dir.join("whisper.dll").is_file(),
        "Incomplete Whisper.cpp runtime"
    );
    Ok(())
}
#[tauri::command]
pub async fn setup_asr(
    app: tauri::AppHandle,
    folder: Option<PathBuf>,
    runtime: Option<PathBuf>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Another model job is running."))?;
        state.paused.store(false, Ordering::Relaxed);
        if let Some(dir) = &runtime {
            speech::runtime_copy(dir)?;
        }
        let managed = folder.is_none();
        let root = folder.unwrap_or_else(|| state.data.join("transcription"));
        ensure!(root.is_absolute(), "Choose the local package directory.");
        if managed {
            fs::create_dir_all(&root)?;
        }
        for (asset, base) in PACKAGES.iter().take(if runtime.is_some() { 4 } else { 2 }) {
            app.emit("asr-progress", format!("Checking {}", asset.0))?;
            if managed {
                moss::download(&root, &[*asset], base, &state.paused, |f| {
                    let _ = app.emit("asr-progress", format!("{} · {:.0}%", asset.0, 100. * f));
                })?;
            } else {
                moss::verify(&root.join(asset.0), *asset)?;
            }
        }
        let tmp = tempfile::tempdir()?;
        unpack(&root, tmp.path())?;
        let mut db = state.db()?;
        let tx = db.transaction()?;
        put(&tx, "asr_root", &root.to_string_lossy())?;
        if let Some(dir) = runtime {
            put(&tx, "asr_runtime", &dir.to_string_lossy())?
        } else {
            tx.execute("DELETE FROM settings WHERE key='asr_runtime'", [])?;
        }
        tx.commit()?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[derive(Deserialize, Serialize, Clone)]
pub struct Word {
    start: u64,
    end: u64,
    text: String,
}
#[derive(Deserialize, Serialize)]
pub struct Cue {
    pub(super) start: u64,
    pub(super) end: u64,
    pub(super) speaker: String,
    pub(super) text: String,
    words: Vec<Word>,
    aligned: bool,
}
#[derive(Deserialize, Serialize)]
pub struct Document {
    path: PathBuf,
    pub(super) language: String,
    duration: u64,
    pub(super) cues: Vec<Cue>,
}
#[derive(Deserialize)]
struct Turn {
    start_sample: u64,
    end_sample: u64,
    speaker_id: String,
}
#[derive(Deserialize)]
struct Segment {
    offsets: Offsets,
    text: String,
}
#[derive(Deserialize)]
struct Offsets {
    from: u64,
    to: u64,
}
#[derive(Deserialize)]
struct Info {
    language: String,
}
#[derive(Deserialize)]
struct Whisper {
    result: Info,
    transcription: Vec<Segment>,
}
fn captions(result: Whisper, turns: &[Turn], duration: u64, path: PathBuf) -> Result<Document> {
    let mut cues: Vec<Cue> = vec![];
    let mut last = 0;
    for seg in result.transcription {
        let text = seg.text.trim();
        if text.is_empty() {
            continue;
        }
        let start = seg.offsets.from.max(last).min(duration);
        let end = seg.offsets.to.max(start + 1).min(duration);
        if end <= start {
            continue;
        }
        last = end;
        // Match each word to the most overlapping turn; break ties by proximity.
        let middle = (start + end) * 8;
        let speaker = turns
            .iter()
            .max_by_key(|t| {
                let overlap = t
                    .end_sample
                    .min(end * 16)
                    .saturating_sub(t.start_sample.max(start * 16));
                (
                    overlap,
                    std::cmp::Reverse(middle.abs_diff((t.start_sample + t.end_sample) / 2)),
                )
            })
            .map(|t| {
                t.speaker_id
                    .strip_prefix("speaker_")
                    .and_then(|s| s.parse::<u32>().ok())
                    .map(|n| format!("Speaker {}", n + 1))
                    .unwrap_or_else(|| t.speaker_id.clone())
            })
            .unwrap_or_default();
        let word = Word {
            start,
            end,
            text: text.into(),
        };
        if let Some(c) = cues.last_mut().filter(|c| {
            c.speaker == speaker
                && start - c.end < 750
                && end - c.start <= 6000
                && c.text.chars().count() + text.chars().count() < 75
                && !c.text.ends_with(['.', '!', '?', '।', '。', '！', '？'])
        }) {
            if seg.text.starts_with(char::is_whitespace) {
                c.text.push(' ');
            }
            c.text.push_str(text);
            c.end = end;
            c.words.push(word);
        } else {
            cues.push(Cue {
                start,
                end,
                speaker,
                text: text.into(),
                words: vec![word],
                aligned: false,
            });
        }
    }
    ensure!(
        !cues.is_empty(),
        "No speech was detected. Check the source or choose a language."
    );
    Ok(Document {
        path,
        language: result.result.language,
        duration,
        cues,
    })
}
fn extract(path: &Path, wav: &Path, start: u64, length: u64, cancel: &AtomicBool) -> Result<u64> {
    let mut cmd = tools::ffmpeg()?;
    cmd.args(["-ss", &(start as f64 / 1000.).to_string()]);
    tools::source(&mut cmd, path)?;
    cmd.args([
        "-t",
        &(length as f64 / 1000.).to_string(),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        "-bitexact",
    ])
    .arg(wav);
    changer::run(
        &mut cmd,
        cancel,
        300,
        "Could not extract the first audio track",
    )?;
    let duration = wav.metadata()?.len().saturating_sub(44) / 32;
    ensure!(
        (50..=3600000).contains(&duration),
        "Use a recording from 50 ms to one hour."
    );
    Ok(duration)
}
pub(super) fn paths(state: &Studio) -> Result<(PathBuf, Option<PathBuf>)> {
    let db = state.db()?;
    Ok((
        get(&db, "asr_root")?
            .context("Set up Whisper.cpp first.")?
            .into(),
        get(&db, "asr_runtime")?.map(PathBuf::from),
    ))
}
pub(super) fn recognize(
    path: &Path,
    language: &str,
    root: &Path,
    diar: Option<&Path>,
    cancel: &AtomicBool,
    progress: impl Fn(&str),
) -> Result<Document> {
    ensure!(
        (2..=3).contains(&language.len()) && language.bytes().all(|c| c.is_ascii_lowercase())
            || language == "auto",
        "Invalid language code."
    );
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    let wav = dir.join("audio.wav");
    progress("Preparing 16 kHz audio…");
    let duration = extract(path, &wav, 0, 3601000, cancel)?;
    unpack(root, dir)?;
    moss::verify(&root.join(ASR.0), ASR)?;
    progress("Transcribing with Whisper.cpp…");
    let mut cmd = Command::new(dir.join("whisper-cli.exe"));
    cmd.current_dir(dir)
        .env_remove("GGML_BACKEND_PATH")
        .arg("-m")
        .arg(root.join(ASR.0))
        .args([
            "-t",
            "8",
            "-l",
            language,
            "-oj",
            "-ml",
            "1",
            "-sow",
            "-of",
            "result",
            "-f",
            "audio.wav",
            "-np",
        ]);
    changer::run(
        &mut cmd,
        cancel,
        7200,
        "Whisper.cpp failed. Check the language and runtime",
    )?;
    let bytes = fs::read(dir.join("result.json"))?;
    let result: Whisper = serde_json::from_str(&String::from_utf8_lossy(&bytes))?;
    let turns: Vec<Turn> = if let Some(runtime) = diar {
        progress("Detecting speaker turns…");
        moss::verify(&root.join(DIAR.0), DIAR)?;
        let isolated = speech::runtime_copy(runtime)?;
        let mut cmd = Command::new(isolated.path().join("audiocpp_cli.exe"));
        cmd.current_dir(isolated.path())
            .args(["--task", "diar", "--family", "nemotron_3_diar", "--model"])
            .arg(root.join(DIAR.0))
            .args(["--backend", "vulkan", "--audio"])
            .arg(&wav)
            .arg("--turns-out")
            .arg(dir.join("turns.json"));
        changer::run(
            &mut cmd,
            cancel,
            1800,
            "Diarization failed. Try a shorter clip or disable speaker detection",
        )?;
        serde_json::from_slice(&fs::read(dir.join("turns.json"))?)?
    } else {
        vec![]
    };
    captions(result, &turns, duration, path.to_owned())
}
#[tauri::command]
pub async fn transcribe(
    app: tauri::AppHandle,
    path: PathBuf,
    language: String,
    speakers: bool,
) -> Result<i64, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<i64> {
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Another model job is running."))?;
        state.cancel.store(false, Ordering::Relaxed);
        let (root, runtime) = paths(&state)?;
        let diar = if speakers {
            Some(
                runtime
                    .as_deref()
                    .context("Install speaker detection in Transcription.")?,
            )
        } else {
            None
        };
        let doc = recognize(&path, &language, &root, diar, &state.cancel, |s| {
            let _ = app.emit("asr-progress", s);
        })?;
        ensure!(!state.cancel.load(Ordering::Relaxed), "Canceled");
        let db = state.db()?;
        db.execute(
            "INSERT INTO transcripts(name,document) VALUES(?,?)",
            params![
                path.file_name()
                    .context("Missing filename")?
                    .to_string_lossy(),
                serde_json::to_string(&doc)?
            ],
        )?;
        Ok(db.last_insert_rowid())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}

#[derive(Deserialize)]
struct Aligned {
    word: String,
    start_sample: u64,
    end_sample: u64,
}
fn align(
    root: &Path,
    runtime: &Path,
    path: &Path,
    language: &str,
    cue: &Cue,
    cancel: &AtomicBool,
) -> Result<Vec<Word>> {
    ensure!(
        matches!(
            language,
            "zh" | "en" | "yue" | "fr" | "de" | "it" | "ja" | "ko" | "pt" | "ru" | "es"
        ),
        "Forced alignment is unavailable for this language."
    );
    ensure!(
        cue.start < cue.end
            && cue.end <= 3600000
            && cue.end - cue.start <= 30000
            && !cue.text.trim().is_empty()
            && cue.text.chars().count() <= 500,
        "Align one nonempty cue of up to 30 seconds and 500 characters."
    );
    let dir = speech::runtime_copy(runtime)?;
    let wav = dir.path().join("cue.wav");
    extract(path, &wav, cue.start, cue.end - cue.start, cancel)?;
    moss::verify(&root.join(ALIGN.0), ALIGN)?;
    let mut cmd = Command::new(dir.path().join("audiocpp_cli.exe"));
    cmd.current_dir(dir.path())
        .args([
            "--task",
            "align",
            "--family",
            "qwen3_forced_aligner",
            "--model",
        ])
        .arg(root.join(ALIGN.0))
        .args([
            "--backend",
            "vulkan",
            "--audio",
            "cue.wav",
            "--text",
            &cue.text,
            "--language",
            language,
            "--words-out",
            "words.json",
        ]);
    changer::run(
        &mut cmd,
        cancel,
        240,
        "Forced alignment failed. Check the cue text and source audio",
    )?;
    let items: Vec<Aligned> = serde_json::from_slice(&fs::read(dir.path().join("words.json"))?)?;
    ensure!(!items.is_empty(), "No words aligned.");
    items
        .into_iter()
        .map(|item| {
            let start = cue.start + item.start_sample / 16;
            let end = (cue.start + item.end_sample / 16).min(cue.end);
            ensure!(
                start < end,
                "The words do not fit this cue. Adjust its boundaries."
            );
            Ok(Word {
                start,
                end,
                text: item.word,
            })
        })
        .collect()
}
#[tauri::command]
pub async fn align_cue(app: tauri::AppHandle, id: i64, cue: Cue) -> Result<Vec<Word>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<Word>> {
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Model busy."))?;
        state.cancel.store(false, Ordering::Relaxed);
        let (root, runtime) = paths(&state)?;
        let doc = state.db().and_then(|db| load(&db, id))?;
        align(
            &root,
            &runtime.context("Install the aligner first.")?,
            &doc.path,
            &doc.language,
            &cue,
            &state.cancel,
        )
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
fn load(db: &Connection, id: i64) -> Result<Document> {
    let json: String = db.query_row("SELECT document FROM transcripts WHERE id=?", [id], |r| {
        r.get(0)
    })?;
    Ok(serde_json::from_str(&json)?)
}
#[derive(Serialize)]
pub struct Entry {
    id: i64,
    name: String,
    updated: i64,
}
#[tauri::command]
pub fn transcript_list(state: State<Studio>) -> Result<Vec<Entry>, String> {
    state
        .db()
        .and_then(|db| {
            let mut stmt = db
                .prepare("SELECT id,name,updated FROM transcripts ORDER BY updated DESC,id DESC")?;
            let rows = stmt.query_map([], |r| {
                Ok(Entry {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    updated: r.get(2)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .map_err(report)
}
#[tauri::command]
pub fn transcript_open(state: State<Studio>, id: i64) -> Result<Document, String> {
    state.db().and_then(|db| load(&db, id)).map_err(report)
}
#[tauri::command]
pub fn transcript_delete(state: State<Studio>, id: i64) -> Result<(), String> {
    state
        .db()
        .and_then(|db| {
            db.execute("DELETE FROM transcripts WHERE id=?", [id])?;
            Ok(())
        })
        .map_err(report)
}
fn validate(doc: &Document) -> Result<()> {
    ensure!(!doc.cues.is_empty(), "Add at least one subtitle.");
    let mut prev = 0;
    for (i, c) in doc.cues.iter().enumerate() {
        ensure!(
            c.start >= prev && c.end > c.start && c.end <= doc.duration,
            "Cue {} overlaps or is out of range.",
            i + 1
        );
        ensure!(
            !c.text.trim().is_empty()
                && c.text.chars().count() <= 2000
                && c.speaker.chars().count() <= 80,
            "Check text and speaker for cue {}.",
            i + 1
        );
        ensure!(
            c.words
                .iter()
                .all(|w| w.start >= c.start && w.end <= c.end && w.end > w.start),
            "Word timing outside cue {}.",
            i + 1
        );
        prev = c.end;
    }
    Ok(())
}
#[tauri::command]
pub fn transcript_save(state: State<Studio>, id: i64, cues: Vec<Cue>) -> Result<(), String> {
    state
        .db()
        .and_then(|db| {
            let mut doc = load(&db, id)?;
            doc.cues = cues;
            validate(&doc)?;
            db.execute(
                "UPDATE transcripts SET document=?,updated=unixepoch() WHERE id=?",
                params![serde_json::to_string(&doc)?, id],
            )?;
            Ok(())
        })
        .map_err(report)
}
pub(super) fn timestamp(ms: u64, vtt: bool) -> String {
    format!(
        "{:02}:{:02}:{:02}{}{:03}",
        ms / 3600000,
        ms / 60000 % 60,
        ms / 1000 % 60,
        if vtt { '.' } else { ',' },
        ms % 1000
    )
}
fn export(doc: &Document, ext: &str) -> Result<String> {
    validate(doc)?;
    if ext == "json" {
        return Ok(serde_json::to_string_pretty(doc)?);
    }
    let vtt = ext == "vtt";
    let mut out = if vtt {
        String::from("WEBVTT\n\n")
    } else {
        String::new()
    };
    for (i, c) in doc.cues.iter().enumerate() {
        let mut text = if c.speaker.trim().is_empty() {
            c.text.clone()
        } else {
            format!("{}: {}", c.speaker.trim(), c.text)
        };
        if ext == "txt" {
            out.push_str(&format!("{}\n", text.trim()));
            continue;
        }
        if ext == "srt" {
            out.push_str(&format!("{}\n", i + 1));
        } else if !vtt {
            bail!("Unknown subtitle format");
        }
        text = text
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if vtt {
            text = text
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;");
        }
        out.push_str(&format!(
            "{} --> {}\n{}\n\n",
            timestamp(c.start, vtt),
            timestamp(c.end, vtt),
            text
        ));
    }
    Ok(out)
}
#[tauri::command]
pub async fn transcript_export(
    app: tauri::AppHandle,
    job: Option<i64>,
    id: i64,
    ext: String,
) -> Result<Option<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<PathBuf>> {
        ensure!(
            matches!(ext.as_str(), "json" | "txt" | "vtt" | "srt"),
            "Invalid format"
        );
        let doc = app.state::<Studio>().db().and_then(|db| load(&db, id))?;
        let text = export(&doc, &ext)?;
        let Some(file) = agent::destination(&app, job, Some(&ext), || {
            app.dialog()
                .file()
                .add_filter("Transcript", &[&ext])
                .set_file_name(format!("Transcript-{id}.{ext}"))
                .blocking_save_file()
        })?
        else {
            return Ok(None);
        };
        let dest = file.into_path()?;
        ensure!(
            dest.extension()
                .is_some_and(|e| e.eq_ignore_ascii_case(&ext)),
            "Choose a .{ext} filename."
        );
        let mut temp =
            tempfile::NamedTempFile::new_in(dest.parent().context("Invalid destination")?)?;
        temp.write_all(text.as_bytes())?;
        temp.persist(&dest)?;
        Ok(Some(dest))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn turns_and_subtitles() -> Result<()> {
        let result: Whisper = serde_json::from_str(
            r#"{"result":{"language":"hi"},"transcription":[{"text":" आज","offsets":{"from":0,"to":150}},{"text":" ही","offsets":{"from":150,"to":500}},{"text":" Yes","offsets":{"from":500,"to":990}}]}"#,
        )?;
        let turns: Vec<Turn> = serde_json::from_str(
            r#"[{"start_sample":0,"end_sample":8000,"speaker_id":"speaker_0"},{"start_sample":8000,"end_sample":16000,"speaker_id":"speaker_1"}]"#,
        )?;
        let mut d = captions(result, &turns, 1000, "a.wav".into())?;
        assert_eq!(d.cues.len(), 2);
        assert_eq!(export(&d, "txt")?, "Speaker 1: आज ही\nSpeaker 2: Yes\n");
        assert!(export(&d, "srt")?.contains("2\n00:00:00,500 --> 00:00:00,990"));
        assert!(export(&d, "vtt")?.starts_with("WEBVTT\n\n00:00:00.000 --> 00:00:00.500"));
        assert_eq!(
            serde_json::from_str::<Document>(&export(&d, "json")?)?.cues[0]
                .words
                .len(),
            2
        );
        d.cues[1].start = 400;
        assert!(validate(&d).is_err());
        Ok(())
    }
    #[test]
    #[ignore = "requires ASR_ROOT, DRAMA_RUNTIME and DRAMA_FIXTURES"]
    fn offline_pipeline() -> Result<()> {
        let root = PathBuf::from(std::env::var("ASR_ROOT")?);
        let runtime = PathBuf::from(std::env::var("DRAMA_RUNTIME")?);
        let wav = PathBuf::from(std::env::var("DRAMA_FIXTURES")?).join("01_neutral.wav");
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("video.mp4");
        let cancel = AtomicBool::new(false);
        let mut cmd = tools::ffmpeg()?;
        cmd.args(["-f", "lavfi", "-i", "color=black:s=64x64:r=4", "-i"])
            .arg(wav)
            .args(["-shortest", "-c:v", "mpeg4", "-c:a", "aac"])
            .arg(&path);
        changer::run(&mut cmd, &cancel, 30, "Video fixture failed")?;
        let d = recognize(&path, "auto", &root, Some(&runtime), &cancel, |_| {})?;
        assert_eq!(d.language, "en");
        assert!(export(&d, "txt")?.contains("garden"));
        assert!(d.cues.iter().any(|c| c.speaker == "Speaker 1"));
        let c = d.cues.iter().find(|c| c.text.contains("garden")).unwrap();
        let timed = align(&root, &runtime, &path, "en", c, &cancel)?;
        assert!(timed.iter().any(|w| w.text == "garden"));
        Ok(())
    }
}
