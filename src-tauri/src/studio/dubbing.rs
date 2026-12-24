use super::*;
use anyhow::{bail, Context};
use serde::Deserialize;
use std::{collections::BTreeMap, process::Command, sync::atomic::Ordering};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS dubs(
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, source TEXT NOT NULL,
      fingerprint TEXT NOT NULL, document TEXT NOT NULL, original BLOB NOT NULL, bed BLOB,
      updated INTEGER NOT NULL DEFAULT(unixepoch()));",
    )?;
    Ok(())
}
#[derive(Serialize, Deserialize, Clone)]
struct Line {
    start: u64,
    end: u64,
    speaker: String,
    source: String,
    text: String,
    voice: Option<i64>,
    take: Option<i64>,
    attempt: u32,
}
#[derive(Serialize, Deserialize)]
pub struct Version {
    target: String,
    lines: Vec<Line>,
    background: String,
    level: i32,
}
#[derive(Serialize, Deserialize)]
struct Project {
    duration: u64,
    language: String,
    original: Vec<Line>,
    versions: Vec<Version>,
}
#[derive(Serialize)]
pub struct Entry {
    id: i64,
    name: String,
    document: Project,
    separated: bool,
}

fn fingerprint(path: &Path) -> Result<String> {
    let info = path
        .metadata()
        .context("Restore the original video at its import path.")?;
    Ok(format!(
        "{}:{}",
        info.len(),
        info.modified()?
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos()
    ))
}
fn frames(ms: u64) -> u64 {
    (ms * 441 + 5) / 10
}
fn video_input(cmd: &mut Command, path: &Path) -> Result<()> {
    ensure!(
        path.is_absolute() && path.is_file(),
        "Select a local video."
    );
    cmd.args([
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mp4,mov,matroska,webm,avi",
        "-i",
    ])
    .arg(path);
    Ok(())
}
fn extract(path: &Path, dir: &Path, cancel: &AtomicBool) -> Result<u64> {
    let mut probe = Command::new(effects::ffmpeg()?.with_file_name("ffprobe.exe"));
    probe.args([
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=duration,width,height:format=duration",
        "-of",
        "json",
    ]);
    video_input(&mut probe, path)?;
    let output = dir.join("video.json");
    changer::capture(
        &mut probe,
        cancel,
        30,
        "Install ffprobe alongside FFmpeg and check this video",
        fs::File::create(&output)?.into(),
    )?;
    let info: serde_json::Value = serde_json::from_slice(&fs::read(output)?)?;
    let stream = &info["streams"][0];
    ensure!(
        stream["width"].as_u64().is_some_and(|w| w > 0),
        "Source has no video track."
    );
    let seconds = stream["duration"]
        .as_str()
        .or_else(|| info["format"]["duration"].as_str())
        .context("Unknown video length.")?
        .parse::<f64>()?;
    ensure!(
        (0.1..=300.).contains(&seconds),
        "Use video between 0.1 seconds and five minutes."
    );
    let duration = (seconds * 1000.).round() as u64;
    let mut cmd = tools::ffmpeg()?;
    video_input(&mut cmd, path)?;
    cmd.args([
        "-map",
        "0:a:0",
        "-vn",
        "-map_metadata",
        "-1",
        "-af",
        &format!(
            "aresample=44100:first_pts=0,apad,atrim=end_sample={}",
            frames(duration)
        ),
        "-ac",
        "2",
        "-ar",
        "44100",
        "-c:a",
        "pcm_s16le",
        "-bitexact",
    ])
    .arg(dir.join("original.wav"));
    changer::run(
        &mut cmd,
        cancel,
        300,
        "Cannot extract the first audio track",
    )?;
    ensure!(
        dir.join("original.wav").metadata()?.len() == 44 + 4 * frames(duration),
        "Incomplete original audio."
    );
    Ok(duration)
}
fn load(db: &Connection, id: i64) -> Result<Entry> {
    let (name, json, separated): (String, String, bool) = db.query_row(
        "SELECT name,document,bed IS NOT NULL FROM dubs WHERE id=?",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    Ok(Entry {
        id,
        name,
        document: serde_json::from_str(&json)?,
        separated,
    })
}
fn source(db: &Connection, id: i64) -> Result<PathBuf> {
    let (path, stamp): (String, String) = db.query_row(
        "SELECT source,fingerprint FROM dubs WHERE id=?",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let path = PathBuf::from(path);
    ensure!(
        fingerprint(&path)? == stamp,
        "The source video changed. Reimport it as a new project."
    );
    Ok(path)
}
fn lock(state: &Studio) -> Result<std::sync::MutexGuard<'_, ()>> {
    let guard = state
        .transfer
        .try_lock()
        .map_err(|_| anyhow::anyhow!("Another model job is running."))?;
    state.cancel.store(false, Ordering::Relaxed);
    Ok(guard)
}
#[tauri::command]
pub async fn dub_import(
    app: tauri::AppHandle,
    path: PathBuf,
    language: String,
    speakers: bool,
) -> Result<Entry, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Entry> {
        let state = app.state::<Studio>();
        let _guard = lock(&state)?;
        let (root, runtime) = transcript::paths(&state)?;
        let diar = if speakers {
            Some(
                runtime
                    .as_deref()
                    .context("Set up Nemotron in Transcription.")?,
            )
        } else {
            None
        };
        let dir = tempfile::tempdir()?;
        app.emit("dub-progress", "Extracting source audio…")?;
        let stamp = fingerprint(&path)?;
        let duration = extract(&path, dir.path(), &state.cancel)?;
        let wav = dir.path().join("original.wav");
        let doc = transcript::recognize(&wav, &language, &root, diar, &state.cancel, |msg| {
            let _ = app.emit("dub-progress", msg);
        })?;
        let original = doc
            .cues
            .into_iter()
            .map(|c| Line {
                start: c.start,
                end: c.end.min(duration),
                speaker: if c.speaker.is_empty() {
                    "Speaker 1".into()
                } else {
                    c.speaker
                },
                source: c.text,
                text: String::new(),
                voice: None,
                take: None,
                attempt: 0,
            })
            .collect();
        let project = Project {
            duration,
            language: doc.language,
            original,
            versions: vec![],
        };
        ensure!(
            !state.cancel.load(Ordering::Relaxed) && fingerprint(&path)? == stamp,
            "Import canceled or source changed."
        );
        let db = state.db()?;
        db.execute(
            "INSERT INTO dubs(name,source,fingerprint,document,original) VALUES(?,?,?,?,?)",
            params![
                path.file_name()
                    .context("Missing video name")?
                    .to_string_lossy(),
                path.to_string_lossy(),
                stamp,
                serde_json::to_string(&project)?,
                fs::read(wav)?
            ],
        )?;
        load(&db, db.last_insert_rowid())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[tauri::command]
pub fn dub_list(state: State<Studio>) -> Result<Vec<(i64, String)>, String> {
    state
        .db()
        .and_then(|db| {
            let mut stmt = db.prepare("SELECT id,name FROM dubs ORDER BY updated DESC,id DESC")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .map_err(report)
}
#[tauri::command]
pub fn dub_open(state: State<Studio>, id: i64) -> Result<Entry, String> {
    state.db().and_then(|db| load(&db, id)).map_err(report)
}
#[tauri::command]
pub fn dub_delete(state: State<Studio>, id: i64) -> Result<(), String> {
    state
        .db()
        .and_then(|db| {
            db.execute("DELETE FROM dubs WHERE id=?", [id])?;
            Ok(())
        })
        .map_err(report)
}
fn validate(v: &Version, duration: u64) -> Result<()> {
    translation::language(&v.target)?;
    ensure!(
        matches!(v.background.as_str(), "off" | "separated" | "original")
            && (-60..=6).contains(&v.level),
        "Invalid background settings."
    );
    ensure!((1..=1000).contains(&v.lines.len()), "Use 1–1000 cues.");
    let mut last = 0;
    for (i, c) in v.lines.iter().enumerate() {
        ensure!(
            last <= c.start && c.start < c.end && c.end <= duration,
            "Cue {} overlaps or is out of range.",
            i + 1
        );
        ensure!(
            !c.speaker.trim().is_empty()
                && c.speaker.chars().count() <= 80
                && c.source.chars().count() <= 2000
                && c.text.chars().count() <= 2000,
            "Check speaker or text for cue {}.",
            i + 1
        );
        last = c.end;
    }
    Ok(())
}
#[tauri::command]
pub fn dub_save(state: State<Studio>, id: i64, versions: Vec<Version>) -> Result<(), String> {
    state
        .db()
        .and_then(|db| {
            let mut doc = load(&db, id)?.document;
            ensure!(versions.len() <= 11, "Too many versions.");
            for (i, v) in versions.iter().enumerate() {
                validate(v, doc.duration)?;
                ensure!(
                    !versions[..i].iter().any(|other| other.target == v.target),
                    "Duplicate language."
                );
            }
            doc.versions = versions;
            let json = serde_json::to_string(&doc)?;
            ensure!(json.len() <= 8_000_000, "Dubbing project exceeds 8 MB.");
            db.execute(
                "UPDATE dubs SET document=?,updated=unixepoch() WHERE id=?",
                params![json, id],
            )?;
            Ok(())
        })
        .map_err(report)
}
fn audio_file(db: &Connection, id: i64, bed: bool) -> Result<Vec<u8>> {
    let sql = if bed {
        "SELECT bed FROM dubs WHERE id=?"
    } else {
        "SELECT original FROM dubs WHERE id=?"
    };
    db.query_row(sql, [id], |r| r.get(0))
        .context("Separate background audio first.")
}
fn background(models: &tools::Models, dir: &Path, cancel: &AtomicBool) -> Result<Vec<u8>> {
    models.process(&dir.join("original.wav"), dir, true, cancel)?;
    let mut cmd = tools::ffmpeg()?;
    for name in ["bass", "drums", "other"] {
        cmd.arg("-i").arg(dir.join(format!("{name}.wav")));
    }
    cmd.args([
        "-filter_complex",
        "amix=inputs=3:normalize=0,alimiter=level=false:latency=true:limit=0.98",
        "-ar",
        "44100",
        "-ac",
        "2",
        "-c:a",
        "pcm_s16le",
        "-bitexact",
    ])
    .arg(dir.join("bed.wav"));
    changer::run(&mut cmd, cancel, 120, "Cannot combine background stems")?;
    Ok(fs::read(dir.join("bed.wav"))?)
}
#[tauri::command]
pub async fn dub_separate(app: tauri::AppHandle, id: i64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let state = app.state::<Studio>();
        let _guard = lock(&state)?;
        let models = tools::Models::load(&state, true, false)?;
        let dir = tempfile::tempdir()?;
        let original = state.db().and_then(|db| audio_file(&db, id, false))?;
        fs::write(dir.path().join("original.wav"), original)?;
        app.emit("dub-progress", "Separating vocals from the background…")?;
        let bed = background(&models, dir.path(), &state.cancel)?;
        state
            .db()?
            .execute("UPDATE dubs SET bed=? WHERE id=?", params![bed, id])?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}

fn fit(dir: &Path, wav: &[u8], count: u64, cancel: &AtomicBool) -> Result<Vec<u8>> {
    ensure!(
        count >= 2205 && wav.len() > 44,
        "Extend very short segments to at least 50 ms."
    );
    let ratio = (wav.len() - 44) as f64 / (count * 2) as f64;
    ensure!(
        (0.125..=8.).contains(&ratio),
        "Take length is too different. Adjust text or timing."
    );
    let input = dir.join("take.wav");
    let out = dir.join("aligned.pcm");
    fs::write(&input, wav)?;
    let mut cmd = tools::ffmpeg()?;
    tools::source(&mut cmd, &input)?;
    let filter=format!("rubberband=tempo={ratio},apad,atrim=end_sample={count},afade=t=in:ns=128,afade=t=out:ss={}:ns=128",count-128);
    cmd.args(["-af", &filter, "-ar", "44100", "-ac", "1", "-f", "s16le"])
        .arg(&out);
    changer::run(
        &mut cmd,
        cancel,
        120,
        "Duration matching needs FFmpeg with rubberband",
    )?;
    let pcm = fs::read(out)?;
    ensure!(
        pcm.len() == count as usize * 2 && pcm.iter().any(|v| *v != 0),
        "Duration matching returned silence or the wrong length."
    );
    Ok(pcm)
}
fn aligned(dir: &Path, line: &Line, db: &Connection, cancel: &AtomicBool) -> Result<Vec<u8>> {
    let take = line.take.context("Generate or link speech first.")?;
    let wav = speech::joined(db, take)?;
    fit(dir, &wav, frames(line.end) - frames(line.start), cancel)
}
fn voices(
    dir: &Path,
    v: &Version,
    duration: u64,
    db: &Connection,
    cancel: &AtomicBool,
    progress: impl Fn(String),
) -> Result<Vec<u8>> {
    let mut result = vec![0; frames(duration) as usize * 2];
    for (i, line) in v.lines.iter().enumerate() {
        ensure!(!cancel.load(Ordering::Relaxed), "Canceled");
        progress(format!("Matching cue {} / {}", i + 1, v.lines.len()));
        let pcm = aligned(dir, line, db, cancel).with_context(|| format!("Cue {}", i + 1))?;
        let start = frames(line.start) as usize * 2;
        result[start..start + pcm.len()].copy_from_slice(&pcm);
    }
    Ok(result)
}
fn mix(
    dir: &Path,
    pcm: &[u8],
    bed: Option<Vec<u8>>,
    level: i32,
    cancel: &AtomicBool,
) -> Result<PathBuf> {
    let out = dir.join("mix.wav");
    fs::write(dir.join("voice.wav"), speech::wave(pcm))?;
    let mut cmd = tools::ffmpeg()?;
    cmd.arg("-i").arg(dir.join("voice.wav"));
    if let Some(bytes) = bed {
        fs::write(dir.join("back.wav"), bytes)?;
        cmd.arg("-i").arg(dir.join("back.wav")).arg("-filter_complex")
            .arg(format!("[0:a]pan=stereo|c0=c0|c1=c0[v];[1:a]volume={level}dB[b];[v][b]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.98:level=false:latency=true"));
    } else {
        cmd.args(["-af", "pan=stereo|c0=c0|c1=c0"]);
    }
    cmd.args(["-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le", "-bitexact"])
        .arg(&out);
    changer::run(
        &mut cmd,
        cancel,
        180,
        "Cannot mix the dialogue and background",
    )?;
    Ok(out)
}
fn subtitles(v: &Version) -> Result<String> {
    let mut text = String::new();
    for (i, c) in v.lines.iter().enumerate() {
        ensure!(!c.text.trim().is_empty(), "Translate cue {} first.", i + 1);
        let line = c.text.split_whitespace().collect::<Vec<_>>().join(" ");
        text += &format!(
            "{}\n{} --> {}\n{}: {}\n\n",
            i + 1,
            transcript::timestamp(c.start, false),
            transcript::timestamp(c.end, false),
            c.speaker.split_whitespace().collect::<Vec<_>>().join(" "),
            line
        );
    }
    Ok(text)
}
fn mux(
    path: &Path,
    audio: &Path,
    out: &Path,
    srt: Option<&Path>,
    duration: u64,
    preview: bool,
    cancel: &AtomicBool,
) -> Result<()> {
    let mut cmd = tools::ffmpeg()?;
    video_input(&mut cmd, path)?;
    cmd.arg("-i").arg(audio);
    if let Some(file) = srt {
        cmd.arg("-i").arg(file);
    }
    cmd.args([
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-map_metadata",
        "-1",
        "-t",
        &(duration as f64 / 1000.).to_string(),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "veryfast",
    ]);
    if preview {
        cmd.args([
            "-vf",
            "scale=640:360:force_original_aspect_ratio=decrease:force_divisible_by=2,fps=24",
            "-b:v",
            "1100k",
            "-maxrate",
            "1500k",
            "-bufsize",
            "3M",
        ]);
    } else {
        cmd.args(["-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-crf", "18"]);
    }
    if srt.is_some() {
        cmd.args([
            "-map",
            "2:s:0",
            "-c:s",
            "mov_text",
            "-disposition:s:0",
            "default",
        ]);
    }
    cmd.args(["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])
        .arg(out);
    changer::run(
        &mut cmd,
        cancel,
        1200,
        "Video export requires FFmpeg with H.264 and AAC",
    )
}

struct Render<'a> {
    db: &'a Connection,
    dir: &'a Path,
    cancel: &'a AtomicBool,
    id: i64,
    doc: Project,
}
impl Render<'_> {
    fn write(
        &self,
        kind: &str,
        target: &str,
        index: Option<usize>,
        progress: impl Fn(String),
    ) -> Result<Vec<(String, PathBuf)>> {
        let Self {
            db,
            dir,
            cancel,
            id,
            doc,
        } = self;
        let single = |name: &str, file: PathBuf| Ok(vec![(name.to_string(), file)]);
        if matches!(kind, "original" | "background" | "reference") {
            let wav = dir.join("source.wav");
            fs::write(&wav, audio_file(db, *id, kind == "background")?)?;
            if kind != "reference" {
                return single(kind, wav);
            }
            let mp4 = dir.join("reference.mp4");
            mux(
                &source(db, *id)?,
                &wav,
                &mp4,
                None,
                doc.duration,
                true,
                cancel,
            )?;
            return single("reference", mp4);
        }
        let v = doc
            .versions
            .iter()
            .find(|v| v.target == target)
            .context("Choose a language version.")?;
        validate(v, doc.duration)?;
        let srt = dir.join("dialogue.srt");
        if kind == "subtitles" || kind == "video" {
            fs::write(&srt, subtitles(v)?)?;
            if kind == "subtitles" {
                return single("subtitles", srt);
            }
        }
        if kind == "cue" {
            let line = index
                .and_then(|n| v.lines.get(n))
                .context("Choose a cue.")?;
            let path = dir.join("cue.wav");
            fs::write(&path, speech::wave(&aligned(dir, line, db, cancel)?))?;
            return single("cue", path);
        }
        let pcm = voices(dir, v, doc.duration, db, cancel, &progress)?;
        if kind == "tracks" {
            let mut groups = BTreeMap::new();
            for c in &v.lines {
                groups
                    .entry(c.speaker.trim())
                    .or_insert_with(Vec::new)
                    .push(c);
            }
            ensure!(groups.len() <= 16, "Export up to 16 speakers at once.");
            let mut files = vec![];
            for (i, (name, lines)) in groups.into_iter().enumerate() {
                ensure!(!cancel.load(Ordering::Relaxed), "Canceled");
                let mut stem = vec![0; pcm.len()];
                for c in lines {
                    let span = frames(c.start) as usize * 2..frames(c.end) as usize * 2;
                    stem[span.clone()].copy_from_slice(&pcm[span]);
                }
                let out = dir.join(format!("speaker-{i}.wav"));
                fs::write(&out, speech::wave(&stem))?;
                let safe: String = name
                    .chars()
                    .filter(|c| c.is_alphanumeric() || *c == '-')
                    .take(32)
                    .collect();
                files.push((format!("voice-{}-{safe}", i + 1), out));
            }
            return Ok(files);
        }
        let bed = match v.background.as_str() {
            "original" => Some(audio_file(db, *id, false)?),
            "separated" => Some(audio_file(db, *id, true)?),
            _ => None,
        };
        progress("Mixing dialogue…".into());
        let audio = mix(dir, &pcm, bed, v.level, cancel)?;
        match kind {
            "mix" => single("mix", audio),
            "video" | "preview" => {
                let out = dir.join("dub.mp4");
                progress("Encoding video…".into());
                mux(
                    &source(db, *id)?,
                    &audio,
                    &out,
                    (kind == "video").then_some(srt.as_path()),
                    doc.duration,
                    kind == "preview",
                    cancel,
                )?;
                single("dubbed", out)
            }
            _ => bail!("Unknown dubbing export."),
        }
    }
}
fn render(
    app: &tauri::AppHandle,
    id: i64,
    target: &str,
    kind: &str,
    index: Option<usize>,
    dir: &Path,
) -> Result<Vec<(String, PathBuf)>> {
    let state = app.state::<Studio>();
    let _guard = lock(&state)?;
    let db = Connection::open_with_flags(
        state.data.join("studio.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let doc = load(&db, id)?.document;
    Render {
        db: &db,
        id,
        dir,
        cancel: &state.cancel,
        doc,
    }
    .write(kind, target, index, |s| {
        let _ = app.emit("dub-progress", s);
    })
}
#[tauri::command]
pub async fn dub_preview(
    app: tauri::AppHandle,
    id: i64,
    target: String,
    kind: String,
    index: Option<usize>,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<tauri::ipc::Response> {
        ensure!(
            matches!(
                kind.as_str(),
                "cue" | "preview" | "reference" | "background"
            ),
            "Invalid preview."
        );
        let dir = tempfile::tempdir()?;
        let files = render(&app, id, &target, &kind, index, dir.path())?;
        Ok(tauri::ipc::Response::new(fs::read(&files[0].1)?))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[tauri::command]
pub async fn dub_export(
    app: tauri::AppHandle,
    job: Option<i64>,
    id: i64,
    target: String,
    kind: String,
) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<PathBuf>> {
        ensure!(
            matches!(
                kind.as_str(),
                "video" | "mix" | "tracks" | "original" | "background" | "subtitles"
            ),
            "Invalid export."
        );
        translation::language(&target)?;
        let Some(folder) = agent::destination(&app, job, None, || {
            app.dialog()
                .file()
                .set_title("Choose dubbing output folder")
                .blocking_pick_folder()
        })?
        else {
            return Ok(vec![]);
        };
        let folder = folder.into_path()?;
        let dir = tempfile::tempdir()?;
        let files = render(&app, id, &target, &kind, None, dir.path())?;
        files
            .into_iter()
            .map(|(name, file)| {
                let ext = file
                    .extension()
                    .and_then(|e| e.to_str())
                    .context("Missing extension")?;
                tools::publish(&file, &folder, &format!("Dub-{id}-{target}-{name}"), ext)
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn line(start: u64, end: u64, speaker: &str) -> Line {
        Line {
            start,
            end,
            speaker: speaker.into(),
            source: "Source".into(),
            text: "आज बारिश हुई।".into(),
            voice: None,
            take: Some(1),
            attempt: 0,
        }
    }
    #[test]
    fn timing_and_subtitles() -> Result<()> {
        let mut v = Version {
            target: "hi".into(),
            lines: vec![line(7, 800, "One"), line(800, 1300, "Two")],
            background: "off".into(),
            level: 0,
        };
        validate(&v, 1300)?;
        assert!(subtitles(&v)?.contains("00:00:00,007 --> 00:00:00,800\nOne: आज बारिश हुई।"));
        v.lines[1].start = 799;
        assert!(validate(&v, 1300).is_err());
        Ok(())
    }
    #[test]
    #[ignore = "requires DRAMA_FIXTURES, FFmpeg and ffprobe"]
    fn video_and_stems() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let d = dir.path();
        let cancel = AtomicBool::new(false);
        let wav = PathBuf::from(std::env::var("DRAMA_FIXTURES")?).join("01_neutral.wav");
        let path = d.join("source.mp4");
        let mut cmd = tools::ffmpeg()?;
        cmd.args(["-f", "lavfi", "-i", "color=black:s=160x90:r=24:d=8", "-i"])
            .arg(&wav)
            .args(["-c:v", "libx264", "-c:a", "aac"])
            .arg(&path);
        changer::run(&mut cmd, &cancel, 30, "Video fixture failed")?;
        let duration = extract(&path, d, &cancel)?;
        assert_eq!(duration, 8000);
        let original = fs::read(d.join("original.wav"))?;
        let db = database(&d.join("test.sqlite"), d)?;
        let mut cmd = tools::ffmpeg()?;
        tools::source(&mut cmd, &wav)?;
        cmd.args(["-ac", "1", "-ar", "44100", "-f", "s16le"])
            .arg(d.join("input.pcm"));
        changer::run(&mut cmd, &cancel, 30, "Fixture decode failed")?;
        let recipe = r#"{"source":"Test","language":"English","style":"neutral","speed":1,"volume":0,"dictionary":"","normalize":true,"lines":[{"text":"Test","seed":123,"pause":0}]}"#;
        db.execute("INSERT INTO speech(recipe) VALUES(?)", [recipe])?;
        db.execute(
            "INSERT INTO speech_parts VALUES(1,0,?)",
            [fs::read(d.join("input.pcm"))?],
        )?;
        let doc = Project {
            duration,
            language: "en".into(),
            original: vec![],
            versions: vec![Version {
                target: "hi".into(),
                lines: vec![line(101, 3503, "A"), line(4200, 7900, "B")],
                level: -16,
                background: "original".into(),
            }],
        };
        db.execute(
            "INSERT INTO dubs(name,source,fingerprint,document,original) VALUES('Test',?,?,?,?)",
            params![
                path.to_string_lossy(),
                fingerprint(&path)?,
                serde_json::to_string(&doc)?,
                original
            ],
        )?;
        let render = Render {
            db: &db,
            dir: d,
            cancel: &cancel,
            id: 1,
            doc: load(&db, 1)?.document,
        };
        let tracks = render.write("tracks", "hi", None, |_| {})?;
        assert_eq!(tracks.len(), 2);
        for (i, (_, track)) in tracks.iter().enumerate() {
            let data = fs::read(track)?;
            let cue = &render.doc.versions[0].lines[i];
            let start = 44 + frames(cue.start) as usize * 2;
            let end = 44 + frames(cue.end) as usize * 2;
            assert_eq!(data.len(), 44 + frames(duration) as usize * 2);
            assert!(data[44..start].iter().chain(&data[end..]).all(|b| *b == 0));
            assert!(data[start..end].iter().any(|b| *b != 0));
        }
        let video = render.write("video", "hi", None, |_| {})?;
        let info = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_name,duration",
                "-of",
                "json",
            ])
            .arg(&video[0].1)
            .output()?;
        let json: serde_json::Value = serde_json::from_slice(&info.stdout)?;
        for (i, codec) in ["h264", "aac", "mov_text"].iter().enumerate() {
            assert_eq!(json["streams"][i]["codec_name"], *codec);
        }
        assert_eq!(json["streams"][0]["duration"], "8.000000");
        assert_eq!(json["streams"][1]["duration"], "8.000000");
        Ok(())
    }
}
