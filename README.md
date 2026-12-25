# Veenara Sound by OpenSchooler

Existing workspaces, model registrations and voice profiles keep their original paths. New profiles default to Documents → Veenara Sound unless a legacy Audio Agent Studio workspace exists. The MCP server retains its original machine name for older clients.

Windows 11 x64 desktop application. [Scope and releases](SOW.md) · [Changelog](CHANGELOG.md)

Press **Ctrl+K** to find a tool by task (for example, `subtitles`, `voiceover` or `noise`). Press Enter to open the first result or Escape to return. The sidebar groups creation, editing, production and system tools. In **Models**, choose a task to filter the local setup options.

## Integration Hub

### Resolve, Blender and Studio project exchange

Choose a saved Audio Editor timeline, select a Resolve frame rate and click **Export package**. Each export creates a new `Interchange/Studio-*` folder in the workspace. Transfer the whole folder: it contains original media (including any reference video), the editable timeline and stereo 48 kHz PCM16 WAV stems. Each populated track renders from time zero through the timeline end, including muted tracks. Track processing is baked into the stems; overloaded stems are peak-limited individually.

- **DaVinci Resolve:** Import `Resolve.fcpxml` as a timeline. It references absolute WAV paths; relink those files if you move the folder. The sequence is rounded up to a whole frame at 24, 25, 30, 50 or 60 fps.
- **Blender:** Open `Blender.py` in the Text Editor and run it from the package folder. It adds sequencer sound strips above existing channels at scene start, applies mute/solo choices, extends the scene if needed and imports timeline markers using the scene frame rate.
- **Studio:** Select `project.json` and all adjacent `.media` files together under **Import Studio project**. Studio creates independent media and project IDs while preserving clip edits, track automation, markers, captions and reference video. Only the latest saved timeline is included, without snapshot history.

### CSV batches

Import a UTF-8 CSV (up to 1 MiB and 32 rows) to create a saved Workflow Studio preset. Choose the workflow template before importing. Use `name,script` or `name,script,takes`. Quote multiline fields and escape embedded quotes by doubling them. An empty takes field requests generation; otherwise supply one space-separated library ID per cue in script order, with `0` for a new take.

```csv
name,script,takes
"Opening, platform","MAYA: Is that our train?
[SFX: Station bell]",0 0
```

### Local REST API

Turn on **Allow MCP, JSON-RPC and REST clients**, then **Start REST**. Use the displayed `http://127.0.0.1:<port>/v1` base URL and session bearer token with a local non-browser client. REST starts off each launch. Stopping the service or disabling local clients revokes the token. Requests with an Origin header are rejected. Bodies are limited to 1 MiB.

| Method and path | Result |
| --- | --- |
| `GET /tools` | Studio tool schemas |
| `POST /jobs` | `{"method":"audio.list_models","args":{}}` → HTTP 202 with a pending job ID |
| `GET /jobs` or `GET /jobs/{id}` | External job history or current status and result |
| `DELETE /jobs/{id}` | Request cancellation |

```powershell
$headers = @{ Authorization = "Bearer $env:STUDIO_TOKEN" }
$job = Invoke-RestMethod "$env:STUDIO_URL/jobs" -Method Post -Headers $headers -ContentType application/json -Body '{"method":"audio.list_models","args":{}}'
# Approve the job in Agent before checking the result.
Invoke-RestMethod "$env:STUDIO_URL/jobs/$($job.job)" -Headers $headers
```

### Connector plugins

Choose a built-in driver, edit the local endpoint and request, and save a named profile. Profiles persist in the local WebView, including the input. **Plugin manifest** shows the portable JSON. Imported manifests start disabled; review and enable them before sending. Plugins are declarative profiles for the supported drivers, with no executable extension code. Example:

```json
{"version":1,"name":"Local assistant","driver":"ollama","endpoint":"http://127.0.0.1:11434/api/chat","model":"your-model","input":"Summarize this scene.","enabled":false}
```

- `ollama` and `openai`: select a locally served model by name and send a prompt.
- `mcp`: list tools on a local Streamable HTTP MCP server, enter a tool name in `model` and supply a JSON argument object as the input string. The server must support JSON replies and protocol 2025-11-25.
- `comfy`: paste an API-format graph from ComfyUI, queue it at `http://127.0.0.1:8188/prompt`, then check `/history/{prompt_id}`. Execution and output files stay with ComfyUI.

These outbound requests go directly to the selected local service. The Agent approval queue applies to inbound Studio jobs. See [OpenCode and JSON-RPC](#opencode-and-json-rpc) for stdio setup.

## Production Suite

Choose an audiobook, podcast, YouTube narration, Shorts/Reels, documentary, animation, advertisement or game audio template. Each sets initial speaker roles, spacing and an export preset. Shorts and ads show timing warnings at 60 and 30 seconds respectively.

1. Name the project. Add chapters manually, import UTF-8 prose with `#` headings and blank lines between paragraphs, or import a screenplay with `SCENE 01`, `NAME: dialogue` and `[SFX: prompt]`. Move chapters up or down to set export order. Use **Save project** to keep drafts.
2. Assign voices across chapters before linking library takes. Changing a voice clears that speaker's take links. **Build all** generates missing takes serially and saves progress after each take and timeline. After stopping, reopen the project and build again to continue. Blank cues with no linked recording are skipped.
3. Import your own music or stems (browser-decodable audio, up to 160 MiB per file). Tracks start at zero; music defaults to 25% volume. Preview the mix or open the chapter in Audio Editor to trim, automate and arrange tracks. Rebuilding a changed script replaces arranged cues, including copies sharing their source. Imported tracks remain. Detaching a timeline or deleting a project leaves the editor project and library takes available.
4. Export to a new folder under `Production exports` in your workspace. M4B combines the chapters in order with embedded titles. MP3, M4A, FLAC and stereo 48 kHz PCM16 WAV produce numbered files per chapter. WAV stems isolate each populated track, including muted tracks. Encoded formats require FFmpeg.

Each project supports 128 chapters, each with up to 128 cues, 16 tracks and five minutes of audio. Split longer sections before building.

## Workflow Studio

1. Start with **Screenplay to mix & stems**, **Dialogue mix** or **Effects reel**. Edit the screenplay using `NAME (emotion): text`, `SCENE 01` and `[SFX: prompt]`. Add batch items or replace the batch with UTF-8 TXT/Markdown files. Give each input a timeline title. Limits: 32 items, 128 cues per item, 16 tracks and five minutes per timeline.
2. Choose voices in **Shared settings**. Names match across the batch. **Link existing takes** uses Speech Studio and Sound Effects library IDs instead of generating those cues. Editing screenplay text clears that input's links. Unlinked lines use Drama-3; unlinked SFX use MOSS. Use the full template for mixed content: the dialogue and effects templates only process their respective cue types.
3. Select a node to edit **Wait for** dependencies or its **Run** condition. Drag a grip, use arrow keys or click the direction buttons. Layout does not determine execution order. Add a node after the selection or remove one to reconnect its neighbors. Each stage can appear once. Studio rejects cycles and missing prerequisites. Conditional branches can run only for dialogue, effects or multiple characters. Skipped nodes settle their dependencies; arrangement uses available takes.
4. **Run one step** executes the next pending node. **Run batch** runs serially. Studio checkpoints each completed node, take, normalization measurement and output file in SQLite. **Stop** or fix a missing model, then reopen the saved preset and **Resume batch**. Editing one input resets that item's progress; changing the graph or shared settings resets all progress. **Run from start** creates fresh outputs. Completed audio and timelines remain available.
5. Peak normalization sets editable clip gain up to 200%. Arrangement creates a project in **Audio Editor**, with scene markers and a snapshot. Mix and populated stem exports are stereo 48 kHz PCM16 WAV in `Workflow exports/Workflow-<id>/Item-<number>` under the workspace. Existing files are preserved.
6. **Save preset** stores the graph, settings and batch. **Save copy** starts with no checkpoints. JSON exports contain the v1 definition, including scripts and local library IDs, without checkpoint state or media. Import a JSON file up to 1 MiB and check local assignments before running.

Agents can submit `audio.create_workflow` with `title`, `template` (`full`, `dialogue` or `effects`), `screenplay`, `cast` and `takes`, or supply `title` and a `definition` string containing a complete exported graph. Approval saves a preset for review; start it from Workflow Studio.

## Agent Intelligence

Open **Agent** for local requests, connection settings, pending approvals and recent activity. Select a tool, inspect its input schema, edit the JSON and choose **Queue for review**. Review the arguments and select **Approve** or **Reject**. One job runs at a time. Generation uses the same local models as the desktop studios. Completed cues remain in the Audio Editor if a later cue fails. Use **Mark interrupted** for a job left running after a crash.

### OpenCode and JSON-RPC

Launch Studio once to initialize the database. **Agent → OpenCode configuration** shows the actual executable path. Merge the displayed server into `mcp.servers` in your OpenCode V2 configuration, or use the CLI from the repository:

```powershell
opencode mcp add studio --global -- "C:\Projects\Veenara\Veenara-Sound\src-tauri\target\release\veenara-sound.exe" --mcp
opencode mcp list
```

With project-local configuration, run `opencode mcp list` in the folder containing `opencode.json`. On OpenCode v2.5.1 the first call can report an empty list while the service initializes. Run it again on the same service and check for `studio connected`. Repeated `--standalone` invocations start new private servers instead. The desktop access toggle controls job submission separately from MCP discovery.

The executable uses newline-delimited JSON-RPC 2.0 on stdio (`--mcp` or `--json-rpc`, 256 KiB per request). Classic MCP 2025-11-25 supports `initialize`, `ping`, `tools/list` and `tools/call`. Discovery works while access is off. Enable **Allow local MCP, JSON-RPC and REST clients** to accept requests. All enabled local clients share the external queue, results and cancellation rights; use trusted clients only. Studio-only requests are private to the desktop. Requests and results are stored locally in SQLite. Disabling access blocks further client calls; cancel an active job separately.

Direct JSON-RPC example (one line per request):

```json
{"jsonrpc":"2.0","id":1,"method":"audio.generate_dialogue","params":{"title":"Station","screenplay":"MAYA: Are we late?\n[SFX: Station bell]\nDEV: Just in time.","cast":{"MAYA":1,"DEV":2},"stems":true}}
```

Replace voice IDs with those from `audio.list_voices`, or omit `cast` for seeded voices. Optional `takes` supplies one library ID per cue, in order (speech for lines, effects for SFX, `0` to generate). Approval builds a new timeline with a lane per speaker, SFX, scene markers and a snapshot. Limit: 128 cues, 16 tracks, five minutes. **Audio Editor** opens the saved timeline. Exports go to `Agent exports/Job-<id>` in the selected workspace as time-aligned 48 kHz stereo WAVs. `audio.export_mix` exports a mix by default or populated stems with `stems:true`.

### Unattended MCP operation (0.15.1)

Keep the desktop running. Under **Agent → Connections**, allow local clients, then select **Automatically run new MCP jobs until Studio closes**. This trusts **all** local stdio MCP clients with model runtimes, local files, project changes, deletions and loopback connectors. **Include microphone recordings** is a separate opt-in; Windows microphone permissions still apply. Closing Studio or disabling client access clears automatic mode. Older requests, REST submissions and direct `audio.*` JSON-RPC requests still need manual approval. Use MCP `tools/call` for automatic execution.

`tools/list` describes 106 tools. `audio.list_jobs`, `audio.get_job_status` and `audio.cancel_job` operate directly. Other tools return a job ID. Poll `audio.get_job_status` with `{"job":1,"wait":10}` using the returned ID until `done`, `failed` or `canceled`. Read `result` before starting dependent jobs. For progress notifications supply `_meta.progressToken` in `tools/call` params and `wait` up to 30 seconds. Up to 32 jobs can wait; only one runs at a time. Cancellation is cooperative, not rollback.

Start with `audio.defaults` for input examples and `audio.snapshot` for paths and settings. The following names all use the `audio.` prefix:

| Task | Calls in order |
| --- | --- |
| Models and projects | `get_system_status`, `discover`, `connect_drama` or `setup_*`, `manage`, `save_project`, `preference` |
| Speech and effects | `narrate` with `{"script":{"source":"Hello","speed":1.1}}`, `generate`, or `generate_batch`; then `speech_history` / `library`, `preview_media`, `speech_export` / `export_audio` |
| Voices | `microphones`, `select_microphone`, `record_clip` or `import_clips`, `voice_save`, `convert_clips`, `clip_export`. Reference profiles require a transcript and authorization record. |
| Audio Tools | `process_audio` with absolute `paths` and `recipe` overrides from `defaults` |
| Subtitles and dubbing | `transcribe`, `transcript_open`, `transcript_save`, `transcript_export`; or `dub_import`, `dub_build` with `target` and `generate:true`, `dub_open`, `dub_save`, `dub_export` |
| Dialogue | `save_screenplay`, `scene_build` (zero-based scene and optional retake index), `dialogue_export` |
| Timeline | `create_project`, `timeline_import` or `add_clip`, `edit_clip`, `import_captions`, `timeline_open`, `timeline_save`, `export_mix`. Times use ms, gain is 0–200%. Edit the complete document for automation, markers and track changes. |
| Workflows | `create_workflow` or `hub_csv`, `workflow_open`, `workflow_run` (resumes by default; `single:true` steps, `restart:true` resets checkpoints) |
| Productions | `production_create`, `production_open`, `production_save`, `production_import`, `production_build`, `production_export`. Use the latest revision on save. Mark changed chapters stale and clear affected take IDs to regenerate. |
| Integrations | `hub_export`, `hub_import`, `connectors`, `agent_connect`, `hub_server`. REST tokens stay in the desktop. |

File exports that normally open a save dialog use `Agent exports/Job-<id>` inside the workspace. Production, Workflow and Integration Hub exports use their own workspace folders. Use the returned paths. Models and FFmpeg must be available for operations that need them. MCP operates on saved data; save desktop drafts before editing their documents externally.

### Local connections

**Local LLM & external MCP client** accepts HTTP on `127.0.0.1` only, without credentials, redirects or proxies. Ollama `/api/chat` and OpenAI-compatible `/v1/chat/completions` receive the instruction and tool catalog and return a proposal for review. Supply your own running server and model ID. The external MCP client discovers and calls tools on JSON-response Streamable HTTP servers using MCP 2025-11-25. **Call external tool** sends the entered arguments directly. Streaming SSE, OAuth and remote hosts are not supported.

## Dubbing Studio

1. Install FFmpeg with `ffprobe.exe` alongside it on PATH. The build needs `rubberband` for timing, `libx264` and AAC for video, and `mov_text` for subtitles. Set up Whisper in **Transcription**, optionally adding Nemotron to detect speakers. Import MP4, MOV, MKV, WebM or AVI up to five minutes. Studio stores the first audio track and transcript locally. Keep the video at the same path, unchanged, for preview and MP4 export.
2. Choose a target and **Create version**. Each language starts from the original cues and has independent edits, voice links and mix settings. Correct speaker names, edit times in milliseconds, and split cues at their midpoint. Check both halves after splitting. Cues must be ordered and non-overlapping.
3. Type translations or use **Local models** to download and verify [HY-MT1.5](https://huggingface.co/tencent/HY-MT1.5-1.8B-GGUF) and llama.cpp CPU (1.16 GB). To connect an existing folder, provide `HY-MT1.5-1.8B-Q4_K_M.gguf` and `llama-b13689-bin-win-cpu-x64.zip`. **Translate missing** processes up to 256 blank cues per batch, up to 500 source characters each. **Retranslate** replaces one translation. Targets: English, Hindi, Spanish, French, German, Italian, Portuguese, Japanese, Korean, Russian and Arabic.
4. Assign Voice Lab profiles and **Apply voice to speaker**, then generate missing takes with Drama-3 or link Speech Studio recordings. English and Hindi use explicit presets; other languages use Auto. Check pronunciation and identity before export. **Regenerate** replaces just that link. **Play fitted** stretches speech to its interval without changing pitch. Use cues at least 50 ms long and within ⅛–8× the take length. Shorten or rewrite lines for natural pacing.
5. **Separate background** uses HTDemucs from Audio Tools. Select the separated bed, original sound (includes speech), or voice only. Adjust background gain and **Preview dub**. **Export to folder** writes an H.264/AAC MP4 with selectable subtitles, translated SRT, stereo mix, extracted audio, separated background or full-duration mono WAVs for up to 16 speakers. WAVs use 44.1 kHz PCM16. Existing files get unique suffixes.
6. **Save changes** before closing. Deleting a dubbing project removes its versions and extracted audio, leaving the source video and speech library intact.

## Audio Editor

1. Open **Audio Editor** and name the timeline. Select a track, click the ruler to position the playhead, then use **Audio** to import local recordings or music, or **Library take** to insert speech and sound effects. Six starter tracks are provided; add or rename tracks as needed (up to 16). Each timeline is limited to five minutes. Audio decoding uses WebView2; convert unsupported sources to WAV in Audio Tools.
2. **Reference** loads a muted MP4 or WebM. **SRT / VTT** replaces the editable subtitle lane (up to 1,000 cues). The reference and subtitles follow the playhead and set the minimum mix duration. They are for monitoring and are not embedded in WAV exports.
3. Drag clips horizontally or between tracks. Drag side edges to trim and upper handles to fade. **Snap** uses the 100 ms grid, playhead, markers and other clip boundaries. Use the scrollbar or Alt-drag empty space to pan. Arrow keys move a focused clip by 100 ms or one track; Shift+Left/Right nudges by 1 ms. **Select clip** reaches overlapping clips.
4. **Clip** offers exact times, split at playhead, duplicate, gain and fades. **Crossfade next** moves the following clip on that lane to create the specified overlap. **Merge next** renders the pair into one clip including gaps, overlap and clip-level edits. Track controls and automation remain editable. **Track** sets starting volume and pan. **Automation** adds points at the playhead, with linear transitions between values.
5. **Export mix** honors mute and solo. **Track → Export stem** isolates the selected track regardless of mute/solo. Both export full-length, time-aligned stereo 48 kHz PCM16 WAVs. If a render exceeds full scale, both channels are attenuated together and Studio reports the change. Leave headroom if stems need to sum to the original mix.
6. Wait for **Autosaved** before closing. Open a saved timeline from the top menu. Undo/redo covers 50 edits in the current session. **Snapshots** stores named versions locally; restoring one is undoable. Audio and video imports (up to 160 MiB per file) are copied into SQLite. Removing a clip keeps the media for revisions. Deleting the timeline removes its snapshots and media copies, leaving source files and library takes intact.

Run `node --test tests/*.test.mjs` with Node 24+ for timeline, WAV, workflow and production checks. The Rust suite covers snapshot persistence and project cleanup.

## Dialogue Studio

1. Choose **Dialogue Studio → Try example**, paste a script in **Screenplay editor**, or import a UTF-8 TXT/Markdown file (up to 1 MB). **Build scenes** recognizes numbered scene headings, speaker names, optional emotions, dialogue on the same or following lines, and sound directions:

   ```text
   SCENE 01 — NIGHT
   [SFX: Heavy rain]
   RAHUL (whispering): Tumne kuch suna?
   AMAN (scared):
   Bhai, yahan koi hai!
   ```

2. Assign Voice Lab profiles in **Cast**. Speaker names are matched across scenes without regard to case. The voice check flags missing or shared profiles, profiles without reference audio and linked takes with a different voice ID. This checks assignments, not acoustic similarity. A seed alone cannot lock identity. Drama-3 supports neutral, happy, sad, excited and whispering. Scared uses whispering at 1.12× profile speed; unknown directions use neutral.
3. Connect Drama-3 for dialogue and MOSS for effects, or link existing speech and sound library takes. **Generate pending** runs the current scene in order and saves after each successful cue. **Regenerate** replaces one link with a new take; the previous take stays in its library. Changing text, emotion, voice or requested effect length marks the affected clips for review. Rebuilding preserves unchanged cues in matching scenes, in occurrence order.
4. Use **Gap** for silence or negative values for overlap (±30 seconds). **Overlay** leaves the playback cursor in place, e.g. for rain under dialogue. Gain and timing edits do not require regeneration. Preview the complete scene, then export mono 44.1 kHz WAV or MP3. Overloads are attenuated across the mix. Limits: 100 scenes, 128 cues per scene, ten minutes of mixed audio per scene. FFmpeg handles effect resampling and MP3 encoding.
5. **Save changes** stores the screenplay, assignments, timing and take links locally in SQLite. **Export TXT** saves readable screenplay directions only. Deleting a screenplay leaves library takes intact.

For the mixer integration test, set `DRAMA_FIXTURES` and `MOSS_WAV` as below and run `cargo test --release --manifest-path src-tauri/Cargo.toml dialogue:: -- --include-ignored`.

## Transcription

1. Open **Transcription → Download / verify**. The CPU package (582 MB) contains [Whisper.cpp v1.9.2](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.2) (`whisper-bin-x64.zip`) and [Large v3 Turbo Q5](https://huggingface.co/ggerganov/whisper.cpp) (`ggml-large-v3-turbo-q5_0.bin`). FFmpeg must be on PATH.
2. For speaker detection and forced alignment, include the optional 1.25 GB package and select the verified audio.cpp 0.9.4 Windows Vulkan runtime used by Audio Tools. This adds [Nemotron](https://huggingface.co/audio-cpp/Nemotron-3-Diarization-GGUF) (`nemotron-3-diarization-q8_0.gguf`) and [Qwen3](https://huggingface.co/audio-cpp/audio.cpp-gguf/tree/main/Qwen3-ForcedAligner-0.6B-GGUF) (`qwen3-forced-aligner-0.6b-q8_0.gguf`). **Connect package folder** accepts the same files together, including the unexpanded ZIP. The app checks pinned sizes and SHA-256 hashes.
3. Choose an audio or video file up to one hour long. Studio reads the first audio track. Choose a language or let Whisper detect it. **Identify speakers** groups voices by turn (up to eight labels per recording). Review and rename labels, particularly when voices overlap.
4. The initial transcript is saved locally. Keep the source at its original path for playback and alignment. Edit subtitle text, adjust non-overlapping times in seconds, or use case-sensitive **Find → Replace all**. Text or timing changes clear the affected cue's word estimates. **Align words** recalculates timings for cues up to 30 seconds and 500 characters in English, Chinese, Cantonese, French, German, Italian, Japanese, Korean, Portuguese, Russian or Spanish. Other languages, including Hindi, support manual timing.
5. **Save changes** before closing. Export SRT or VTT for subtitles, TXT for reading, or JSON for the source path, language, cues and word times in milliseconds. Deleting a transcript removes its SQLite entry only.

Run `cargo test --release --manifest-path src-tauri/Cargo.toml transcript:: -- --include-ignored --test-threads=1` with `ASR_ROOT` pointing to the four files, `DRAMA_RUNTIME` and `DRAMA_FIXTURES` as below.

## Audio Tools

1. Open **Audio Tools → Add files**. Choose up to 16 local audio or video files. Studio uses the first audio stream. Select a source to see its waveform; **Preview edits** processes up to 20 seconds starting at the trim point. Compare with **Original**. A preview uses one source and, for four-stem jobs, the vocal stem.
2. **Cleanup** offers FFT noise reduction, click/clipping repair, quiet-tail gating, silence shortening and loudness normalization. To isolate vocals, extract dialogue or split vocals, drums, bass and other, use **Set up AI cleanup**. Select the same verified Windows Vulkan audio.cpp 0.9.4 runtime folder used for speech. Download/verify both weights (71.3 MB), or connect a folder with [htdemucs-q8_0.gguf](https://huggingface.co/audio-cpp/audio.cpp-gguf/tree/11e3c47bb075d56ca5ecce2a71efd10a912188a9/HTDemucs-GGUF) and [deepfilternet2.safetensors](https://github.com/0xShug0/audio.cpp/tree/f7ac446fb75e594a6913c846bea6c85b637f6ac0/assets/framework/audio_utilities/deepfilternet2). The weights stay outside the installer.
3. HTDemucs uses Vulkan at 44.1 kHz. Dialogue mode filters the vocal stem; it does not distinguish individual speakers. DeepFilterNet2 processes speech on CPU at 48 kHz in mono and applies only to vocals when exporting all four stems. Echo reduction attenuates quiet tails, not overlapping room reflections.
4. **Effects** includes filter, space, distance and environment presets using EQ, dynamics and reflections, plus distortion, delay and reverb. **Mix** includes three-band EQ, stereo pan/width, compression, gating and limiting. **Edit** applies a common trim to each file before merging, then can reverse or change playback speed without shifting pitch.
5. Choose separate exports or reorder and merge the list. Limits after trimming are 15 minutes per job, or 5 minutes for AI processing. Choose a destination folder; new names get numeric suffixes on collision. Completed files remain if a batch is canceled. Export WAV (16/24-bit PCM or 32-bit float), FLAC (16/24-bit), MP3, M4A/AAC or OGG/Vorbis. Select mono or stereo and 16–48 kHz, plus 96 kHz for WAV/FLAC. FFmpeg with the selected filters and encoders must be on PATH.

Integration checks require FFmpeg, ffprobe, `DRAMA_FIXTURES` and `DRAMA_RUNTIME` (below), and `TOOLS_MODELS` pointing to both cleanup weights. Run `cargo test --release --manifest-path src-tauri/Cargo.toml tools:: -- --include-ignored --test-threads=1`.

## Voice Changer

1. Open **Voice Changer**. Import up to 16 audio or video files (1–30 seconds each, first audio stream), or record 3–30 seconds with the same input selector as Voice Lab. Studio keeps a mono 44.1 kHz PCM16 copy in SQLite. FFmpeg is required.
2. For pitch shift (±12 semitones, requires FFmpeg with `rubberband`) or input noise reduction (`afftdn`), choose **Original**. For speech-to-speech conversion, create a Voice Lab profile with reference audio, then select it under **Target voice**. Delivery-only presets have no reference signal.
3. Expand **Seed-VC v2**. Choose the pinned audio.cpp 0.9.4 Windows Vulkan runtime folder if not already set. Connect an existing [Seed-VC MLX Q8_0 GGUF](https://huggingface.co/audio-cpp/audio.cpp-gguf/tree/11e3c47bb075d56ca5ecce2a71efd10a912188a9/SeedVC-MLX-GGUF) or download/resume the 3.12 GB file under the app's local `seed-vc` directory. Studio verifies SHA-256 before use. See the [upstream model card and license](https://huggingface.co/Plachta/Seed-VC). Weights and runtime are separate from the installers.
4. Check the sources to convert. **Actor Mode** favors intelligibility over similarity, preserves formants during pitch adjustment, and pads or trims to the original sample count. It cannot guarantee identical pronunciation, accent, cadence or emotion. Compare the original and result before exporting.
5. Conversion runs one clip at a time. Cancel stops the batch and keeps finished takes. Select a result to compare A/B or save WAV/MP3. **Reuse** restores its settings and selects its source. Remove derived takes before deleting an original.

Optional integration checks: set `DRAMA_FIXTURES` as below, `DRAMA_RUNTIME` to the pinned runtime directory and `SEED_MODEL` to the GGUF. Run `cargo test --release --manifest-path src-tauri/Cargo.toml changer:: -- --include-ignored`. The tests use an existing speech fixture for video extraction, pitch, denoising, duration and cancellation checks, then convert speech with Seed-VC on Vulkan (`SEED_BACKEND=cpu` to test CPU).

## Voice Lab

Under **Create or import → Recording device**, choose Windows default or a specific microphone. If names are hidden, select **Allow microphone access** to list inputs without recording. The choice is remembered on this device. Reconnect a missing input or select another before recording.

- Open **Voice Lab → Create or import**. Save a character as a delivery preset, or add a reference for Drama-3 cloning. **Apply description** recognizes English cues such as “fast, excited” or “calm, soft” and sets editable speed, volume and expression. The pinned runtime supports TTS and cloning, not text-to-identity design.
- Choose a browser-decodable audio file (3–120 seconds, up to 32 MiB) or record up to 30 seconds with microphone access. Trim to 3–20 seconds. Check the trimmed player, peak, RMS and clipping count, then enter the exact transcript and authorization record. Studio saves a local mono 44.1 kHz copy without changing the source.
- Filter by folder, tag or character. Select a project to set aliases for its cast. Clear an alias by saving a blank value. **Use in speech** applies the selected settings to the current script. **Compare voices** generates two separate previews using the same text; each is saved in speech history. Cloning runs on demand without training a model.
- **Duplicate & edit** saves a separate profile. Deleting a voice removes its reference and aliases. Existing narration audio remains playable but retakes require the original profile. **Export JSON** includes any reference audio, transcript and authorization in an unencrypted `aas-voice-1` file. Import through **Create or import** and enter a fresh authorization record. Project aliases stay local.
- Voice Lab adds tables to the existing schema 3 database. Run `cargo test --release --manifest-path src-tauri/Cargo.toml voices:: -- --include-ignored` with `DRAMA_FIXTURES` set as below to check alias isolation and reference preparation.

## Speech Studio

1. In **Models → Drama-3 → Use existing model**, select the 17.05 GB Drama-3 V2 Q2_K experts / Q8 backbone GGUF and the Windows Vulkan audio.cpp 0.9.4 folder containing `audiocpp_cli.exe`, its DLLs and LICENSE. Reconnect older path-only registrations. You need FFmpeg on PATH, a compatible Vulkan device 0 and 20 GiB available RAM. See the model's Fish Audio Community License.
2. Write a script. New paragraphs introduce a 350 ms gap. Insert `[pause:500]` after text for an explicit pause in milliseconds (maximum 5000). Enter case-sensitive dictionary substitutions as `term = spoken form`, one per line. Normalization standardizes Unicode, spacing and quotes.
3. Select an invented voice, delivery preset or reference profile. Language guides sentence splitting, not translation or accent. Expression tags are experimental. Seeds control sampling, not speaker identity. The adapter uses eight CPU expert layers and Vulkan.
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

- Create a project under Documents → Veenara Sound, or choose another existing workspace in Settings. The app creates a new folder and stores project notes, paths and preferences in `studio.sqlite` under local app data (`io.github.deepaktiwari09.audioagentstudio`). Save notes before closing. Audio preview uses a selected file for this session; it does not copy or import it.
- Settings → Manage models → Scan folder searches the selected tree to three levels for MOSS pairs and Drama-named GGUF candidates. Review the path and select Connect. Direct entry also works. MOSS accepts an installation root with `models/` and `runtime/` or just a directory with both [BF16 GGUF files](https://huggingface.co/ilintar/moss-soundeffect-gguf). Select the full installation for runtime tests. Drama-3 requires both the GGUF and runtime folder.
- **Download & setup** retrieves both weights and [OpenMOSS v0.3.0 Vulkan](https://github.com/pwilkin/openmoss/releases/tag/v0.3.0) to a new `moss-v2` directory under local app data or your chosen storage folder. Allow 8 GB free. Pause and resume retain partial files. Repair reuses valid files. Disconnect forgets registration. Uninstall targets recognized files in Studio-created packages only. Older unmarked installs are treated as external.
- **Verify** hashes both weights and, when present, the server and five DLLs. The startup check runs `--help` in an isolated temporary folder. **Test generation** is separate: it loads the verified model on localhost and saves a three-second doorbell WAV under local app data. **Check for updates** compares upstream metadata to the pinned catalog; new versions require review before installation.
- Hardware reports CPU features, graphics and VRAM when available, system driver DLLs, RAM, model drive space and FFmpeg PATH detection. Driver presence is not a GPU inference test.

## Verification and limitations

For the optional export test, set `MOSS_WAV` to a three-second 48 kHz mono PCM16 MOSS output and run `cargo test --manifest-path src-tauri/Cargo.toml --release export_existing_take -- --ignored`. This checks original preservation, fades, loop length and full FFmpeg decode of both export formats.

Clean-machine installation, cold downloads, low-space recovery and other GPU configurations still need validation. Automatic upgrades, alternative runtimes and additional model adapters are future work.
