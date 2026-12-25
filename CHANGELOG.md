# Veenara Sound

## 0.16.0 — Veenara Sound by OpenSchooler

- Audio Agent Studio is now Veenara Sound. Windows shortcuts, window titles and the executable use the new name.
- Existing workspace settings, database identifiers and model markers are retained. New workspaces default to `Documents\Veenara Sound` when no legacy workspace exists.
- Update external MCP launch commands to `veenara-sound.exe --mcp`. The server keeps its existing protocol name for older clients.
- Windows x64: choose one installer, EXE or MSI. Close the old application first and keep existing application data. Installers are unsigned; clean-machine upgrades have not been tested.

## 0.15.1 — MCP studio control

- Expanded discovery from 23 to 106 tools, including Workflow Studio execution, production builds, dubbing, clip editing, media libraries, device selection, model configuration and integration exchange.
- Added session-only automatic execution for new MCP requests, with a separate recording permission. Manual review remains the default.
- Agent exports use workspace destinations instead of blocking desktop file dialogs.

## 0.15.0 — Integration Hub and studio navigation

- Find tools by task with Ctrl+K, browse grouped navigation, search projects and filter models by use case.
- Start with common controls in Speech Studio, Sound Effects and Voice Changer. Advanced settings are available on demand.
- Switch between focused sections in Workflow Studio, Agent and Integration Hub. Choose production templates directly and follow numbered audio processing steps.

- Exchange editable Studio projects with original media and export aligned WAV stems, Resolve FCPXML and a Blender sequencer importer.
- Import CSV batches as reviewable workflows and manage local connector profiles for ComfyUI, MCP, Ollama and OpenAI-compatible services.
- Generate OpenCode V2 configuration and manage an opt-in, session-authenticated local REST API backed by the Agent approval queue.
- Verified OpenCode v2.5.1 CLI discovery with the generated project configuration and all 23 tools through the official MCP SDK.

## 0.14.0 — Production Suite

- Start from eight production templates, import prose or screenplays, and reorder chapters and cues.
- Build chapters in bulk with shared casting, saved take links and editable Audio Editor timelines.
- Mix imported music and stems and export chaptered M4B, MP3, AAC, FLAC, WAV masters or isolated WAV tracks.

## 0.13.0 — Workflow Studio

- Build visual screenplay, dialogue and sound-effect workflows with conditional stages, dependency checks and batch inputs.
- Save reusable presets, exchange workflow JSON and review agent-created workflows before running.
- Resume from local checkpoints, arrange editable timelines and export normalized mixes and stems.

## 0.12.0 — Agent Intelligence

- Expose 22 tools over local stdio MCP and JSON-RPC, with OpenCode V2 configuration and an opt-in client queue.
- Review jobs, track progress, cancel requests and inspect results in the Agent workspace.
- Turn screenplays into editable Audio Editor timelines with assigned voices, effects, linked takes and WAV stems.
- Connect local Ollama and OpenAI-compatible model servers or discover and call a local HTTP MCP server.

## 0.11.0 — Dubbing Studio

- Import video, transcribe the first audio track, detect speakers and separate background audio locally.
- Add verified HY-MT translation for 11 targets, independent language versions, split and retime controls, speaker assignments, and individual Drama-3 retakes.
- Preview duration-matched dialogue over the original picture. Export subtitled MP4, SRT, audio mixes and isolated speaker tracks.

## 0.10.0 — Audio Editor

- Add a multitrack waveform timeline with clip dragging, snapping, trim, split, merge, duplicate, fades, crossfades and markers.
- Preview synchronized reference video and editable SRT/WebVTT captions. Automate track volume and pan, audition with mute and solo, and export stereo WAV stems or a final mix.
- Autosave timeline edits and imported media locally. Restore named snapshots and undo or redo recent edits.

## 0.9.0 — Dialogue Studio

- Import, edit and save multi-scene screenplays with automatic cast detection, Voice Lab assignments and voice consistency checks.
- Queue individual lines and sound cues, regenerate a take or reuse an existing speech or effect clip.
- Arrange clips with gaps, overlaps, overlays and gain controls. Preview scenes and export WAV, MP3 or screenplay TXT.

## 0.8.0 — Transcription

- Transcribe local audio and video with Whisper.cpp, automatic language detection and estimated word timestamps.
- Optionally label speaker turns with Nemotron and align edited subtitles with Qwen3 in 11 languages.
- Review cues, rename speakers, find and replace text, adjust subtitle timing and save edits in SQLite. Export SRT, WebVTT, TXT or JSON.

## 0.7.0 — Audio Tools

- Add HTDemucs four-stem separation, dialogue extraction and DeepFilterNet2 speech cleanup with verified, separately installed weights.
- Preview original and processed audio. Apply repair, noise and silence reduction, normalization, EQ, stereo positioning, dynamics and creative presets.
- Trim, reverse, stretch, merge or batch up to 16 inputs. Export WAV, FLAC, MP3, M4A or OGG with configurable rates and channel count. Preserve existing files on name collisions.

## 0.6.0 — Voice Changer

- Convert existing speech with Seed-VC v2 and Voice Lab references. Connect external Q8_0 weights or download and verify a local copy.
- Import audio or the first audio stream from video, or use the shared recording-device selector. Batch up to 16 clips of 1–30 seconds each.
- Add input denoising, pitch shift and Actor Mode. Compare the original and converted take, reuse settings, and export WAV or MP3.
- Store originals and converted audio separately in the existing local database.

## 0.5.1 — Recording devices

- Choose a Voice Lab recording input or follow the Windows default. The app remembers your choice locally, updates the list on device changes and blocks recording when a specific saved input is unavailable.

## 0.5.0 — Voice Lab

- Create character profiles, organize them by folder and tags, and assign project-specific aliases.
- Import or record references, trim and inspect levels, and store transcripts and authorization records alongside the selected audio.
- Apply delivery presets in Speech Studio, route references to Drama-3 cloning, and compare two profiles on a shared script.
- Import and export portable JSON profiles. Existing speech history and sound effects remain available.

## 0.4.0 — Speech Studio

- Connect and verify external Drama-3 V2 Q2_K/Q8 weights and audio.cpp 0.9.4 Vulkan.
- Narrate paragraphs, batch individual lines, add pauses and pronunciation substitutions, and adjust expression, speed and volume.
- Preview waveforms, export WAV/MP3 and save a new take by regenerating one segment while retaining the others.
- Schema 3 adds speech history and audio segments. Back up `studio.sqlite` with the application closed before upgrading. Earlier builds reject schema 3.

## 0.3.0 — Sound Effects

- Generate MOSS-SoundEffect v2 clips locally with adjustable duration, steps, guidance, negative prompts, seeds and up to four variations.
- Queue up to 32 takes, cancel active or waiting jobs and retry failures. The queue runs across tabs during the current session.
- Browse SQLite history by category, tags, seed, prompt and favorite status. Edit recipes or rerun them unchanged.
- Compare takes with WaveSurfer previews, apply temporary fades or a 100 ms loop blend, and export WAV or MP3. Edits leave the original recording intact.
- Database schema 2 adds the audio library. Back up `studio.sqlite` with the app closed before upgrading; older versions cannot open schema 2.

## 0.2.0-alpha.1 — Model Hub

- Discover local MOSS and Drama-3 files in a chosen directory. Review candidates before connecting.
- Choose download storage and inspect space usage. Pause and resume verified MOSS downloads, repair damaged package files, or remove managed files independently of external registrations.
- Check upstream revisions, verify the pinned OpenMOSS runtime and optionally request a local generation test.
- Inspect CPU features, GPU vendor, dedicated memory, driver libraries and memory availability.
- Existing unmarked installations remain user-managed. No model weights are bundled.

## 0.1.0-alpha.1 — Foundation

Initial Windows shell, SQLite projects and preferences, audio preview, model registration, Windows CI and MSI/NSIS packaging.
