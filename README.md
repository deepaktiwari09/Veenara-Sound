# Audio Agent Studio

Windows 11 x64 desktop alpha. [Scope and releases](SOW.md).

## Run from source

Use Node.js 24+, Rust MSVC, Visual Studio C++ build tools with a Windows SDK, and Edge WebView2. If your normal Rust toolchain is GNU, set `$env:RUSTUP_TOOLCHAIN` to the installed MSVC toolchain for this terminal first.

```powershell
npm ci
npm run tauri -- dev
```

`npm run build` checks TypeScript and builds frontend assets. Start through Tauri for native commands. Run `cargo test --manifest-path src-tauri/Cargo.toml --release` for offline tests. Set `MOSS_ROOT` to an installation root with `models/`, `runtime/` and `vulkan.zip` for optional tests. Append `local_weights -- --ignored` to verify weights and startup, or `managed_lifecycle -- --ignored` to exercise an isolated copy, HTTPS resume, repair and removal (allow 8 GB temporary space).

Build Windows installers with `npm run tauri -- build`. Find the MSI and NSIS setup EXE under `src-tauri/target/release/bundle`. Development builds are unsigned. Weights and inference runtimes are not bundled.

## Alpha workflow

- Create a project under Documents → Audio Agent Studio, or choose another existing workspace in Settings. The app creates a new folder and stores project notes, paths and preferences in `studio.sqlite` under local app data (`io.github.deepaktiwari09.audioagentstudio`). Save notes before closing. Audio preview uses a selected file for this session; it does not copy or import it.
- Settings → Manage models → Scan folder searches the selected tree to three levels for MOSS pairs and Drama-named GGUF candidates. Review the path and select Connect. Direct entry also works. MOSS accepts an installation root with `models/` and `runtime/` or just a directory with both [BF16 GGUF files](https://huggingface.co/ilintar/moss-soundeffect-gguf). Select the full installation for runtime tests. Drama-3 registration checks the GGUF header only.
- **Download & setup** retrieves both weights and [OpenMOSS v0.3.0 Vulkan](https://github.com/pwilkin/openmoss/releases/tag/v0.3.0) to a new `moss-v2` directory under local app data or your chosen storage folder. Allow 8 GB free. Pause and resume retain partial files. Repair reuses valid files. Disconnect forgets registration. Uninstall targets recognized files in Studio-created packages only. Older unmarked installs are treated as external.
- **Verify** hashes both weights and, when present, the server and five DLLs. The startup check runs `--help` in an isolated temporary folder. **Test generation** is separate: it loads the verified model on localhost and saves a three-second doorbell WAV under local app data. **Check for updates** compares upstream metadata to the pinned catalog; new versions require review before installation.
- Hardware reports CPU features, graphics and VRAM when available, system driver DLLs, RAM, model drive space and FFmpeg PATH detection. Driver presence is not a GPU inference test.

## Phase 1 release checks still required

Exercise clean install, upgrades and uninstall in a fresh Windows environment. Validate full cold downloads, low-space recovery, end-to-end GPU generation and further hardware configurations. Automatic version upgrades, alternative runtimes and additional model adapters are not in this alpha.
