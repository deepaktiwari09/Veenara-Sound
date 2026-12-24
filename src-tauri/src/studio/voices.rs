use super::*;
use anyhow::Context;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use std::io::Write;
use tauri_plugin_dialog::DialogExt;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS voices(
      id INTEGER PRIMARY KEY AUTOINCREMENT, profile TEXT NOT NULL, pcm BLOB NOT NULL,
      created INTEGER NOT NULL DEFAULT(unixepoch()));
      CREATE TABLE IF NOT EXISTS voice_aliases(
      workspace TEXT NOT NULL, project TEXT COLLATE NOCASE NOT NULL, alias TEXT COLLATE NOCASE NOT NULL,
      voice INTEGER NOT NULL, PRIMARY KEY(workspace,project,voice), UNIQUE(workspace,project,alias));")?;
    Ok(())
}
#[derive(Deserialize, Serialize)]
pub struct Profile {
    name: String,
    folder: String,
    tags: String,
    description: String,
    language: String,
    style: String,
    speed: f32,
    volume: i32,
    seed: u32,
    transcript: String,
    authorization: String,
}
#[derive(Serialize)]
pub struct Voice {
    id: i64,
    profile: Profile,
    seconds: f64,
    created: i64,
    alias: Option<String>,
}

fn validate(p: &Profile, pcm: &[u8]) -> Result<()> {
    ensure!(
        !p.name.trim().is_empty()
            && p.name.chars().count() <= 80
            && p.folder.len() <= 320
            && p.tags.len() <= 1000
            && p.description.len() <= 4000,
        "Check the character name, folder, tags and description."
    );
    ensure!(
        matches!(
            p.language.as_str(),
            "Auto" | "Hindi" | "Hinglish" | "English"
        ) && matches!(
            p.style.as_str(),
            "neutral" | "happy" | "sad" | "excited" | "whispering"
        ) && (0.75..=1.5).contains(&p.speed)
            && (-18..=6).contains(&p.volume)
            && p.seed < 2147483647,
        "Invalid voice preset."
    );
    if pcm.is_empty() {
        ensure!(
            p.transcript.is_empty() && p.authorization.is_empty(),
            "Missing reference audio."
        );
    } else {
        ensure!(
            (88200 * 3..=88200 * 20).contains(&pcm.len()) && pcm.len().is_multiple_of(2),
            "Trim the reference to 3–20 seconds."
        );
        ensure!(
            !p.transcript.trim().is_empty()
                && !p.transcript.contains('\0')
                && p.transcript.chars().count() <= 600
                && !p.authorization.trim().is_empty()
                && p.authorization.chars().count() <= 300,
            "Enter the reference transcript and authorization record."
        );
        let energy = pcm
            .chunks_exact(2)
            .map(|b| f64::from(i16::from_le_bytes([b[0], b[1]])).powi(2))
            .sum::<f64>();
        ensure!(
            energy > pcm.len() as f64 * 500.,
            "Reference is silent or too quiet."
        );
    }
    Ok(())
}
fn load(db: &Connection, id: i64) -> Result<(Profile, Vec<u8>)> {
    let (json, pcm): (String, Vec<u8>) = db
        .query_row("SELECT profile,pcm FROM voices WHERE id=?", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .context("Voice unavailable. Select another voice.")?;
    let p = serde_json::from_str(&json)?;
    validate(&p, &pcm)?;
    Ok((p, pcm))
}
pub(super) fn reference(db: &Connection, id: i64, dir: &Path) -> Result<Option<String>> {
    let (p, pcm) = load(db, id)?;
    if pcm.is_empty() {
        return Ok(None);
    }
    fs::write(dir.join("reference.wav"), speech::wave(&pcm))?;
    Ok(Some(p.transcript))
}
#[tauri::command]
pub fn voice_list(state: State<Studio>, project: String) -> Result<Vec<Voice>, String> {
    state.db().and_then(|db|{
        let mut stmt=db.prepare("SELECT v.id,v.profile,length(v.pcm),v.created,a.alias FROM voices v
          LEFT JOIN voice_aliases a ON a.voice=v.id AND a.project=? AND a.workspace=(SELECT value FROM settings WHERE key='workspace') ORDER BY v.id DESC")?;
        let mut rows=stmt.query([project])?;
        let mut items=vec![];
        while let Some(r)=rows.next()?{items.push(Voice{id:r.get(0)?,profile:serde_json::from_str(&r.get::<_,String>(1)?)?,seconds:r.get::<_,i64>(2)? as f64/88200.,created:r.get(3)?,alias:r.get(4)?});}
        Ok(items)
    }).map_err(report)
}
#[tauri::command]
pub async fn voice_save(
    state: State<'_, Studio>,
    profile: Profile,
    audio: String,
) -> Result<i64, String> {
    (|| -> Result<i64> {
        ensure!(audio.len() <= 2352000, "Reference too large");
        let pcm = STANDARD.decode(audio)?;
        validate(&profile, &pcm)?;
        let db = state.db()?;
        db.execute(
            "INSERT INTO voices(profile,pcm) VALUES(?,?)",
            params![serde_json::to_string(&profile)?, pcm],
        )?;
        Ok(db.last_insert_rowid())
    })()
    .map_err(report)
}
#[tauri::command]
pub fn voice_audio(state: State<Studio>, id: i64) -> Result<tauri::ipc::Response, String> {
    state
        .db()
        .and_then(|db| load(&db, id))
        .map(|(_, pcm)| tauri::ipc::Response::new(speech::wave(&pcm)))
        .map_err(report)
}
#[tauri::command]
pub fn voice_delete(state: State<Studio>, id: i64) -> Result<(), String> {
    state
        .db()
        .and_then(|mut db| {
            let tx = db.transaction()?;
            tx.execute("DELETE FROM voice_aliases WHERE voice=?", [id])?;
            tx.execute("DELETE FROM voices WHERE id=?", [id])?;
            tx.commit()?;
            Ok(())
        })
        .map_err(report)
}
#[tauri::command]
pub fn voice_alias(
    state: State<Studio>,
    id: i64,
    project: String,
    alias: String,
) -> Result<(), String> {
    state
        .db()
        .and_then(|db| assign_alias(&db, id, &project, &alias))
        .map_err(report)
}
fn assign_alias(db: &Connection, id: i64, project: &str, alias: &str) -> Result<()> {
    let workspace = get(db, "workspace")?.context("Missing workspace")?;
    let alias = alias.trim();
    let exists = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM projects,voices WHERE workspace=? AND name=? AND voices.id=?)",
        params![workspace, project, id],
        |r| r.get::<_, bool>(0),
    )?;
    ensure!(
        alias.chars().count() <= 80 && exists,
        "Select an existing project and voice."
    );
    if alias.is_empty() {
        db.execute(
            "DELETE FROM voice_aliases WHERE workspace=? AND project=? AND voice=?",
            params![workspace, project, id],
        )?;
    } else {
        db.execute("INSERT INTO voice_aliases VALUES(?,?,?,?) ON CONFLICT(workspace,project,voice) DO UPDATE SET alias=excluded.alias",params![workspace,project,alias,id]).context("Use a unique alias in this project.")?;
    }
    Ok(())
}
#[tauri::command]
pub async fn voice_export(
    app: tauri::AppHandle,
    job: Option<i64>,
    id: i64,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move||->Result<bool>{
        let (profile,pcm)=app.state::<Studio>().db().and_then(|db|load(&db,id))?;
        let Some(file)=agent::destination(&app,job,Some("json"),||app.dialog().file().add_filter("Voice Lab",&["json"]).set_file_name(format!("voice-{id}.json")).blocking_save_file())? else{return Ok(false)};
        let path=file.into_path()?;
        ensure!(path.extension().is_some_and(|e|e.eq_ignore_ascii_case("json")),"Select a .json file.");
        let mut out=tempfile::NamedTempFile::new_in(path.parent().context("Invalid folder")?)?;
        out.write_all(&serde_json::to_vec(&serde_json::json!({"format":"aas-voice-1","profile":profile,"audio":STANDARD.encode(pcm)}))?)?;
        out.persist(path)?;
        Ok(true)
    }).await.map_err(|e|e.to_string())?.map_err(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn alias_scope_and_collision() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = database(&dir.path().join("test.db"), dir.path())?;
        db.execute_batch("INSERT INTO projects(workspace,name) SELECT value,'Pilot' FROM settings WHERE key='workspace';
            INSERT INTO projects(workspace,name) SELECT value,'Next' FROM settings WHERE key='workspace';
            INSERT INTO voices(profile,pcm) VALUES('{}',x''),('{}',x'');")?;
        assign_alias(&db, 1, "Pilot", "Host")?;
        assert!(assign_alias(&db, 2, "Pilot", "host").is_err());
        assign_alias(&db, 2, "Next", "Host")?;
        assign_alias(&db, 1, "Pilot", "")?;
        assign_alias(&db, 2, "Pilot", "Host")?;
        put(&db, "workspace", "other")?;
        assert!(assign_alias(&db, 2, "Pilot", "").is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM voice_aliases", [], |r| r
                .get::<_, i32>(0))?,
            2
        );
        Ok(())
    }
    #[test]
    #[ignore = "requires an existing non-cloned Drama WAV and FFmpeg"]
    fn clone_reference_roundtrip() -> Result<()> {
        use std::os::windows::process::CommandExt;
        let input = PathBuf::from(std::env::var("DRAMA_FIXTURES")?).join("01_neutral.wav");
        let out = std::process::Command::new(effects::ffmpeg()?)
            .creation_flags(0x08000000)
            .args(["-v", "error", "-i"])
            .arg(input)
            .args(["-ac", "1", "-ar", "44100", "-f", "s16le", "pipe:1"])
            .output()?;
        ensure!(out.status.success(), "Invalid input");
        let pcm = out.stdout;
        let dir = tempfile::tempdir()?;
        let db = database(&dir.path().join("test.db"), dir.path())?;
        let mut p = Profile {
            name: "Fixture".into(),
            folder: String::new(),
            tags: String::new(),
            description: String::new(),
            language: "Auto".into(),
            style: "neutral".into(),
            speed: 1.,
            volume: 0,
            seed: 123,
            transcript: "Reference transcript".into(),
            authorization: String::new(),
        };
        assert!(validate(&p, &pcm).is_err());
        p.authorization = "Local invented test fixture".into();
        assert!(validate(&p, &vec![0; pcm.len()]).is_err());
        assert!(validate(&p, &pcm[..88200]).is_err());
        db.execute(
            "INSERT INTO voices(profile,pcm) VALUES(?,?)",
            params![serde_json::to_string(&p)?, pcm],
        )?;
        assert_eq!(reference(&db, 1, dir.path())?, Some(p.transcript));
        let wav = fs::read(dir.path().join("reference.wav"))?;
        assert_eq!(&wav[44..], pcm);
        assert_eq!(&wav[24..28], &44100u32.to_le_bytes());
        Ok(())
    }
}
