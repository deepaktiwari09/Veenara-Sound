# Audio Agent Studio

Windows 11 x64 desktop application. [Scope and releases](SOW.md) · [Changelog](CHANGELOG.md)

## Speech Studio

1. In **Models → Drama-3 → Use existing model**, select the 17.05 GB Drama-3 V2 Q2_K experts / Q8 backbone GGUF and the Windows Vulkan audio.cpp 0.9.4 folder containing `audiocpp_cli.exe`, its DLLs and LICENSE. Reconnect older path-only registrations. You need FFmpeg on PATH, a compatible Vulkan device 0 and 20 GiB available RAM. See the model's Fish Audio Community License.
2. Write a script. New paragraphs introduce a 350 ms gap. Insert `[pause:500]` after text for an explicit pause in milliseconds (maximum 5000). Enter case-sensitive dictionary substitutions as `term = spoken form`, one per line. Normalization standardizes Unicode, spacing and quotes.
3. Language guides sentence splitting, not translation or accent. Expression tags are experimental. Seeds control sampling, not speaker identity. The adapter uses invented voices with eight CPU expert layers and Vulkan. Named voices and cloning are not supported here.
4. Each narration can contain 64 segments of up to 180 characters each. Long sentences split at word boundaries. **Batch** makes each line a separate recording. Choose up to four takes per line, 16 recordings and 128 segments total. Jobs run serially. Cancellation or failure preserves completed recordings.
5. Preview or export a history item. **Retake** regenerates only the chosen segment with the next seed and saves a new version. **Edit script** restores the source and settings. SQLite stores mono 44.1 kHz PCM16 after speed and gain processing.

Optional tests: set `DRAMA_MODEL` and `DRAMA_RUNTIME` to the GGUF and runtime folder, and `DRAMA_FIXTURES` to a directory with existing `01_neutral.wav` and `02_happy.wav`. Run `cargo test --manifest-path src-tauri/Cargo.toml --release speech:: -- --include-ignored` to verify the package, history and export without running inference.

## Sound Effects

1. Connect the **full** MOSS installation or use managed setup. The playground needs both weights and the pinned Vulkan runtime. Allow at least 12 GiB of **available system RAM** before loading.
2. Open **Sound Effects**. Describe one sound or enable **Batch** for one prompt per line. Set 1–30 seconds, 1–150 solver steps and guidance from 1 to 12. More steps take longer. Leave the seed blank for random variations, or specify the first seed; subsequent variations increment it.
3. Generate up to four variations per prompt, with 32 total queued takes. One job runs at a time. Each verifies weights, starts a temporary local server and releases it after generation. Navigate freely, but keep the app open until the queue finishes. Closing cancels active generation and discards pending jobs.
4. Select a saved take or assign two to A and B. Play from the waveform or the audio controls. **Edit** recalls the recipe; **Regenerate** runs one take with its saved seed. The library is shared across workspaces. Audio, settings, favorites and tags persist in `studio.sqlite`.
5. Optional fades or loop blending apply to the current preview and export only. Loop blending shortens the clip by 100 ms and replaces fades. WAV is mono PCM16 at 48 kHz. MP3 export requires FFmpeg with libmp3lame on PATH. Select a destination in the native save dialog.

## Run from source

Use Node.js 24+, Rust MSVC, Visual Studio C++ build tools with a Windows SDK, and Edge WebView2. If your normal Rust toolchain is GNU, set `$env:RUSTUP_TOOLCHAIN` to the installed MSVC toolchain for this terminal first.

```powershell
npm ci
npm run tauri -- dev
```

`npm run build` checks TypeScript and builds frontend assets. Start through Tauri for native commands. Run `cargo test --manifest-path src-tauri/Cargo.toml --release` for offline tests. Set `MOSS_ROOT` to an installation root with `models/`, `runtime/` and `vulkan.zip` for optional tests. Append `local_weights -- --ignored` to verify weights and startup, or `managed_lifecycle -- --ignored` to exercise an isolated copy, HTTPS resume, repair and removal (allow 8 GB temporary space).

Build Windows installers with `npm run tauri -- build`. Find the MSI and NSIS setup EXE under `src-tauri/target/release/bundle`. Development builds are unsigned. Weights and inference runtimes are not bundled.

## Workspace and Model Hub

- Create a project under Documents → Audio Agent Studio, or choose another existing workspace in Settings. The app creates a new folder and stores project notes, paths and preferences in `studio.sqlite` under local app data (`io.github.deepaktiwari09.audioagentstudio`). Save notes before closing. Audio preview uses a selected file for this session; it does not copy or import it.
- Settings → Manage models → Scan folder searches the selected tree to three levels for MOSS pairs and Drama-named GGUF candidates. Review the path and select Connect. Direct entry also works. MOSS accepts an installation root with `models/` and `runtime/` or just a directory with both [BF16 GGUF files](https://huggingface.co/ilintar/moss-soundeffect-gguf). Select the full installation for runtime tests. Drama-3 requires both the GGUF and runtime folder.
- **Download & setup** retrieves both weights and [OpenMOSS v0.3.0 Vulkan](https://github.com/pwilkin/openmoss/releases/tag/v0.3.0) to a new `moss-v2` directory under local app data or your chosen storage folder. Allow 8 GB free. Pause and resume retain partial files. Repair reuses valid files. Disconnect forgets registration. Uninstall targets recognized files in Studio-created packages only. Older unmarked installs are treated as external.
- **Verify** hashes both weights and, when present, the server and five DLLs. The startup check runs `--help` in an isolated temporary folder. **Test generation** is separate: it loads the verified model on localhost and saves a three-second doorbell WAV under local app data. **Check for updates** compares upstream metadata to the pinned catalog; new versions require review before installation.
- Hardware reports CPU features, graphics and VRAM when available, system driver DLLs, RAM, model drive space and FFmpeg PATH detection. Driver presence is not a GPU inference test.

## Verification and limitations

For the optional export test, set `MOSS_WAV` to a three-second 48 kHz mono PCM16 MOSS output and run `cargo test --manifest-path src-tauri/Cargo.toml --release export_existing_take -- --ignored`. This checks original preservation, fades, loop length and full FFmpeg decode of both export formats.

Clean-machine installation, cold downloads, low-space recovery and other GPU configurations still need validation. Automatic upgrades, alternative runtimes and additional model adapters are future work.
