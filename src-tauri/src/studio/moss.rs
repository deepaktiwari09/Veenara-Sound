use super::*;
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    sync::atomic::Ordering,
    time::Duration,
};
use tauri::Emitter;
mod package;
pub(super) use package::synthesize;
use package::*;
pub(super) use package::{destination, storage, Storage};

pub(super) type Asset = (&'static str, u64, &'static str);
const BASE:&str="https://huggingface.co/ilintar/moss-soundeffect-gguf/resolve/b5556f201d6287d8cf1a18452d24f285903b82b8/";
const RUNTIME: &str =
    "https://github.com/pwilkin/openmoss/releases/download/v0.3.0/moss-tts-vulkan-windows-x64.zip";
const FILES: [Asset; 3] = [
    (
        "moss-soundeffect-2.0.gguf",
        4069678880,
        "676d3ead6b12e99ecff0a3c29172f0f3571b17834724b19559c4f8572135a8de",
    ),
    (
        "moss-soundeffect-2.0.extras.gguf",
        2985201184,
        "f905b2bb3be6e21908778e3d8ef8b0d06dc419cab1d3bb7613a29dc21d924b64",
    ),
    (
        "vulkan.zip",
        15902158,
        "709c5c67e76c4180a38c6516cf908665fa2df6613900298a7d2c58eba5914733",
    ),
];
pub(super) fn verify(path: &Path, (_, size, hash): Asset) -> Result<()> {
    let mut file = fs::File::open(path)?;
    ensure!(
        file.metadata()?.len() == size,
        "Unexpected size: {}",
        path.display()
    );
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest)?;
    ensure!(
        format!("{:x}", digest.finalize()).eq_ignore_ascii_case(hash),
        "SHA-256 mismatch: {}",
        path.display()
    );
    Ok(())
}
fn weights(root: &Path) -> PathBuf {
    if root.join("models").join(FILES[0].0).is_file() {
        root.join("models")
    } else {
        root.to_owned()
    }
}
pub(super) fn validate_external(root: &Path) -> Result<()> {
    ensure!(
        root.is_absolute() && root.is_dir(),
        "Choose the MOSS installation or model folder."
    );
    for asset in &FILES[..2] {
        verify(&weights(root).join(asset.0), *asset)?;
    }
    Ok(())
}
fn install(stage: &Path, paused: &AtomicBool, progress: impl Fn(f64)) -> Result<()> {
    prepare(stage)?;
    download(stage, &FILES, BASE, paused, progress)?;
    unpack(stage)?;
    probe_runtime(&stage.join("runtime"))
}
pub(super) fn download(
    stage: &Path,
    files: &[Asset],
    base: &str,
    paused: &AtomicBool,
    progress: impl Fn(f64),
) -> Result<()> {
    let required = files
        .iter()
        .map(|(name, size, _)| {
            let complete = fs::metadata(stage.join(name)).is_ok_and(|m| m.len() == *size);
            let partial = fs::metadata(stage.join(format!("{name}.part")))
                .map(|m| m.len())
                .unwrap_or(0);
            if complete {
                0
            } else if partial <= *size {
                size - partial
            } else {
                *size
            }
        })
        .sum();
    check_space(fs2::available_space(stage)?, required)?;
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(14400))
        .build()?;
    let total: u64 = files.iter().map(|a| a.1).sum();
    let mut done = 0;
    for &asset @ (name, size, _) in files {
        ensure!(
            !paused.load(Ordering::Relaxed),
            "Paused. Resume setup to continue."
        );
        let final_path = stage.join(name);
        check_regular(&final_path)?;
        if final_path.is_file() && verify(&final_path, asset).is_ok() {
            done += size;
            progress(done as f64 / total as f64);
            continue;
        }
        let file = stage.join(format!("{name}.part"));
        check_regular(&file)?;
        let mut offset = fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
        if offset > size {
            offset = 0
        }
        if offset < size {
            check_space(fs2::available_space(stage)?, size - offset)?;
            progress((done + offset) as f64 / total as f64);
            let url = if name == "vulkan.zip" {
                RUNTIME.to_owned()
            } else {
                format!("{base}{name}")
            };
            let mut response = client
                .get(url)
                .header("Range", format!("bytes={offset}-"))
                .send()?
                .error_for_status()?;
            offset = resume_offset(
                response.status().as_u16(),
                response
                    .headers()
                    .get("Content-Range")
                    .and_then(|h| h.to_str().ok()),
                offset,
                size,
            )?;
            check_space(fs2::available_space(stage)?, size - offset)?;
            let mut out = fs::OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(offset == 0)
                .append(offset > 0)
                .open(&file)?;
            let mut buffer = vec![0; 256 * 1024];
            let mut last = offset;
            loop {
                ensure!(
                    !paused.load(Ordering::Relaxed),
                    "Paused. Choose Resume setup to continue."
                );
                let n = response.read(&mut buffer)?;
                if n == 0 {
                    break;
                }
                offset += n as u64;
                ensure!(offset <= size, "Unexpected download size");
                out.write_all(&buffer[..n])?;
                if offset - last >= 4 * 1024 * 1024 {
                    last = offset;
                    progress((done + offset) as f64 / total as f64);
                }
            }
        }
        ensure!(
            offset == size,
            "Incomplete transfer. Resume setup to continue."
        );
        if let Err(err) = verify(&file, asset) {
            fs::remove_file(&file)?;
            return Err(err);
        }
        fs::rename(&file, final_path)?;
        done += size;
        progress(done as f64 / total as f64);
    }
    check_space(fs2::available_space(stage)?, 0)
}
#[tauri::command]
pub async fn setup_moss(app: tauri::AppHandle, path: Option<PathBuf>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Setup already running"))?;
        state.paused.store(false, Ordering::Relaxed);
        let root = match path {
            Some(root) => {
                validate_external(&root)?;
                root
            }
            None => {
                let root = {
                    let db = state.db()?;
                    destination(&state, &db)?.join("moss-v2")
                };
                install(&root, &state.paused, |p| {
                    let _ = app.emit("moss-progress", p);
                })?;
                root
            }
        };
        let db = state.db()?;
        put(&db, "moss", &root.to_string_lossy())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[tauri::command]
pub fn set_storage(state: State<Studio>, folder: PathBuf) -> Result<(), String> {
    (|| -> Result<()> {
        let _guard=state.transfer.try_lock().map_err(|_|anyhow::anyhow!("Setup in progress"))?;
        let db=state.db()?;
        ensure!(!storage(&state,&db)?.owned,"Remove the current managed package before changing storage.");
        ensure!(folder.is_absolute()&&folder.is_dir(),"Choose an existing folder.");
        let target=folder.join("moss-v2");
        ensure!(!target.try_exists()?,"Choose a folder without an existing moss-v2 directory. Use Connect for existing models.");
        put(&db,"model_folder",&folder.to_string_lossy())
    })().map_err(report)
}
fn updates() -> Result<String> {
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .user_agent("Veenara-Sound/0.2")
        .timeout(Duration::from_secs(20))
        .build()?;
    let metadata = |url: &str| -> Result<serde_json::Value> {
        Ok(serde_json::from_reader(
            client.get(url).send()?.error_for_status()?.take(2_000_000),
        )?)
    };
    let hf = metadata("https://huggingface.co/api/models/ilintar/moss-soundeffect-gguf")?;
    let gh = metadata("https://api.github.com/repos/pwilkin/openmoss/releases/latest")?;
    if gh["tag_name"] == "v0.3.0" && hf["sha"] == "b5556f201d6287d8cf1a18452d24f285903b82b8" {
        Ok("The Studio catalog matches the latest MOSS weights and OpenMOSS runtime.".into())
    } else {
        Ok("Upstream revisions differ. Keep the verified package until a reviewed catalog update is available.".into())
    }
}
#[tauri::command]
pub async fn manage(app: tauri::AppHandle, action: String) -> Result<String, String> {
    heavy("Model setup", move || manage_package(&app.state::<Studio>(), &action))
        .await
        .map_err(|e| e.to_string())?
        .map_err(report)
}
fn manage_package(state: &Studio, action: &str) -> Result<String> {
    let _guard = state
        .transfer
        .try_lock()
        .map_err(|_| anyhow::anyhow!("Model operation in progress"))?;
    let snap = state.snapshot()?;
    match action {
        "updates" => updates(),
        "remove" => {
            remove(&snap.storage.root)?;
            if snap.managed {
                state
                    .db()?
                    .execute("DELETE FROM settings WHERE key='moss'", [])?;
            }
            Ok("Managed MOSS package removed.".into())
        }
        "verify" | "test" => {
            let root = PathBuf::from(
                snap.moss
                    .ok_or_else(|| anyhow::anyhow!("Connect a model first."))?,
            );
            validate_external(&root)?;
            let runtime = runtime_dir(&root);
            if action == "verify" && !runtime.exists() && !snap.managed {
                return Ok(
                    "Both weight files verified. Connect the installation root to check a runtime."
                        .into(),
                );
            }
            if snap.managed {
                verify(&root.join("vulkan.zip"), FILES[2])?;
            }
            probe_runtime(&runtime)?;
            if action == "test" {
                state.cancel.store(false, Ordering::Relaxed);
                return test_generation(&root, &state.data, &state.cancel);
            }
            Ok(
                "Both weights and six runtime files verified. OpenMOSS 0.3.0 startup check passed."
                    .into(),
            )
        }
        _ => anyhow::bail!("Unknown model action"),
    }
}
#[derive(Serialize)]
pub struct Candidate {
    model: &'static str,
    path: PathBuf,
}
fn scan(folder: &Path) -> Result<Vec<Candidate>> {
    use std::os::windows::fs::MetadataExt;
    ensure!(
        folder.is_absolute() && folder.is_dir(),
        "Select an existing folder."
    );
    let mut results = vec![];
    let mut stack = vec![(folder.to_owned(), 0)];
    let mut count = 0;
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            count += 1;
            ensure!(count <= 25000, "Too many files. Choose a smaller folder.");
            let Ok(meta) = entry.metadata() else { continue };
            if meta.file_attributes() & 0x400 != 0 {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if meta.is_dir() && depth < 3 {
                stack.push((entry.path(), depth + 1))
            } else if meta.is_file() && name == FILES[0].0 && dir.join(FILES[1].0).is_file() {
                let path = if dir.file_name().is_some_and(|n| n == "models")
                    && dir != folder
                    && dir.parent().is_some_and(|p| p.join("runtime").is_dir())
                {
                    dir.parent().unwrap().to_owned()
                } else {
                    dir.clone()
                };
                results.push(Candidate {
                    model: "moss",
                    path,
                })
            } else if meta.is_file() && name.contains("drama") && name.ends_with(".gguf") {
                results.push(Candidate {
                    model: "drama",
                    path: entry.path(),
                })
            }
        }
    }
    Ok(results)
}
#[tauri::command]
pub async fn discover(folder: PathBuf) -> Result<Vec<Candidate>, String> {
    tauri::async_runtime::spawn_blocking(move || scan(&folder))
        .await
        .map_err(|e| e.to_string())?
        .map_err(report)
}
#[tauri::command]
pub fn pause(state: State<Studio>) {
    SETUP_STOP.fetch_add(1,Ordering::Release);
    state.paused.store(true, Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_corruption_without_mutating_external_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let p = dir.path().join(FILES[0].0);
        fs::write(&p, b"abc")?;
        verify(
            &p,
            (
                "sample",
                3,
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            ),
        )?;
        assert!(verify(&p, ("sample", 3, "invalid")).is_err());
        assert!(validate_external(dir.path()).is_err());
        assert_eq!(fs::read(p)?, b"abc");
        Ok(())
    }
    #[test]
    #[ignore = "requires existing MOSS installation"]
    fn local_weights() -> Result<()> {
        let root = PathBuf::from(std::env::var("MOSS_ROOT")?);
        validate_external(&root)?;
        probe_runtime(&runtime_dir(&root))
    }
    #[test]
    fn protects_external_and_unrelated_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("managed");
        prepare(&root)?;
        let external = dir.path().join("external");
        fs::create_dir(&external)?;
        fs::write(external.join(FILES[0].0), b"external")?;
        fs::write(external.join(FILES[1].0), b"external")?;
        assert!(prepare(&external).is_err());
        assert!(remove(&external).is_err());
        assert_eq!(scan(dir.path())?[0].path, external);
        fs::write(root.join("keep.txt"), b"user")?;
        fs::write(root.join("vulkan.zip.part"), b"partial")?;
        remove(&root)?;
        assert!(!root.join("vulkan.zip.part").exists());
        assert_eq!(fs::read(root.join("keep.txt"))?, b"user");
        assert_eq!(fs::read(external.join(FILES[0].0))?, b"external");
        Ok(())
    }
    #[test]
    fn resume_rejects_wrong_ranges_and_low_space() -> Result<()> {
        assert_eq!(resume_offset(206, Some("bytes 7-9/10"), 7, 10)?, 7);
        assert_eq!(resume_offset(200, None, 7, 10)?, 0);
        assert!(resume_offset(206, Some("bytes 0-9/10"), 7, 10).is_err());
        assert!(resume_offset(206, Some("bytes 7-9/11"), 7, 10).is_err());
        assert!(check_space(1024, 2048).is_err());
        Ok(())
    }
    #[test]
    #[ignore = "uses existing files and resumes final 1 MiB over HTTPS"]
    fn managed_lifecycle() -> Result<()> {
        let source = PathBuf::from(std::env::var("MOSS_ROOT")?);
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("managed");
        prepare(&root)?;
        for asset in &FILES[..2] {
            fs::copy(weights(&source).join(asset.0), root.join(asset.0))?;
        }
        let part = root.join("vulkan.zip.part");
        fs::copy(source.join("vulkan.zip"), &part)?;
        fs::OpenOptions::new()
            .write(true)
            .open(part)?
            .set_len(FILES[2].1 - 1048576)?;
        let pause = AtomicBool::new(false);
        install(&root, &pause, |_| {})?;
        let dll = root.join("runtime/ggml.dll");
        fs::write(&dll, b"bad")?;
        assert!(probe_runtime(&runtime_dir(&root)).is_err());
        install(&root, &pause, |_| {})?;
        remove(&root)?;
        assert!(!root.exists());
        Ok(())
    }
}
