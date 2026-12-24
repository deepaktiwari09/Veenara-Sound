use super::*;
use anyhow::Context;
use serde::Deserialize;
use std::sync::atomic::Ordering;
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub fn screenplays(state: State<Studio>) -> Result<Vec<(String, String)>, String> {
    state
        .db()
        .and_then(|db| {
            let mut stmt =
                db.prepare("SELECT id,title FROM screenplays ORDER BY updated DESC,rowid DESC")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
        .map_err(report)
}
#[tauri::command]
pub fn open_screenplay(state: State<Studio>, id: String) -> Result<serde_json::Value, String> {
    state
        .db()
        .and_then(|db| {
            let text: String =
                db.query_row("SELECT document FROM screenplays WHERE id=?", [id], |r| {
                    r.get(0)
                })?;
            Ok(serde_json::from_str(&text)?)
        })
        .map_err(report)
}
#[tauri::command]
pub fn save_screenplay(state: State<Studio>, document: serde_json::Value) -> Result<(), String> {
    state.db().and_then(|db|{
        let id=document["id"].as_str().context("Missing screenplay ID")?;
        let title=document["title"].as_str().context("Missing title")?;
        let text=serde_json::to_string(&document)?;
        ensure!(id.len()==36&&!title.trim().is_empty()&&title.len()<=500&&text.len()<=4_000_000,"Check the title and screenplay size (4 MB maximum).");
        db.execute("INSERT INTO screenplays(id,title,document) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,document=excluded.document,updated=unixepoch()",params![id,title,text])?;
        Ok(())
    }).map_err(report)
}
#[tauri::command]
pub fn delete_screenplay(state: State<Studio>, id: String) -> Result<(), String> {
    state
        .db()
        .and_then(|db| {
            db.execute("DELETE FROM screenplays WHERE id=?", [id])?;
            Ok(())
        })
        .map_err(report)
}

#[derive(Deserialize)]
pub struct Clip {
    take: i64,
    sfx: bool,
    gap: i32,
    gain: i32,
    overlay: bool,
}
const RATE: usize = 44100;
const MAX: usize = RATE * 600;
fn samples(ms: i32) -> usize {
    (ms.unsigned_abs() as usize * RATE + 500) / 1000
}

// Speech takes are already mono 44.1 kHz. Convert MOSS's 48 kHz PCM before placing it.
fn audio(db: &Connection, c: &Clip, dir: &Path, cancel: &AtomicBool) -> Result<Vec<u8>> {
    if !c.sfx {
        let length: i64 = db.query_row(
            "SELECT coalesce(sum(length(pcm)),0) FROM speech_parts WHERE take_id=?",
            [c.take],
            |r| r.get(0),
        )?;
        ensure!(
            (1..=(MAX * 2) as i64).contains(&length),
            "Missing or oversized speech take."
        );
        return Ok(speech::joined(db, c.take)?.split_off(44));
    }
    let wav: Vec<u8> = db.query_row("SELECT audio FROM effects WHERE id=?", [c.take], |r| {
        r.get(0)
    })?;
    let input = dir.join("effect.wav");
    let output = dir.join("effect.pcm");
    fs::write(&input, wav)?;
    let mut cmd = tools::ffmpeg()?;
    tools::source(&mut cmd, &input)?;
    cmd.args(["-ar", "44100", "-ac", "1", "-f", "s16le"])
        .arg(&output);
    changer::run(&mut cmd, cancel, 45, "Cannot resample sound cue")?;
    Ok(fs::read(output)?)
}
fn mix(
    clips: &[Clip],
    cancel: &AtomicBool,
    mut read: impl FnMut(&Clip) -> Result<Vec<u8>>,
) -> Result<Vec<u8>> {
    ensure!(
        (1..=128).contains(&clips.len()),
        "Choose 1–128 clips per scene."
    );
    let mut buffer = Vec::<f32>::new();
    let mut cursor = 0usize;
    for (index, c) in clips.iter().enumerate() {
        ensure!(!cancel.load(Ordering::Relaxed), "Scene canceled.");
        ensure!(
            (-30000..=30000).contains(&c.gap) && (-60..=12).contains(&c.gain),
            "Invalid timing or gain."
        );
        let start = if c.gap < 0 {
            cursor
                .checked_sub(samples(c.gap))
                .context("Overlap starts before the scene. Reduce the negative gap.")?
        } else {
            cursor + samples(c.gap)
        };
        let pcm = read(c).with_context(|| format!("Clip {} · take #{}", index + 1, c.take))?;
        let end = start + pcm.len() / 2;
        ensure!(
            end > start && end <= MAX,
            "Scene is empty or longer than ten minutes."
        );
        buffer.resize(buffer.len().max(end), 0.);
        let gain = 10f32.powf(c.gain as f32 / 20.);
        for (sample, bytes) in buffer[start..end].iter_mut().zip(pcm.chunks_exact(2)) {
            *sample += i16::from_le_bytes([bytes[0], bytes[1]]) as f32 * gain;
        }
        if !c.overlay {
            cursor = end;
        }
    }
    // Attenuate the whole scene only if overlaps would clip.
    let peak = buffer.iter().fold(32767f32, |p, x| p.max(x.abs()));
    let scale = 32767. / peak;
    let pcm: Vec<u8> = buffer
        .into_iter()
        .flat_map(|s| ((s * scale).round() as i16).to_le_bytes())
        .collect();
    Ok(speech::wave(&pcm))
}
fn render(state: &Studio, clips: &[Clip]) -> Result<Vec<u8>> {
    let _guard = state
        .transfer
        .try_lock()
        .map_err(|_| anyhow::anyhow!("Another job is running."))?;
    state.cancel.store(false, Ordering::Relaxed);
    let dir = tempfile::tempdir()?;
    let db = Connection::open_with_flags(
        state.data.join("studio.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    mix(clips, &state.cancel, |c| {
        audio(&db, c, dir.path(), &state.cancel)
    })
}
#[tauri::command]
pub async fn scene_preview(
    app: tauri::AppHandle,
    clips: Vec<Clip>,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        render(&app.state::<Studio>(), &clips).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[tauri::command]
pub async fn dialogue_export(
    app: tauri::AppHandle,
    job: Option<i64>,
    clips: Vec<Clip>,
    script: Option<String>,
    mp3: bool,
    scene: usize,
) -> Result<Option<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<PathBuf>> {
        let (name, ext) = if script.is_some() {
            ("Screenplay".to_string(), "txt")
        } else {
            (format!("Scene-{scene:02}"), if mp3 { "mp3" } else { "wav" })
        };
        let Some(dest) = agent::destination(&app, job, Some(ext), || {
            app.dialog()
                .file()
                .add_filter("Dialogue Studio", &[ext])
                .set_file_name(format!("{name}.{ext}"))
                .blocking_save_file()
        })?
        else {
            return Ok(None);
        };
        let path = dest.into_path()?;
        ensure!(
            path.extension()
                .is_some_and(|e| e.eq_ignore_ascii_case(ext)),
            "Choose a .{ext} filename."
        );
        if let Some(text) = script {
            ensure!(text.len() <= 4_000_000, "Script too large.");
            effects::write_audio(&path, text.as_bytes(), false)?;
        } else {
            let wav = render(&app.state::<Studio>(), &clips)?;
            effects::write_audio(&path, &wav, mp3)?;
        }
        Ok(Some(path))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn clip(take: i64, gap: i32, overlay: bool) -> Clip {
        Clip {
            take,
            gap,
            overlay,
            gain: 0,
            sfx: overlay,
        }
    }
    #[test]
    #[ignore = "Requires DRAMA_FIXTURES, MOSS_WAV and FFmpeg"]
    fn mixed_library_export() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = database(&dir.path().join("studio.sqlite"), dir.path())?;
        let cancel = AtomicBool::new(false);
        let mut cmd = tools::ffmpeg()?;
        tools::source(
            &mut cmd,
            &PathBuf::from(std::env::var("DRAMA_FIXTURES")?).join("01_neutral.wav"),
        )?;
        let out = dir.path().join("voice.pcm");
        cmd.args(["-ac", "1", "-ar", "44100", "-f", "s16le"])
            .arg(&out);
        changer::run(&mut cmd, &cancel, 30, "Fixture decode failed")?;
        let voice = fs::read(out)?;
        let recipe = r#"{"source":"Hello","language":"English","style":"neutral","speed":1,"volume":0,"dictionary":"","normalize":true,"lines":[{"text":"Hello","seed":123,"pause":0}]}"#;
        db.execute("INSERT INTO speech(recipe) VALUES(?)", [recipe])?;
        db.execute("INSERT INTO speech_parts VALUES(1,0,?)", [&voice])?;
        db.execute(
            "INSERT INTO effects(settings,tags,audio) VALUES('{}','',?)",
            [fs::read(std::env::var("MOSS_WAV")?)?],
        )?;
        let mut fx = clip(1, 250, true);
        fx.overlay = false;
        let wav = mix(&[clip(1, 0, false), fx], &cancel, |c| {
            audio(&db, c, dir.path(), &cancel)
        })?;
        assert_eq!(&wav[44..44 + voice.len()], voice);
        assert_eq!(wav.len(), 44 + voice.len() + samples(3250) * 2);
        assert!(wav[44 + voice.len() + samples(250) * 2..]
            .iter()
            .any(|&b| b != 0));
        for ext in ["wav", "mp3"] {
            let file = dir.path().join(format!("scene.{ext}"));
            effects::write_audio(&file, &wav, ext == "mp3")?;
            let mut cmd = tools::ffmpeg()?;
            tools::source(&mut cmd, &file)?;
            cmd.args(["-f", "null", "-"]);
            changer::run(&mut cmd, &cancel, 30, "Invalid scene export")?;
        }
        Ok(())
    }
    #[test]
    fn scene_timing_and_retake() -> Result<()> {
        let cancel = AtomicBool::new(false);
        let mut clips = [clip(1, 0, false), clip(2, 100, true), clip(3, 200, false)];
        let render = |items: &[Clip]| {
            mix(items, &cancel, |c| {
                Ok((c.take as i16).to_le_bytes().repeat(RATE))
            })
        };
        let first = render(&clips)?;
        assert_eq!(first.len(), 44 + samples(2200) * 2);
        let at = |ms| {
            let i = 44 + samples(ms) * 2;
            i16::from_le_bytes([first[i], first[i + 1]])
        };
        assert_eq!(
            (at(500), at(1050), at(1150), at(1300), at(2150)),
            (1, 0, 2, 5, 3)
        );
        clips[2].take = 4;
        let second = render(&clips)?;
        let start = 44 + samples(1200) * 2;
        assert_eq!(first[..start], second[..start]);
        assert_ne!(first[start..], second[start..]);
        clips[2].gap = -500;
        assert_eq!(render(&clips)?.len(), 44 + samples(2100) * 2);
        clips[0].gap = -10;
        assert!(render(&clips).is_err());
        cancel.store(true, Ordering::Relaxed);
        assert!(render(&clips[1..]).is_err());
        Ok(())
    }
}
