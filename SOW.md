# Audio Agent Studio — Statement of Work

Owner: [deepaktiwari09](https://github.com/deepaktiwari09/Audio-Agent-Studio) · Target: Windows 11 x64 · First build: v0.1.0-alpha.1 · Stable target: v1.0.0

## Product and architecture

Build a local-first desktop workspace for AI speech, sound design, editing and agent automation. Use the ElevenLabs workspace as the interaction reference: compact grouped navigation, spacious creative canvas, contextual controls, history and persistent player. Use original Audio Agent Studio branding and assets. Show supported controls only. Roadmap entries are planned deliverables, not claims of model parity or release status.

| Layer | Technology |
|---|---|
| Desktop, interface | Tauri 2, React, TypeScript, Vite, Tailwind CSS, Radix UI, Zustand |
| Native and storage | Rust, Cargo, SQLite with migrations, user-selectable workspace |
| Audio | FFmpeg, WaveSurfer.js, source-preserving edits |
| Integration | Typed IPC, agent adapters, MCP and JSON-RPC |
| Distribution | GitHub Actions, GitHub Releases, MSI and NSIS, signed Tauri Updater |

## Phase 1 · Application foundation

### v0.1.0 — Foundation

- Initialize desktop shell, navigation and routing, collapsible sidebar, light/dark themes, home dashboard, global audio player and settings.
- Implement SQLite migrations, project directories, local workspace selection, typed native commands, error handling and logs.
- Build MSI and NSIS packages in Windows CI.
- Acceptance: clean install, launch, create a project, change settings, play local audio, restart and confirm project and preferences survive.

### v0.2.0 — Model Hub

Never bundle model weights with installers. Settings → Models lists available and installed packages, search, filters, sizes, licenses, runtime and hardware requirements. Model acquisition is explicit. Support:

1. **Download & Setup**: choose compatible runtime, dependencies, precision and storage location; show progress, pause/resume, check size and SHA-256, stage and install, run health checks and offer test generation.
2. **Use Existing Model**: browse or enter a path. Scan only approved folders. Detect, validate, connect without copying and disconnect without modifying external files.
3. **Maintenance**: verify, update, repair, manage storage, uninstall only application-owned packages. Preserve existing working versions and projects on failures. Downloads and updates are independent of app updates.
4. **Hardware**: identify CPU, GPU/vendor, dedicated VRAM, available RAM and disk. Probe Vulkan, CUDA, ROCm and CPU fallback per adapter; distinguish detection from tested compatibility. Recommend settings.

Initial catalog: MOSS-SoundEffect v2 (0.3), Drama-3 (0.4), voice design (0.5), Seed-VC (0.6), DeepFilterNet and Demucs (0.7), Whisper.cpp and diarization (0.8), translation (0.11), local LLM (0.12). Validate licenses and target hardware before enabling any package.

Acceptance: on a clean machine install a supported package; interrupt and resume; reject corrupt files; reconnect offline; verify external paths and disconnect without deleting; confirm recovery and uninstall behavior.

## Phase 2 · Core audio generation

### v0.3.0 — Sound Effects

MOSS prompt editor, duration, steps, guidance, negative prompt, random/fixed seeds, variations, batch queue, cancel, waveform, A/B, loop preparation, fades, WAV/MP3, history, favorites, regenerate, library and tags. Categories: cinematic, nature, animals, human actions, household, vehicles, weapons, impacts, technology, sci-fi, horror, transitions, cartoon, ambience and custom. Gate: generate, audition, save and organize real local clips.

### v0.4.0 — Speech Studio

Drama-3 speech, voice/language choice, Hindi and Hinglish evaluation, emotion and expression, speed, gain, pauses, pronunciation, normalization, paragraphs, sentence regeneration, long-form narration, multiple takes, history, waveform, batch and export.

### v0.5.0 — Voice Lab

My Voices, authorized upload and microphone references, trimming and quality checks, instant cloning, description-based design, audition and comparison, tags, folders, presets, import/export, aliases and authorization records. Character profiles store language, personality, voice, delivery, speed and reference.

### v0.6.0 — Voice Changer

Recording, audio/video import, extraction, target and reference selection, performance and emotion preservation, pitch, cleanup, A/B, Actor Mode and batch conversion. Accent, melody and cadence depend on backend validation.

## Phase 3 · Professional tools

### v0.7.0 — Audio Tools

Isolation, denoising, vocal/dialogue separation, echo and silence reduction, normalization, limiting and repair. Filter, space, distance, environment, dynamics, EQ, stereo, pan, delay, distortion and reverb presets. Format, sample rate and bit depth conversion; trim, merge, reverse, stretch and batch.

### v0.8.0 — Transcription

Whisper.cpp audio/video transcription, language detection, multilingual ASR, speaker identification and rename, word timestamps, editing, forced alignment, search/replace, timed subtitles and SRT/VTT/TXT/JSON export.

## Phase 4 · Creative production

### v0.9.0 — Dialogue Studio

Screenplays with scenes, automatic speaker detection, assigned characters, emotions, line-level generation and retakes, voice consistency review, timing, sound cues and scene previews. Import/export scripts and scene audio. Convert dialogue and SFX directions into editable jobs and clips.

### v0.10.0 — Audio Editor

Multitrack waveform timeline with reference video, narration, character, SFX, ambience, imported music and subtitle tracks. Drag/drop, zoom, pan, snapping, trim, split, merge, duplicate, fades, crossfades, mute/solo, volume and pan automation, markers, undo/redo, autosave, snapshots, stems and mix export.

### v0.11.0 — Dubbing Studio

Video import, audio extraction, background separation, speaker-aware transcription, translation, voice assignment, duration matching, segment edits, retakes, background remix, subtitle sync, multiple languages, dubbed video and individual track exports.

## Phase 5 · Agent automation

### v0.12.0 — Agent Intelligence

MCP server and client, JSON-RPC, local LLM adapters, OpenCode, discovery, job progress, project context, permissions and activity history. Proposed `audio.*` methods:

```
list_models get_system_status install_model
generate_speech generate_dialogue generate_sound_effect convert_voice
isolate_voice transcribe align_transcript list_voices create_voice_profile
create_project open_project add_track add_clip update_clip apply_effect export_mix
list_jobs get_job_status cancel_job
```

Gate: turn an approved screenplay into an editable project and export separate WAVs using assigned voices and effects.

### v0.13.0 — Workflow Studio

Node editor, templates, conditions, batch input, presets, dependencies, recovery, checkpoints, JSON interchange and agent-built workflows. Example: import → cast → dialogue → SFX → normalize → arrange → export.

## Phase 6 · Production ecosystem

- **v0.14.0 Production Suite:** audiobooks, podcasts, YouTube, Shorts/Reels, documentary, animation, advertising and game audio, imported music/stems, chapters, templates, bulk jobs and export presets.
- **v0.15.0 Integration Hub:** Resolve, Blender, ComfyUI, OpenCode, local REST, MCP management, external adapters, CSV, JSON, timeline interchange, WAV stems and plugins.
- **v0.16.0 Performance:** GPU selection, RAM/VRAM budgets, unloading and switching, serialized GPU jobs, CPU fallback, caching, duplicate detection, background processing, recovery, database maintenance and benchmarks.

## Phase 7 · Public release

- **v0.17.0-beta:** integrated testing on AMD, NVIDIA and CPU-only configurations; clean install, offline, large projects, model management, accessibility and feedback.
- **v0.18.0-rc.1:** freeze features, address bugs, verify installers, upgrades and migrations, prepare application signing, sign updates, finish docs, license notices and release notes.
- **v1.0.0 Stable:** published Windows installers, independent application and model updates, verified compatibility catalog, local projects, MCP, documentation and GitHub release.

## Navigation at maturity

- Home; Playground: Speech, Dialogue, Voice Changer, Sound Effects, Speech to Text, Voice Isolator.
- Voices: My Voices, Library, Cloning, Design, Characters. Products: Studio, Dialogue Studio, Dubbing, Audiobooks, Podcasts, Transcripts, Subtitles.
- Audio Tools: Editor, Effects, Cleanup, Stem Separation, Converter. Automation: Agent, Workflows, Batch, Queue.
- Library: Projects, Audio Assets, History, Favorites. Settings: General, Models, Hardware, Storage, Audio Devices, Agent Connections, MCP Server, Integrations, Updates, About.

## Release policy

Milestones M1–M7 correspond to phases above. `main` for stable releases, `develop` for integration, `feature/*`, `fix/*`, `release/*`, `hotfix/*` for scoped work. Use SemVer: `v0.3.0-alpha.1` → `alpha.2` → `beta.1` → `rc.1` → `v0.3.0` → `v0.3.1` as needed. Require passing checks and documented acceptance evidence before promotion. Publish x64 setup EXE, en-US MSI, `checksums.sha256`, `latest.json`, signatures and `CHANGELOG.md`. Keep user projects, private audio, weights, local paths and secrets outside Git and packages.
