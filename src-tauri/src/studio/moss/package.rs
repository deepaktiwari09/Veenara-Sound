use super::*;
use std::os::windows::{fs::MetadataExt, process::CommandExt};
use std::process::{Child, Command, Stdio};
use std::time::Instant;

const MARKER: &str = ".audio-agent-studio-v2";
const OWNER: &str = "Audio Agent Studio: OpenMOSS 0.3.0 / BF16 v2";
const BINARIES: [Asset; 6] = [
    (
        "ggml-base.dll",
        637952,
        "2754A749F640932C881C10BBE0D1761BE893F133FA970C3A9D098725B3B39B72",
    ),
    (
        "ggml-cpu.dll",
        888832,
        "0A15CA48F9AAC68478D7194694167D78817027DF78BFB10254CBB410B272F2D0",
    ),
    (
        "ggml-vulkan.dll",
        48398848,
        "F535017CC039435A60B7C9280CFAC095DF3978BE5FB9243BAE103AFEA322767E",
    ),
    (
        "ggml.dll",
        67072,
        "97101AE1C0E642E1C48021060E4139D432527784194F58FB4FD6EAD9C2AFD35C",
    ),
    (
        "llama.dll",
        2106368,
        "3FD50422C33CDF13B7F3FF9574F6FF0146647E9484FE8A08BF5357E7986B673D",
    ),
    (
        "moss-tts-server.exe",
        776192,
        "CC40DC3EF8EAFBE1DE151BAB6401ECE1B4E2F5F3055B923C4D7FDC077E9BE703",
    ),
];
#[derive(Serialize)]
pub(in crate::studio) struct Storage {
    pub(in crate::studio) root: PathBuf,
    pub(in crate::studio) owned: bool,
    complete: bool,
    bytes: u64,
    free: Option<u64>,
}
pub(in crate::studio) fn destination(state: &Studio, db: &Connection) -> Result<PathBuf> {
    Ok(get(db, "model_folder")?
        .map(PathBuf::from)
        .unwrap_or_else(|| state.data.clone()))
}
pub(in crate::studio) fn storage(state: &Studio, db: &Connection) -> Result<Storage> {
    let dir = destination(state, db)?;
    let root = dir.join("moss-v2");
    let owned = owned(&root);
    let mut bytes = 0;
    let mut complete = owned;
    if owned {
        for (base, assets) in [(&root, &FILES[..]), (&root.join("runtime"), &BINARIES[..])] {
            for (name, size, _) in assets {
                let len = fs::metadata(base.join(name))
                    .map(|m| m.len())
                    .unwrap_or_default();
                bytes += len;
                complete &= len == *size;
                bytes += fs::metadata(base.join(format!("{name}.part")))
                    .map(|m| m.len())
                    .unwrap_or_default();
            }
        }
    }
    Ok(Storage {
        root,
        owned,
        complete,
        bytes,
        free: fs2::available_space(dir).ok(),
    })
}
fn plain(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_attributes() & 0x400 == 0)
}
pub(super) fn check_regular(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(m) => ensure!(
            m.is_file() && m.file_attributes() & 0x400 == 0,
            "Expected a regular package file: {}",
            path.display()
        ),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    Ok(())
}
fn owned(root: &Path) -> bool {
    plain(root)
        && plain(&root.join(MARKER))
        && fs::read_to_string(root.join(MARKER)).is_ok_and(|v| v == OWNER)
}
pub(super) fn prepare(root: &Path) -> Result<()> {
    if !root.try_exists()? {
        fs::create_dir(root)?;
        fs::File::create_new(root.join(MARKER))?.write_all(OWNER.as_bytes())?;
    }
    ensure!(
        owned(root),
        "Unmanaged folder. Connect it as an existing model or choose another storage location."
    );
    let runtime = root.join("runtime");
    if !runtime.try_exists()? {
        fs::create_dir(&runtime)?;
    }
    ensure!(
        plain(&runtime) && runtime.is_dir(),
        "Invalid runtime directory"
    );
    for asset in FILES {
        check_regular(&root.join(asset.0))?;
    }
    Ok(())
}
pub(super) fn check_space(free: u64, needed: u64) -> Result<()> {
    ensure!(
        free >= needed + 96 * 1024 * 1024,
        "Not enough free disk space. Free space and resume setup."
    );
    Ok(())
}
pub(super) fn resume_offset(
    status: u16,
    range: Option<&str>,
    offset: u64,
    size: u64,
) -> Result<u64> {
    if status == 200 {
        return Ok(0);
    }
    ensure!(
        status == 206 && range == Some(&format!("bytes {offset}-{}/{size}", size - 1)),
        "Invalid resume response; partial file preserved."
    );
    Ok(offset)
}
pub(super) fn unpack(root: &Path) -> Result<()> {
    let runtime = root.join("runtime");
    let zip = fs::File::open(root.join("vulkan.zip"))?;
    let mut archive = zip::ZipArchive::new(zip)?;
    for asset in BINARIES {
        let dest = runtime.join(asset.0);
        check_regular(&dest)?;
        if verify(&dest, asset).is_ok() {
            continue;
        }
        let mut temp = tempfile::NamedTempFile::new_in(&runtime)?;
        std::io::copy(&mut archive.by_name(asset.0)?, &mut temp)?;
        verify(temp.path(), asset)?;
        temp.persist(dest)?;
    }
    Ok(())
}
pub(super) fn remove(root: &Path) -> Result<()> {
    ensure!(owned(root), "Cannot remove an external installation.");
    let runtime = root.join("runtime");
    if runtime.try_exists()? {
        ensure!(
            plain(&runtime) && runtime.is_dir(),
            "Invalid runtime folder"
        );
    }
    // Never recursively remove a directory: preserve unrecognized files, even inside managed storage.
    for (base, assets) in [(root, &FILES[..]), (runtime.as_path(), &BINARIES[..])] {
        for asset in assets {
            for name in [asset.0.to_owned(), format!("{}.part", asset.0)] {
                let file = base.join(name);
                check_regular(&file)?;
                if file.is_file() {
                    fs::remove_file(file)?;
                }
            }
        }
    }
    let _ = fs::remove_dir(runtime);
    fs::remove_file(root.join(MARKER))?;
    let _ = fs::remove_dir(root);
    Ok(())
}
pub(super) fn runtime_dir(root: &Path) -> PathBuf {
    root.join("runtime")
}
// Execute only the pinned files from an isolated directory, never the user's folder.
fn isolated(runtime: &Path) -> Result<tempfile::TempDir> {
    let dir = tempfile::tempdir()?;
    for asset in BINARIES {
        let src = runtime.join(asset.0);
        ensure!(
            src.is_file() && src.metadata()?.len() == asset.1,
            "Missing or damaged {}. Select the full installation or repair it.",
            asset.0
        );
        let dest = dir.path().join(asset.0);
        fs::copy(src, &dest)?;
        verify(&dest, asset)?;
    }
    Ok(dir)
}
fn command(dir: &Path) -> Command {
    let mut cmd = Command::new(dir.join("moss-tts-server.exe"));
    cmd.current_dir(dir)
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd
}
struct Server(Child);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
pub(super) fn probe_runtime(runtime: &Path) -> Result<()> {
    let dir = isolated(runtime)?;
    let mut child = Server(command(dir.path()).arg("--help").spawn()?);
    let start = Instant::now();
    loop {
        if let Some(status) = child.0.try_wait()? {
            ensure!(status.success(), "OpenMOSS startup failed: {status}");
            return Ok(());
        }
        ensure!(
            start.elapsed() < Duration::from_secs(10),
            "OpenMOSS startup timed out."
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}
pub(in crate::studio) fn synthesize(
    root: &Path,
    body: serde_json::Value,
    cancel: &AtomicBool,
) -> Result<Vec<u8>> {
    let check = || -> Result<()> {
        ensure!(!cancel.load(Ordering::Relaxed), "Generation canceled");
        Ok(())
    };
    check()?;
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    ensure!(
        sys.available_memory() >= 12 * 1024 * 1024 * 1024,
        "MOSS needs at least 12 GiB of available system RAM."
    );
    let dir = isolated(&runtime_dir(root))?;
    let port = std::net::TcpListener::bind("127.0.0.1:0")?
        .local_addr()?
        .port()
        .to_string();
    let base = format!("http://127.0.0.1:{port}");
    let mut server = Server(
        command(dir.path())
            .args(["--host", "127.0.0.1", "--port", &port, "--model"])
            .arg(weights(root).join(FILES[0].0))
            .spawn()?,
    );
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let start = Instant::now();
    loop {
        check()?;
        ensure!(
            server.0.try_wait()?.is_none(),
            "OpenMOSS exited while loading. Check Vulkan drivers and available GPU memory."
        );
        if client
            .get(format!("{base}/health"))
            .timeout(Duration::from_secs(2))
            .send()
            .is_ok_and(|r| r.status().is_success())
        {
            break;
        }
        ensure!(
            start.elapsed() < Duration::from_secs(90),
            "Model load timed out."
        );
        std::thread::sleep(Duration::from_millis(350));
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let request = move || -> Result<Vec<u8>> {
        let mut bytes = vec![];
        client
            .post(format!("{base}/sfx"))
            .timeout(Duration::from_secs(900))
            .header("Content-Type", "application/json")
            .body(body.to_string())
            .send()?
            .error_for_status()?
            .take(3_000_000)
            .read_to_end(&mut bytes)?;
        Ok(bytes)
    };
    std::thread::spawn(move || {
        let _ = tx.send(request());
    });
    // Returning early drops the owned server and unblocks the HTTP worker.
    loop {
        check()?;
        match rx.recv_timeout(Duration::from_millis(150)) {
            Ok(result) => return result,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => anyhow::bail!("MOSS request stopped unexpectedly"),
        }
    }
}
pub(super) fn test_generation(root: &Path, data: &Path, cancel: &AtomicBool) -> Result<String> {
    let bytes = synthesize(
        root,
        serde_json::json!({"prompt":"A two-tone doorbell chimes once in a quiet room.","seconds":3,"seed":124,"steps":100}),
        cancel,
    )?;
    ensure!(
        bytes.len() == 288044
            && &bytes[..4] == b"RIFF"
            && &bytes[8..12] == b"WAVE"
            && &bytes[36..40] == b"data"
            && bytes[44..]
                .chunks_exact(2)
                .any(|c| i16::from_le_bytes([c[0], c[1]]).unsigned_abs() > 32),
        "Unexpected or silent test audio."
    );
    let mut wav = tempfile::Builder::new()
        .prefix("moss-check-")
        .suffix(".wav")
        .tempfile_in(data)?;
    wav.write_all(&bytes)?;
    let (_, path) = wav.keep()?;
    Ok(format!(
        "Test passed. Open audio to listen: {}",
        path.display()
    ))
}
