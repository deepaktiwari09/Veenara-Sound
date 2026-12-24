use super::*;
use anyhow::{bail, Context};
use serde::Deserialize;
use std::{process::Command, sync::atomic::Ordering};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;

const DEMUCS: moss::Asset = (
    "htdemucs-q8_0.gguf",
    61_940_768,
    "b0f532ac6e5f373aeb11fa0df73253251e133832d9c8b9942dc58f50bc5b4388",
);
const DEEP: moss::Asset = (
    "deepfilternet2.safetensors",
    9_368_328,
    "544740171cd81e55dcc7c5d1d889ec79df5808a75eb840a669a681f0d34b0626",
);
const PACKAGES:[(moss::Asset,&str);2]=[
    (DEMUCS,"https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/11e3c47bb075d56ca5ecce2a71efd10a912188a9/HTDemucs-GGUF/"),
    (DEEP,"https://raw.githubusercontent.com/0xShug0/audio.cpp/f7ac446fb75e594a6913c846bea6c85b637f6ac0/assets/framework/audio_utilities/deepfilternet2/")
];

#[tauri::command]
pub async fn setup_tools(
    app: tauri::AppHandle,
    runtime: PathBuf,
    folder: Option<PathBuf>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Another model job is running."))?;
        state.paused.store(false, Ordering::Relaxed);
        speech::runtime_copy(&runtime)?;
        let managed = folder.is_none();
        let root = folder.unwrap_or_else(|| state.data.join("audio-tools"));
        ensure!(root.is_absolute(), "Choose an absolute model folder.");
        if managed {
            fs::create_dir_all(&root)?;
        }
        for (asset, base) in PACKAGES {
            app.emit("tools-progress", format!("Checking {}", asset.0))?;
            if managed {
                moss::download(&root, &[asset], base, &state.paused, |f| {
                    let _ = app.emit("tools-progress", format!("{} · {:.0}%", asset.0, f * 100.));
                })?;
            } else {
                moss::verify(&root.join(asset.0), asset)?;
            }
        }
        let mut db = state.db()?;
        let tx = db.transaction()?;
        put(&tx, "tools_runtime", &runtime.to_string_lossy())?;
        put(&tx, "tools_models", &root.to_string_lossy())?;
        tx.commit()?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}

#[derive(Deserialize)]
pub struct Recipe {
    merge: bool,
    start: f64,
    end: f64,
    reverse: bool,
    speed: f64,
    stem: String,
    noise: String,
    echo: bool,
    silence: bool,
    repair: bool,
    filter: String,
    space: String,
    distance: String,
    environment: String,
    compressor: bool,
    gate: bool,
    limit: bool,
    normalize: bool,
    lufs: i32,
    bass: i32,
    mid: i32,
    treble: i32,
    pan: i32,
    width: i32,
    distortion: bool,
    delay: i32,
    reverb: i32,
    format: String,
    rate: u32,
    bits: u32,
    channels: u32,
}
impl Recipe {
    fn working_rate(&self) -> u32 {
        if self.stem != "mix" {
            44100
        } else if self.noise == "deep" {
            48000
        } else {
            self.rate.max(48000)
        }
    }
    fn validate(&self) -> Result<()> {
        ensure!(
            (0.0..=86400.).contains(&self.start)
                && (0.0..=86400.).contains(&self.end)
                && (self.end == 0. || self.end > self.start),
            "End must follow start, or use 0 for the end of the file."
        );
        ensure!(
            (0.5..=2.).contains(&self.speed)
                && (-24..=-10).contains(&self.lufs)
                && [self.bass, self.mid, self.treble]
                    .iter()
                    .all(|v| (-12..=12).contains(v))
                && (-100..=100).contains(&self.pan)
                && (0..=200).contains(&self.width)
                && (0..=900).contains(&self.delay)
                && (0..=100).contains(&self.reverb),
            "Invalid effects settings."
        );
        ensure!(
            matches!(
                self.stem.as_str(),
                "mix" | "vocals" | "dialogue" | "drums" | "bass" | "other" | "all"
            ) && matches!(self.noise.as_str(), "off" | "fft" | "deep"),
            "Unsupported cleanup mode."
        );
        ensure!(
            matches!(self.format.as_str(), "wav" | "flac" | "mp3" | "m4a" | "ogg")
                && matches!(self.channels, 1 | 2)
                && matches!(self.rate, 16000 | 22050 | 32000 | 44100 | 48000 | 96000)
                && matches!(self.bits, 16 | 24 | 32),
            "Invalid output format."
        );
        ensure!(
            self.format == "wav" || self.bits != 32,
            "32-bit float requires WAV."
        );
        ensure!(
            self.rate <= 48000 || matches!(self.format.as_str(), "wav" | "flac"),
            "Choose at most 48 kHz for this encoder."
        );
        Ok(())
    }
    fn filters(&self) -> Result<String> {
        self.validate()?;
        let mut chain = vec!["aformat=sample_fmts=fltp:channel_layouts=stereo".to_string()];
        if self.repair {
            chain.push("adeclip,adeclick".into());
        }
        if self.stem == "dialogue" {
            chain.push("highpass=f=80,lowpass=f=10500,acompressor=threshold=0.12:ratio=2".into());
        }
        if self.noise == "fft" {
            chain.push("afftdn=nr=12:nf=-42:tn=1".into());
        }
        if self.echo {
            chain.push("agate=threshold=0.025:ratio=3:attack=4:release=95:range=0.18".into());
        }
        if self.silence {
            chain.push("silenceremove=start_periods=1:start_duration=0.03:start_threshold=-48dB:stop_periods=-1:stop_duration=0.45:stop_threshold=-48dB:stop_silence=0.12:timestamp=write".into());
        }
        if self.reverse {
            chain.push("areverse".into());
        }
        if self.speed != 1. {
            chain.push(format!("atempo={}", self.speed));
        }
        for effect in [
            match self.filter.as_str(){
                "None"=>"","Telephone"=>"highpass=f=350,lowpass=f=3200",
                "Radio"=>"highpass=f=160,lowpass=f=5600,acompressor=threshold=0.08:ratio=5,volume=1.4",
                "Robot"=>"tremolo=f=65:d=0.85,acrusher=bits=9:mix=0.35",
                "Underwater"=>"lowpass=f=650,aecho=0.9:0.78:60:0.35",
                _=>bail!("Unknown filter")
            },
            match self.space.as_str(){
                "None"=>"","Room"=>"aecho=0.9:0.83:23|38:0.19|0.12",
                "Hall"=>"aecho=0.8:0.76:55|96|161|229:0.34|0.22|0.16|0.09",
                "Cave"=>"aecho=0.8:0.7:120|292|470:0.46|0.28|0.17",
                "Forest"=>"aecho=0.9:0.88:83|177:0.12|0.06,lowpass=f=12000",
                _=>bail!("Unknown space")
            },
            match self.distance.as_str(){
                "Near"=>"","Medium"=>"volume=-4dB,lowpass=f=8500,aecho=0.95:0.9:36:0.14",
                "Far"=>"volume=-10dB,lowpass=f=3800,aecho=0.82:0.92:70|115:0.31|0.17",
                _=>bail!("Unknown distance")
            },
            match self.environment.as_str(){
                "None"=>"","Office"=>"highpass=f=100,aecho=0.95:0.85:16|34:0.15|0.09",
                "Traffic"=>"highpass=f=220,equalizer=f=2400:t=q:w=1:g=4,acompressor=threshold=0.12:ratio=3",
                "Café"=>"lowpass=f=9000,aecho=0.91:0.8:34|63|82:0.21|0.15|0.09",
                "Crowd"=>"highpass=f=180,equalizer=f=1600:t=q:w=1:g=3,aecho=0.82:0.8:43|87|128:0.28|0.17|0.1",
                _=>bail!("Unknown environment")
            }
        ]{if !effect.is_empty(){chain.push(effect.into());}}
        if self.gate {
            chain.push("agate=threshold=0.015:ratio=4:attack=5:release=180".into());
        }
        if self.compressor {
            chain.push(
                "acompressor=threshold=0.125:ratio=3:attack=15:release=180:makeup=1.5".into(),
            );
        }
        if (self.bass, self.mid, self.treble) != (0, 0, 0) {
            chain.push(format!(
                "bass=g={}:f=150,equalizer=f=1200:t=q:w=1:g={},treble=g={}:f=6500",
                self.bass, self.mid, self.treble
            ));
        }
        if self.distortion {
            chain.push("volume=3,asoftclip=type=tanh,volume=0.55".into());
        }
        if self.delay > 0 {
            chain.push(format!("aecho=0.9:0.8:{}:0.32", self.delay));
        }
        if self.reverb > 0 {
            let wet = self.reverb as f64 / 100.;
            chain.push(format!(
                "aecho=0.86:0.72:17|31|53|79|107|151:{}|{}|{}|{}|{}|{}",
                wet * 0.31,
                wet * 0.25,
                wet * 0.19,
                wet * 0.14,
                wet * 0.1,
                wet * 0.07
            ));
        }
        if self.width == 0 {
            chain.push("pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1".into());
        }
        if self.pan != 0 || self.width != 100 {
            chain.push(format!(
                "stereotools=balance_out={}:slev={}",
                self.pan as f64 / 100.,
                (self.width as f64 / 100.).max(0.015625)
            ));
        }
        if self.normalize {
            chain.push(format!("loudnorm=I={}:TP=-1.5:LRA=11", self.lufs));
        }
        chain.push(format!("aresample={}", self.rate));
        if self.limit {
            chain.push("alimiter=limit=0.89125:level=false:latency=true".into());
        }
        Ok(chain.join(","))
    }
    fn codec(&self) -> Vec<&'static str> {
        match self.format.as_str() {
            "mp3" => vec!["-c:a", "libmp3lame", "-b:a", "192k"],
            "ogg" => vec!["-c:a", "libvorbis", "-q:a", "5"],
            "m4a" => vec!["-c:a", "aac", "-b:a", "192k"],
            "flac" => vec![
                "-c:a",
                "flac",
                "-sample_fmt",
                if self.bits == 24 { "s32" } else { "s16" },
            ],
            _ => vec![
                "-c:a",
                match self.bits {
                    24 => "pcm_s24le",
                    32 => "pcm_f32le",
                    _ => "pcm_s16le",
                },
            ],
        }
    }
}
pub(super) fn ffmpeg() -> Result<Command> {
    let mut cmd = Command::new(effects::ffmpeg()?);
    cmd.args(["-nostdin", "-v", "error", "-xerror", "-y"]);
    Ok(cmd)
}
pub(super) fn source(cmd: &mut Command, path: &Path) -> Result<()> {
    ensure!(path.is_absolute() && path.is_file(), "Missing source file.");
    cmd.args([
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "wav,mp3,flac,ogg,mp4,mov,matroska,webm,aac,avi,asf,mpeg,mpegts,aiff,ac3",
        "-i",
    ])
    .arg(path)
    .args(["-map", "0:a:0", "-vn", "-map_metadata", "-1"]);
    Ok(())
}
fn prepare(path: &Path, out: &Path, r: &Recipe, cancel: &AtomicBool) -> Result<u64> {
    let mut cmd = ffmpeg()?;
    cmd.args(["-ss", &r.start.to_string()]);
    source(&mut cmd, path)?;
    let duration = if r.end > 0. { r.end - r.start } else { 901. };
    cmd.args([
        "-t",
        &duration.min(901.).to_string(),
        "-ac",
        "2",
        "-ar",
        &r.working_rate().to_string(),
        "-c:a",
        "pcm_f32le",
    ])
    .arg(out);
    changer::run(
        &mut cmd,
        cancel,
        300,
        "Cannot decode audio. Check the first audio stream and trim range",
    )?;
    let size = out.metadata()?.len();
    ensure!(
        size > u64::from(r.working_rate()) * 8 / 100
            && size <= 900 * u64::from(r.working_rate()) * 8 + 1024,
        "Select between 0.01 and 900 seconds per input."
    );
    Ok(size)
}
pub(super) struct Models {
    runtime: tempfile::TempDir,
    root: PathBuf,
}
impl Models {
    fn open(state: &Studio, r: &Recipe) -> Result<Option<Self>> {
        if r.stem == "mix" && r.noise != "deep" {
            return Ok(None);
        }
        Ok(Some(Self::load(state, r.stem != "mix", r.noise == "deep")?))
    }
    pub(super) fn load(state: &Studio, separate: bool, denoise: bool) -> Result<Self> {
        let (runtime, root) = {
            let db = state.db()?;
            let path = |key| -> Result<PathBuf> {
                Ok(PathBuf::from(
                    get(&db, key)?.context("Set up the cleanup models in Audio Tools.")?,
                ))
            };
            (path("tools_runtime")?, path("tools_models")?)
        };
        if separate {
            moss::verify(&root.join(DEMUCS.0), DEMUCS)?;
        }
        if denoise {
            moss::verify(&root.join(DEEP.0), DEEP)?;
        }
        Ok(Self {
            runtime: speech::runtime_copy(&runtime)?,
            root,
        })
    }
    pub(super) fn process(
        &self,
        input: &Path,
        out: &Path,
        demucs: bool,
        cancel: &AtomicBool,
    ) -> Result<()> {
        let dir = self.runtime.path();
        let mut cmd = Command::new(dir.join("audiocpp_cli.exe"));
        cmd.current_dir(dir)
            .env("TEMP", dir)
            .env("TMP", dir)
            .env("HF_HUB_OFFLINE", "1");
        if demucs {
            cmd.args([
                "--task",
                "sep",
                "--family",
                "htdemucs",
                "--backend",
                "vulkan",
                "--model",
            ])
            .arg(self.root.join(DEMUCS.0))
            .arg("--out-dir")
            .arg(out);
        } else {
            cmd.args([
                "--task",
                "s2s",
                "--family",
                "builtin_audio_utils",
                "--backend",
                "cpu",
                "--load-option",
                "utility=deepfilternet2",
                "--model",
            ])
            .arg(self.root.join(DEEP.0))
            .arg("--out")
            .arg(out);
        }
        cmd.args(["--out-format", "float32", "--audio"]).arg(input);
        changer::run(
            &mut cmd,
            cancel,
            900,
            if demucs {
                "HTDemucs failed. Check Vulkan and clip length"
            } else {
                "DeepFilterNet2 failed"
            },
        )
    }
}

fn render(input: &Path, out: &Path, r: &Recipe, cancel: &AtomicBool) -> Result<()> {
    let mut cmd = ffmpeg()?;
    source(&mut cmd, input)?;
    cmd.args([
        "-af",
        &r.filters()?,
        "-ac",
        &r.channels.to_string(),
        "-ar",
        &r.rate.to_string(),
    ])
    .args(r.codec())
    .arg(out);
    changer::run(
        &mut cmd,
        cancel,
        600,
        "Cannot render audio. Check FFmpeg filters and encoder support",
    )?;
    ensure!(
        out.metadata()?.len() > 44,
        "Empty output. Check trim and silence settings."
    );
    // Decode one frame to catch header-only containers after silence removal.
    let mut verify = ffmpeg()?;
    source(&mut verify, out)?;
    verify.args([
        "-abort_on",
        "empty_output",
        "-frames:a",
        "1",
        "-f",
        "null",
        "-",
    ]);
    changer::run(
        &mut verify,
        cancel,
        30,
        "No audio remained after processing",
    )
}
pub(super) fn publish(path: &Path, folder: &Path, name: &str, ext: &str) -> Result<PathBuf> {
    let mut file = tempfile::NamedTempFile::new_in(folder)?;
    std::io::copy(&mut fs::File::open(path)?, &mut file)?;
    for i in 1..=999 {
        let suffix = if i == 1 {
            String::new()
        } else {
            format!("-{i}")
        };
        let dest = folder.join(format!("{name}{suffix}.{ext}"));
        match file.persist_noclobber(&dest) {
            Ok(_) => return Ok(dest),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => file = e.file,
            Err(e) => return Err(e.into()),
        }
    }
    bail!("Choose another output folder.")
}
fn process(
    paths: &[PathBuf],
    folder: &Path,
    r: &Recipe,
    models: Option<&Models>,
    cancel: &AtomicBool,
    progress: impl Fn(String),
) -> Result<Vec<PathBuf>> {
    r.filters()?;
    ensure!((1..=16).contains(&paths.len()), "Choose 1–16 input files.");
    let mut results = vec![];
    for (i, group) in paths
        .chunks(if r.merge { paths.len() } else { 1 })
        .enumerate()
    {
        let work = tempfile::tempdir()?;
        let dir = work.path();
        let mut manifest = String::new();
        let mut size = 0;
        for (j, path) in group.iter().enumerate() {
            progress(format!("Reading {} of {}", i + j + 1, paths.len()));
            size += prepare(path, &dir.join(format!("in{j}.wav")), r, cancel)?;
            ensure!(
                size <= 900 * u64::from(r.working_rate()) * 8 + 16384,
                "Merged audio exceeds 15 minutes."
            );
            manifest += &format!("file 'in{j}.wav'\n");
        }
        let mut input = dir.join("in0.wav");
        if group.len() > 1 {
            input = dir.join("merged.wav");
            fs::write(dir.join("list.txt"), manifest)?;
            let mut cmd = ffmpeg()?;
            cmd.current_dir(dir)
                .args([
                    "-f", "concat", "-safe", "1", "-i", "list.txt", "-c:a", "copy",
                ])
                .arg(&input);
            changer::run(&mut cmd, cancel, 180, "Merge failed")?;
        }
        let name = if group.len() > 1 {
            "Merged".into()
        } else {
            group[0]
                .file_stem()
                .context("Missing filename")?
                .to_string_lossy()
                .chars()
                .take(90)
                .collect::<String>()
        };
        let mut outputs = vec![("edited", input.clone())];
        if r.stem != "mix" || r.noise == "deep" {
            ensure!(
                size <= 300 * u64::from(r.working_rate()) * 8 + 16384,
                "Trim AI cleanup jobs to five minutes."
            );
        }
        if r.stem != "mix" {
            progress(format!("Separating · {name}"));
            models
                .context("Missing HTDemucs")?
                .process(&input, dir, true, cancel)?;
            outputs = ["vocals", "drums", "bass", "other"]
                .into_iter()
                .filter(|&s| {
                    r.stem == "all" || r.stem == s || (r.stem == "dialogue" && s == "vocals")
                })
                .map(|s| (s, dir.join(format!("{s}.wav"))))
                .collect();
        }
        for (tag, mut path) in outputs {
            if r.noise == "deep" && (r.stem != "all" || tag == "vocals") {
                progress(format!("Denoising · {name} · {tag}"));
                if r.stem != "mix" {
                    let resampled = dir.join("speech-48k.wav");
                    let mut cmd = ffmpeg()?;
                    source(&mut cmd, &path)?;
                    cmd.args(["-ar", "48000", "-ac", "1", "-c:a", "pcm_f32le"])
                        .arg(&resampled);
                    changer::run(
                        &mut cmd,
                        cancel,
                        90,
                        "Cannot prepare vocal stem for DeepFilterNet2",
                    )?;
                    path = resampled;
                }
                let clean = dir.join(format!("clean-{tag}.wav"));
                models
                    .context("Missing DeepFilterNet2")?
                    .process(&path, &clean, false, cancel)?;
                path = clean;
            }
            progress(format!("Rendering · {name} · {tag}"));
            let out = dir.join(format!("render.{0}", r.format));
            render(&path, &out, r, cancel)?;
            ensure!(!cancel.load(Ordering::Relaxed), "Canceled");
            results.push(publish(&out, folder, &format!("{name}-{tag}"), &r.format)?);
        }
    }
    Ok(results)
}
#[tauri::command]
pub async fn process_audio(
    app: tauri::AppHandle,
    job: Option<i64>,
    paths: Vec<PathBuf>,
    recipe: Recipe,
) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<PathBuf>> {
        recipe.filters()?;
        let Some(dest) = agent::destination(&app, job, None, || {
            app.dialog()
                .file()
                .set_title("Choose output folder")
                .blocking_pick_folder()
        })?
        else {
            return Ok(vec![]);
        };
        let state = app.state::<Studio>();
        let _guard = state
            .transfer
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Another model job is running."))?;
        state.cancel.store(false, Ordering::Relaxed);
        let models = Models::open(&state, &recipe)?;
        process(
            &paths,
            &dest.into_path()?,
            &recipe,
            models.as_ref(),
            &state.cancel,
            |status| {
                let _ = app.emit("tools-progress", status);
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
#[tauri::command]
pub async fn tools_preview(
    app: tauri::AppHandle,
    path: PathBuf,
    start: f64,
    recipe: Option<Recipe>,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<tauri::ipc::Response> {
        ensure!((0.0..=86400.).contains(&start), "Invalid preview position");
        let temp = tempfile::tempdir()?;
        let (path, start) = if let Some(mut r) = recipe {
            r.validate()?;
            r.end = if r.end == 0. {
                r.start + 20.
            } else {
                r.end.min(r.start + 20.)
            };
            if r.stem == "all" {
                r.stem = "vocals".into();
            }
            let state = app.state::<Studio>();
            let _guard = state
                .transfer
                .try_lock()
                .map_err(|_| anyhow::anyhow!("Another model job is running."))?;
            state.cancel.store(false, Ordering::Relaxed);
            let models = Models::open(&state, &r)?;
            let paths = process(
                &[path],
                temp.path(),
                &r,
                models.as_ref(),
                &state.cancel,
                |status| {
                    let _ = app.emit("tools-progress", status);
                },
            )?;
            (paths.into_iter().next().context("No preview rendered")?, 0.)
        } else {
            (path, start)
        };
        let out = temp.path().join("preview.wav");
        let mut cmd = ffmpeg()?;
        cmd.args(["-ss", &start.to_string()]);
        source(&mut cmd, &path)?;
        cmd.args(["-t", "20", "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le"])
            .arg(&out);
        changer::run(
            &mut cmd,
            &AtomicBool::new(false),
            30,
            "Cannot preview this file.",
        )?;
        Ok(tauri::ipc::Response::new(fs::read(out)?))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn recipe() -> Recipe {
        Recipe {
            merge: false,
            start: 0.,
            end: 3.,
            reverse: false,
            speed: 1.,
            stem: "mix".into(),
            noise: "off".into(),
            echo: false,
            silence: false,
            repair: false,
            filter: "None".into(),
            space: "None".into(),
            distance: "Near".into(),
            environment: "None".into(),
            compressor: false,
            gate: false,
            limit: false,
            normalize: false,
            lufs: -16,
            bass: 0,
            mid: 0,
            treble: 0,
            pan: 0,
            width: 100,
            distortion: false,
            delay: 0,
            reverb: 0,
            format: "wav".into(),
            rate: 48000,
            bits: 24,
            channels: 2,
        }
    }
    fn fixtures() -> Result<Vec<PathBuf>> {
        let root = PathBuf::from(std::env::var("DRAMA_FIXTURES")?);
        Ok(vec![root.join("01_neutral.wav"), root.join("02_happy.wav")])
    }
    fn probe(file: &Path) -> Result<serde_json::Value> {
        let out = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_name,sample_rate,channels,duration,bits_per_raw_sample",
                "-of",
                "json",
            ])
            .arg(file)
            .output()?;
        ensure!(out.status.success(), "Invalid export");
        Ok(serde_json::from_slice::<serde_json::Value>(&out.stdout)?["streams"][0].clone())
    }
    #[test]
    fn invalid_ranges_and_unknown_filters_fail() {
        let mut r = recipe();
        r.start = 4.;
        assert!(r.filters().is_err());
        r.start = 0.;
        r.filter = "Unknown".into();
        assert!(r.filters().is_err());
    }
    #[test]
    #[ignore = "requires FFmpeg, ffprobe and DRAMA_FIXTURES"]
    fn export_matrix() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let files = fixtures()?;
        let cancel = AtomicBool::new(false);
        let mut r = recipe();
        r.merge = true;
        r.start = 0.5;
        r.reverse = true;
        r.speed = 1.25;
        let output = process(&files, dir.path(), &r, None, &cancel, |_| {})?;
        let stats = probe(&output[0])?;
        assert_eq!(stats["codec_name"], "pcm_s24le");
        assert_eq!(stats["sample_rate"], "48000");
        assert_eq!(stats["channels"], 2);
        assert!((stats["duration"].as_str().unwrap().parse::<f64>()? - 4.).abs() < 0.1);
        let repeat = process(&files, dir.path(), &r, None, &cancel, |_| {})?;
        assert_ne!(output, repeat);
        r.merge = false;
        r.bits = 16;
        r.rate = 44100;
        r.channels = 1;
        let batch = process(&files, dir.path(), &r, None, &cancel, |_| {})?;
        assert_eq!(batch.len(), 2);
        assert_eq!(probe(&batch[0])?["channels"], 1);
        for (format, codec, bits, filter, space, environment, distance) in [
            ("flac", "flac", 24, "Telephone", "Room", "Office", "Near"),
            ("mp3", "mp3", 16, "Radio", "Hall", "Traffic", "Medium"),
            ("m4a", "aac", 16, "Underwater", "Cave", "Café", "Far"),
            ("ogg", "vorbis", 16, "Robot", "Forest", "Crowd", "Medium"),
            ("wav", "pcm_f32le", 32, "None", "None", "None", "Near"),
        ] {
            r.format = format.into();
            r.bits = bits;
            r.filter = filter.into();
            r.space = space.into();
            r.environment = environment.into();
            r.distance = distance.into();
            r.noise = "fft".into();
            r.gate = true;
            r.echo = true;
            r.repair = true;
            r.silence = true;
            r.limit = true;
            r.normalize = true;
            r.compressor = true;
            r.bass = 2;
            r.mid = 3;
            r.treble = -1;
            r.distortion = true;
            r.pan = 15;
            r.width = 120;
            r.channels = 2;
            r.delay = 100;
            r.reverb = 45;
            let file = dir.path().join(format!("matrix.{format}"));
            render(&output[0], &file, &r, &cancel).with_context(|| format.to_string())?;
            let stats = probe(&file)?;
            assert_eq!(stats["codec_name"], codec);
            assert_eq!(stats["sample_rate"], "44100");
            if format == "flac" {
                assert_eq!(stats["bits_per_raw_sample"], "24");
            }
        }
        Ok(())
    }
    #[test]
    #[ignore = "requires HTDemucs, DeepFilterNet2, audio.cpp and DRAMA_FIXTURES"]
    fn cleanup_models() -> Result<()> {
        let root = PathBuf::from(std::env::var("TOOLS_MODELS")?);
        for (asset, _) in PACKAGES {
            moss::verify(&root.join(asset.0), asset)?;
        }
        let models = Models {
            root,
            runtime: speech::runtime_copy(Path::new(&std::env::var("DRAMA_RUNTIME")?))?,
        };
        let dest = tempfile::tempdir()?;
        let mut r = recipe();
        let files = fixtures()?;
        let cancel = AtomicBool::new(false);
        r.stem = "all".into();
        let outputs = process(&files[..1], dest.path(), &r, Some(&models), &cancel, |_| {})?;
        assert_eq!(outputs.len(), 4);
        for file in outputs {
            assert_eq!(probe(&file)?["codec_name"], "pcm_s24le");
        }
        r.stem = "dialogue".into();
        r.noise = "deep".into();
        let dialogue = process(&files[..1], dest.path(), &r, Some(&models), &cancel, |_| {})?;
        let bytes = fs::read(&dialogue[0])?;
        assert!(bytes.len() > 800000 && bytes[1024..].iter().any(|&b| b != 0));
        Ok(())
    }
}
