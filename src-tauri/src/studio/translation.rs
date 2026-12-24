use super::*;
use anyhow::Context;
use std::{process::Command, sync::atomic::Ordering};
use tauri::Emitter;

const RUNTIME: moss::Asset = (
    "llama-b13689-bin-win-cpu-x64.zip",
    27_771_354,
    "31a6fbf02585597785f319d1b2a2a28e23af658fb9e9bd67637d7ce36463ed03",
);
const MODEL: moss::Asset = (
    "HY-MT1.5-1.8B-Q4_K_M.gguf",
    1_133_080_512,
    "4383ac0c3c8e476de98ff979c2a3f069f8c4fb385e7860cf2d28da896cc477c7",
);
const ASSETS:[(moss::Asset,&str);2]=[
    (RUNTIME,"https://github.com/ggml-org/llama.cpp/releases/download/b13689/"),
    (MODEL,"https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF/resolve/265b2e615a7dc9b06c435dc878829ad99a512ba2/"),
];

fn unpack(root: &Path) -> Result<tempfile::TempDir> {
    let dir = tempfile::tempdir()?;
    let archive = dir.path().join(RUNTIME.0);
    fs::copy(root.join(RUNTIME.0), &archive)?;
    moss::verify(&archive, RUNTIME)?;
    let mut zip = zip::ZipArchive::new(fs::File::open(archive)?)?;
    for i in 0..zip.len() {
        let mut item = zip.by_index(i)?;
        let name = item.name();
        if name.contains(['/', '\\']) || !(name == "llama-completion.exe" || name.ends_with(".dll"))
        {
            continue;
        }
        let mut out = fs::File::create_new(dir.path().join(name))?;
        std::io::copy(&mut item, &mut out)?;
    }
    ensure!(
        dir.path().join("llama-completion.exe").is_file(),
        "Missing llama.cpp completion runtime."
    );
    Ok(dir)
}
#[tauri::command]
pub async fn setup_translation(
    app: tauri::AppHandle,
    folder: Option<PathBuf>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Another model job is running."))?;
        state.paused.store(false, Ordering::Relaxed);
        let managed = folder.is_none();
        let root = folder.unwrap_or_else(|| state.data.join("translation"));
        ensure!(root.is_absolute(), "Select a model folder.");
        if managed {
            fs::create_dir_all(&root)?;
        }
        for (asset, url) in ASSETS {
            app.emit("dub-progress", format!("Verifying {}", asset.0))?;
            if managed {
                moss::download(&root, &[asset], url, &state.paused, |f| {
                    let _ = app.emit("dub-progress", format!("{} · {:.0}%", asset.0, 100. * f));
                })?;
            } else {
                moss::verify(&root.join(asset.0), asset)?;
            }
        }
        unpack(&root)?;
        let db = state.db()?;
        put(&db, "translation_root", &root.to_string_lossy())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
pub(super) fn language(code: &str) -> Result<&'static str> {
    Ok(match code {
        "en" => "English",
        "hi" => "Hindi",
        "fr" => "French",
        "es" => "Spanish",
        "de" => "German",
        "pt" => "Portuguese",
        "it" => "Italian",
        "ja" => "Japanese",
        "ko" => "Korean",
        "ar" => "Arabic",
        "ru" => "Russian",
        _ => anyhow::bail!("Unsupported translation target."),
    })
}
fn translate(
    dir: &Path,
    model: &Path,
    text: &str,
    target: &str,
    cancel: &AtomicBool,
) -> Result<String> {
    ensure!(
        !text.trim().is_empty() && text.chars().count() <= 500 && !text.contains("<｜"),
        "Use 1–500 characters per source segment."
    );
    let prompt=format!("<｜hy_User｜>Translate the following segment into {}, without additional explanation.\n\n{}<｜hy_Assistant｜>",language(target)?,text.trim());
    fs::write(dir.join("input.txt"), prompt)?;
    let out = dir.join("output.txt");
    let mut cmd = Command::new(dir.join("llama-completion.exe"));
    cmd.current_dir(dir)
        .env_remove("GGML_BACKEND_PATH")
        .arg("-m")
        .arg(model)
        .args([
            "--offline",
            "--no-conversation",
            "--no-display-prompt",
            "--no-escape",
            "--no-warmup",
            "--simple-io",
            "--color",
            "off",
            "--no-perf",
            "-c",
            "2048",
            "-n",
            "512",
            "-t",
            "6",
            "--seed",
            "123",
            "--temp",
            "0.7",
            "--top-k",
            "20",
            "--top-p",
            "0.6",
            "--repeat-penalty",
            "1.05",
            "-f",
            "input.txt",
        ]);
    changer::capture(
        &mut cmd,
        cancel,
        180,
        "Local translation failed",
        fs::File::create(&out)?.into(),
    )?;
    let result = fs::read_to_string(out)?;
    let result = result.trim().trim_end_matches("[end of text]").trim();
    ensure!(
        !result.is_empty() && result.chars().count() <= 1200 && !result.contains("<｜"),
        "Translation was empty or invalid. Try a shorter segment."
    );
    Ok(result.to_owned())
}
#[tauri::command]
pub async fn translate_dialogue(
    app: tauri::AppHandle,
    lines: Vec<String>,
    target: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<String>> {
        ensure!(
            (1..=256).contains(&lines.len()),
            "Translate 1–256 segments at a time."
        );
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Another model job is running."))?;
        state.cancel.store(false, Ordering::Relaxed);
        let root = {
            let db = state.db()?;
            PathBuf::from(get(&db, "translation_root")?.context("Set up HY-MT in Dubbing Studio.")?)
        };
        let model = root.join(MODEL.0);
        moss::verify(&model, MODEL)?;
        let dir = unpack(&root)?;
        lines
            .iter()
            .enumerate()
            .map(|(i, line)| {
                app.emit(
                    "dub-progress",
                    format!("Translating {} / {}", i + 1, lines.len()),
                )?;
                translate(dir.path(), &model, line, &target, &state.cancel)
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
    #[test]
    #[ignore = "requires TRANSLATION_ROOT with verified HY-MT and llama.cpp"]
    fn bilingual() -> Result<()> {
        let root = PathBuf::from(std::env::var("TRANSLATION_ROOT")?);
        let model = root.join(MODEL.0);
        moss::verify(&model, MODEL)?;
        let dir = unpack(&root)?;
        let cancel = AtomicBool::new(false);
        let hi = translate(
            dir.path(),
            &model,
            "The garden will remain open until sunset.",
            "hi",
            &cancel,
        )?;
        assert!(hi.contains("सूर्य") || hi.contains("सूरज"), "{hi}");
        let en = translate(dir.path(), &model, "आज सुबह बारिश हुई।", "en", &cancel)?;
        assert!(en.to_lowercase().contains("rain"), "{en}");
        Ok(())
    }
}
