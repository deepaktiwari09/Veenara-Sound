use super::*;
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    sync::atomic::Ordering,
    time::Duration,
};
use tauri::Emitter;

type Asset = (&'static str, u64, &'static str);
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
fn verify(path: &Path, (_, size, hash): Asset) -> Result<()> {
    let mut file = fs::File::open(path)?;
    ensure!(
        file.metadata()?.len() == size,
        "Unexpected size: {}",
        path.display()
    );
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest)?;
    ensure!(
        format!("{:x}", digest.finalize()) == hash,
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
fn validate_external(root: &Path) -> Result<()> {
    ensure!(
        root.is_absolute() && root.is_dir(),
        "Choose the MOSS installation or model folder."
    );
    for asset in &FILES[..2] {
        verify(&weights(root).join(asset.0), *asset)?;
    }
    Ok(())
}
fn install(app: &tauri::AppHandle, state: &Studio) -> Result<PathBuf> {
    let target = state.data.join("moss-v2");
    if target.exists() {
        validate_external(&target)?;
        verify(&target.join(FILES[2].0), FILES[2])?;
        ensure!(
            target.join("runtime/moss-tts-server.exe").is_file(),
            "Runtime missing"
        );
        return Ok(target);
    }
    let stage = state.data.join("moss-v2.partial");
    fs::create_dir_all(&stage)?;
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(14400))
        .build()?;
    let total: u64 = FILES.iter().map(|a| a.1).sum();
    let mut done = 0;
    for asset @ (name, size, _) in FILES {
        let file = stage.join(name);
        let mut offset = fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
        if offset > size {
            offset = 0
        }
        if offset < size {
            let url = if name == "vulkan.zip" {
                RUNTIME.to_owned()
            } else {
                format!("{BASE}{name}")
            };
            let mut response = client
                .get(url)
                .header("Range", format!("bytes={offset}-"))
                .send()?
                .error_for_status()?;
            if response.status() == 200 {
                offset = 0
            } else {
                ensure!(
                    response.status() == 206
                        && response
                            .headers()
                            .get("Content-Range")
                            .and_then(|h| h.to_str().ok())
                            .is_some_and(|v| v.starts_with(&format!("bytes {offset}-"))),
                    "Invalid resume response"
                );
            }
            let mut out = fs::OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(offset == 0)
                .append(offset > 0)
                .open(&file)?;
            let mut buffer = vec![0; 256 * 1024];
            let mut last = 0;
            loop {
                ensure!(
                    !state.paused.load(Ordering::Relaxed),
                    "Paused. Download & setup will resume from disk."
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
                    app.emit("moss-progress", (done + offset) as f64 / total as f64)?;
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
        done += size;
    }
    let mut zip = zip::ZipArchive::new(fs::File::open(stage.join("vulkan.zip"))?)?;
    zip.extract(stage.join("runtime"))?;
    drop(zip);
    ensure!(
        stage.join("runtime/moss-tts-server.exe").is_file(),
        "Runtime missing"
    );
    fs::rename(stage, &target)?;
    Ok(target)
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
            None => install(&app, &state)?,
        };
        let db = state.db()?;
        put(&db, "moss", &root.to_string_lossy())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[tauri::command]
pub fn pause(state: State<Studio>) {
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
        validate_external(Path::new(&std::env::var("MOSS_ROOT")?))
    }
}
