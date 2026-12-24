# Audio Agent Studio

Windows 11 x64 desktop alpha. [Scope and releases](SOW.md).

## Run from source

Use Node.js 24+, Rust MSVC, Visual Studio C++ build tools with a Windows SDK, and Edge WebView2. If your normal Rust toolchain is GNU, set `$env:RUSTUP_TOOLCHAIN` to the installed MSVC toolchain for this terminal first.

```powershell
npm ci
npm run tauri -- dev
```

`npm run build` checks TypeScript and builds frontend assets. Start through Tauri for native commands. Run `cargo test --manifest-path src-tauri/Cargo.toml --release` for offline tests. To include the optional read-only integration check, set `MOSS_ROOT` to an existing installation folder and append `-- --include-ignored`.

Build Windows installers with `npm run tauri -- build`. Find the MSI and NSIS setup EXE under `src-tauri/target/release/bundle`. Development builds are unsigned. Weights and inference runtimes are not bundled.

## Alpha workflow

- Create a project under Documents → Audio Agent Studio, or choose another existing workspace in Settings. The app creates a new folder and stores project notes, paths and preferences in `studio.sqlite` under local app data (`io.github.deepaktiwari09.audioagentstudio`). Save notes before closing. Audio preview uses a selected file for this session; it does not copy or import it.
- Settings → Manage models → MOSS → Use existing model accepts either the installation root with a `models` subfolder or the folder containing both [BF16 GGUF files](https://huggingface.co/ilintar/moss-soundeffect-gguf). Both digests must match. This verifies weights, not runtime compatibility.
- **Download & setup** retrieves those two files and [OpenMOSS v0.3.0 Vulkan](https://github.com/pwilkin/openmoss/releases/tag/v0.3.0) to the local app data directory. Allow at least 8 GB free. Resume by choosing the same action. Disconnect forgets registration and preserves files. Drama-3 accepts a GGUF path and checks its header only.
- Hardware shows CPU, graphics names, RAM, model drive space and FFmpeg PATH detection. No inference or automatic model downloads on launch.

## Phase 1 release checks still required

Exercise clean install, upgrades, restart and uninstall in a clean Windows environment. Verify network interruption, recovery, low disk space and runtime integrity on a fresh managed installation. Model updates, repair, managed removal, full hardware probing, automatic discovery and test inference remain roadmap work.
