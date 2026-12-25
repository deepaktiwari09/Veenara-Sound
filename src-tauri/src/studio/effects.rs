use super::*;
use anyhow::Context;
use serde::Deserialize;
use std::{io::Write, os::windows::process::CommandExt, sync::atomic::Ordering};
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize, Deserialize)]
pub struct Settings {
    prompt: String,
    negative_prompt: String,
    seconds: u32,
    steps: u32,
    cfg_scale: f32,
    seed: u32,
    category: String,
}
impl Settings {
    fn validate(&self) -> Result<()> {
        ensure!(
            !self.prompt.trim().is_empty()
                && self.prompt.chars().count() <= 1000
                && self.negative_prompt.chars().count() <= 500,
            "Check prompt lengths."
        );
        ensure!(
            (1..=30).contains(&self.seconds)
                && (1..=150).contains(&self.steps)
                && (1.0..=12.0).contains(&self.cfg_scale),
            "Invalid MOSS generation settings."
        );
        ensure!(self.category.len() <= 80, "Category too long");
        Ok(())
    }
}
#[derive(Serialize)]
pub struct Take {
    id: i64,
    settings: Settings,
    tags: String,
    favorite: bool,
    created: i64,
}

fn history(db: &Connection) -> Result<Vec<Take>> {
    let mut stmt =
        db.prepare("SELECT id, settings, tags, favorite, created FROM effects ORDER BY id DESC")?;
    let mut rows = stmt.query([])?;
    let mut takes = vec![];
    while let Some(row) = rows.next()? {
        takes.push(Take {
            id: row.get(0)?,
            settings: serde_json::from_str(&row.get::<_, String>(1)?)?,
            tags: row.get(2)?,
            favorite: row.get(3)?,
            created: row.get(4)?,
        });
    }
    Ok(takes)
}
#[tauri::command]
pub fn library(state: State<Studio>) -> Result<Vec<Take>, String> {
    state.db().and_then(|db| history(&db)).map_err(report)
}
#[tauri::command]
pub fn annotate(
    state: State<Studio>,
    id: i64,
    tags: Option<String>,
    favorite: Option<bool>,
) -> Result<(), String> {
    state.db().and_then(|db|{
        ensure!(tags.as_ref().is_none_or(|s|s.chars().count()<=200),"Tags too long");
        ensure!(db.execute("UPDATE effects SET tags=coalesce(?,tags),favorite=coalesce(?,favorite) WHERE id=?",params![tags,favorite,id])?==1,"Unknown take");
        Ok(())
    }).map_err(report)
}
#[tauri::command]
pub fn cancel_generation(state: State<Studio>) {
    GENERATION_STOP.fetch_add(1,Ordering::Release);
    state.cancel.store(true, Ordering::Relaxed)
}

#[tauri::command]
pub async fn generate(
    app: tauri::AppHandle,
    settings: Settings,
    tags: String,
) -> Result<i64, String> {
    heavy("MOSS", move || -> Result<i64> {
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Another model job is running."))?;
        state.cancel.store(false, Ordering::Relaxed);
        settings.validate()?;
        ensure!(tags.chars().count() <= 200, "Tags too long");
        let root = {
            let db = state.db()?;
            PathBuf::from(get(&db, "moss")?.context("Connect MOSS in Models first.")?)
        };
        moss::validate_external(&root)?;
        let mut body = serde_json::to_value(&settings)?;
        body.as_object_mut().unwrap().remove("category");
        let bytes = moss::synthesize(&root, body, &state.cancel)?;
        ensure!(!state.cancel.load(Ordering::Relaxed), "Generation canceled");
        validate_wav(&bytes, settings.seconds)?;
        let db = state.db()?;
        db.execute(
            "INSERT INTO effects(settings,tags,audio) VALUES(?,?,?)",
            params![serde_json::to_string(&settings)?, tags, bytes],
        )?;
        Ok(db.last_insert_rowid())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}

// OpenMOSS 0.3.0 returns canonical mono PCM16 at 48 kHz.
fn validate_wav(bytes: &[u8], seconds: u32) -> Result<()> {
    ensure!(
        bytes.len() == 44 + seconds as usize * 96000
            && &bytes[..4] == b"RIFF"
            && &bytes[8..16] == b"WAVEfmt "
            && bytes[20..24] == [1, 0, 1, 0]
            && bytes[24..28] == 48000u32.to_le_bytes()
            && bytes[34..36] == [16, 0]
            && &bytes[36..40] == b"data"
            && bytes[40..44] == (seconds * 96000).to_le_bytes(),
        "Unexpected MOSS WAV format or length."
    );
    ensure!(
        bytes[44..]
            .chunks_exact(2)
            .any(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs() > 32),
        "MOSS returned silence. Try another seed."
    );
    Ok(())
}
#[derive(Deserialize, Default)]
pub struct Edits {
    fade_in: u32,
    fade_out: u32,
    crossfade: u32,
}
fn edit(mut wav: Vec<u8>, fx: &Edits) -> Result<Vec<u8>> {
    ensure!(wav.len() >= 44, "Incomplete recording");
    let n = (wav.len() - 44) / 2;
    validate_wav(&wav, (n / 48000) as u32)?;
    let [start, end, overlap] = [fx.fade_in, fx.fade_out, fx.crossfade].map(|ms| ms as usize * 48);
    ensure!(
        start + end + overlap <= n && overlap <= n / 2,
        "Shorten the fades for this clip."
    );
    if start + end + overlap == 0 {
        return Ok(wav);
    }
    let mut samples: Vec<_> = wav[44..]
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32)
        .collect();
    // Blend the tail into the head, then join the new end to the start of that blend.
    for i in 0..overlap {
        let t = i as f32 / overlap as f32;
        samples[i] = samples[n - overlap + i] * (1. - t) + samples[i] * t;
    }
    samples.truncate(n - overlap);
    for (i, sample) in samples.iter_mut().take(start).enumerate() {
        *sample *= i as f32 / start as f32;
    }
    for (i, sample) in samples.iter_mut().rev().take(end).enumerate() {
        *sample *= i as f32 / end as f32;
    }
    let size = (samples.len() * 2) as u32;
    wav.truncate(44);
    wav[4..8].copy_from_slice(&(size + 36).to_le_bytes());
    wav[40..44].copy_from_slice(&size.to_le_bytes());
    wav.extend(
        samples
            .into_iter()
            .flat_map(|s| (s.round() as i16).to_le_bytes()),
    );
    Ok(wav)
}
fn render(state: &Studio, id: i64, fx: &Edits) -> Result<Vec<u8>> {
    let wav = state
        .db()?
        .query_row("SELECT audio FROM effects WHERE id=?", [id], |row| {
            row.get(0)
        })?;
    edit(wav, fx)
}
#[tauri::command]
pub async fn preview(
    state: State<'_, Studio>,
    id: i64,
    fx: Edits,
) -> Result<tauri::ipc::Response, String> {
    render(&state, id, &fx)
        .map(tauri::ipc::Response::new)
        .map_err(report)
}
pub(super) fn ffmpeg() -> Result<PathBuf> {
    std::env::var_os("PATH")
        .and_then(|p| {
            std::env::split_paths(&p)
                .map(|dir| dir.join("ffmpeg.exe"))
                .find(|file| file.is_absolute() && file.is_file())
        })
        .context("Install FFmpeg on PATH.")
}
pub(super) fn write_audio(path: &Path, wav: &[u8], mp3: bool) -> Result<()> {
    let mut out = tempfile::NamedTempFile::new_in(path.parent().context("Invalid export folder")?)?;
    if mp3 {
        let ffmpeg = ffmpeg()?;
        let mut source = tempfile::NamedTempFile::new()?;
        source.write_all(wav)?;
        let result = std::process::Command::new(ffmpeg)
            .creation_flags(0x08000000)
            .args(["-nostdin", "-v", "error", "-i"])
            .arg(source.path())
            .args([
                "-codec:a",
                "libmp3lame",
                "-b:a",
                "192k",
                "-f",
                "mp3",
                "pipe:1",
            ])
            .output()?;
        ensure!(
            result.status.success() && !result.stdout.is_empty(),
            "MP3 encoding failed: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        out.write_all(&result.stdout)?;
    } else {
        out.write_all(wav)?
    }
    out.persist(path)?;
    Ok(())
}
#[tauri::command]
pub async fn export_audio(
    app: tauri::AppHandle,
    job: Option<i64>,
    id: i64,
    fx: Edits,
    mp3: bool,
) -> Result<Option<PathBuf>, String> {
    heavy("Audio export", move || -> Result<Option<PathBuf>> {
        let ext = if mp3 { "mp3" } else { "wav" };
        let Some(dest) = agent::destination(&app, job, Some(ext), || {
            app.dialog()
                .file()
                .add_filter("Audio", &[ext])
                .set_file_name(format!("MOSS-{id}.{ext}"))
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
        let bytes = render(&app.state::<Studio>(), id, &fx)?;
        write_audio(&path, &bytes, mp3)?;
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
    fn reject_bad_parameters() {
        let mut settings = Settings {
            prompt: "Door".into(),
            negative_prompt: String::new(),
            seconds: 31,
            steps: 100,
            cfg_scale: 4.,
            seed: 0,
            category: "Household".into(),
        };
        assert!(settings.validate().is_err());
        settings.seconds = 3;
        settings.prompt = "  ".into();
        assert!(settings.validate().is_err());
    }
    #[test]
    #[ignore = "requires an existing three-second MOSS WAV and FFmpeg"]
    fn export_existing_take() -> Result<()> {
        let original = fs::read(std::env::var("MOSS_WAV")?)?;
        validate_wav(&original, 3)?;
        assert_eq!(edit(original.clone(), &Edits::default())?, original);
        let dir = tempfile::tempdir()?;
        let wav = edit(
            original.clone(),
            &Edits {
                fade_in: 50,
                fade_out: 90,
                crossfade: 100,
            },
        )?;
        assert_eq!(wav.len(), original.len() - 9600);
        assert_eq!(&wav[44..46], &[0, 0]);
        assert_eq!(&wav[wav.len() - 2..], &[0, 0]);
        for ext in ["wav", "mp3"] {
            let path = dir.path().join(format!("take.{ext}"));
            write_audio(&path, &wav, ext == "mp3")?;
            ensure!(
                std::process::Command::new("ffmpeg")
                    .args(["-v", "error", "-xerror", "-i"])
                    .arg(path)
                    .args(["-f", "null", "-"])
                    .status()?
                    .success(),
                "Failed to decode {ext}"
            );
        }
        Ok(())
    }
}
