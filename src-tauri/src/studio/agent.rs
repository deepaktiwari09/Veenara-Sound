use super::*;
use anyhow::{bail, Context};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Read, Write},
    time::Duration,
};

const PROTOCOL: &str = "2025-11-25";
const LIMIT: u64 = 262144;
// A trailing ? marks optional parameters. One catalog drives discovery, validation and the desktop.
const CATALOG:&[(&str,&str,&str)]=&[
 ("list_models","List configured model families.",""),
 ("get_system_status","Read local hardware and timeline IDs and titles.",""),
 ("install_model","Download a verified managed model: moss, whisper, translation, tools or seed. Tools and seed require a configured runtime.","model:s"),
 ("generate_speech","Create a speech library take with an optional Voice Lab ID.","text:s voice:i?"),
 ("generate_dialogue","Build an editable Audio Editor project from NAME: line and [SFX: prompt] rows. Cast maps names to voice IDs. Optional takes are ordered library IDs (0 generates). stems=true exports separate WAVs.","title:s screenplay:s cast:o? takes:a? stems:b?"),
 ("generate_sound_effect","Create a sound effect library take.","prompt:s seconds:i?"),
 ("convert_voice","Convert a Voice Changer clip with a Voice Lab reference.","clip:i voice:i pitch:i?"),
 ("isolate_voice","Extract vocals to the workspace.","path:s"),
 ("transcribe","Transcribe a local file. Optional ISO language code and speaker detection.","path:s language:s? speakers:b?"),
 ("align_transcript","Align and save one zero-based transcript cue.","id:i index:i"),
 ("list_voices","List Voice Lab names and IDs.",""),
 ("create_voice_profile","Create a delivery profile without reference audio.","name:s style:s?"),
 ("create_project","Create an empty editable audio timeline.","title:s"),
 ("open_project","Return timeline context, tracks and clips by project UUID.","project:s"),
 ("add_track","Append a named audio track.","project:s name:s"),
 ("add_clip","Insert a speech or effect library take at start in milliseconds.","project:s track:s kind:s take:i start:i"),
 ("update_clip","Set clip start (ms), gain (percent) or track UUID.","project:s clip:s start:i? gain:i? track:s?"),
 ("apply_effect","Process a local file with normalize, reverse, compressor or denoise into the workspace.","path:s effect:s"),
 ("export_mix","Write a stereo WAV mix or separate stems into the workspace.","project:s stems:b?"),
 ("create_workflow","Save an editable Workflow Studio preset without running it. Choose full, dialogue or effects. Optional definition is a complete v1 workflow JSON string, overriding the template.","title:s template:s? screenplay:s? cast:o? takes:a? definition:s?"),
 ("list_jobs","List recent external jobs.",""),
 ("get_job_status","Read job result. wait optionally watches progress for up to 30 seconds.","job:i wait:i?"),
 ("cancel_job","Cancel a pending or running job.","job:i"),
 ("snapshot","Read workspace, project notes, preferences, model paths and storage.",""),
 ("preference","Set theme (dark/light), compact (true/false string) or workspace (absolute folder).","key:s value:s"),
 ("save_project","Create a workspace project without notes, or update an existing project's notes.","workspace:s name:s notes:t?"),
 ("discover","Find installed models within a folder.","folder:s"),
 ("set_storage","Change managed model storage.","folder:s"),
 ("manage","Managed MOSS action: verify, test, updates or remove.","action:s"),
 ("disconnect","Disconnect moss or drama without deleting external files.","model:s"),
 ("setup_moss","Connect an existing MOSS installation.","path:s"),
 ("connect_drama","Connect Drama weights and runtime folder.","model:s runtime:s"),
 ("setup_seed","Connect Seed-VC runtime and optional weights.","runtime:s model:s?"),
 ("setup_tools","Connect cleanup runtime and optional models folder.","runtime:s folder:s?"),
 ("setup_asr","Configure Whisper folder and optional speaker runtime.","folder:s? runtime:s?"),
 ("setup_translation","Configure translation package.","folder:s?"),
 ("defaults","Get editable examples for recipes, profiles, timelines, workflows, productions and connectors.",""),
 ("speech_history","List speech takes with scripts and line seeds.",""),
 ("narrate","Generate with script (source, voice, style, speed, volume, dictionary, normalize, language, optional lines). Optional retry {id,index} replaces one line.","script:j seed:i? retry:j?"),
 ("speech_export","Export a speech take into Agent exports.","id:i mp3:b?"),
 ("library","List sound effects and metadata.",""),
 ("annotate","Set effect tags or favorite.","id:i tags:t? favorite:b?"),
 ("generate","Generate an effect with settings: prompt, negative_prompt, seconds, steps, cfg_scale, seed, category.","settings:j tags:t?"),
 ("export_audio","Export an effect with optional fx {fade_in,fade_out,crossfade}.","id:i fx:j? mp3:b?"),
 ("voice_list","List full voice profiles and project aliases.","project:t?"),
 ("voice_save","Create a voice from profile and optional file, existing voice reference or clip ID. Trim with start/end ms to 3–20s. Reference requires authorization and transcript. Use package for Voice Lab JSON import.","profile:j? path:s? clip:i? voice:i? start:i? end:i? package:s?"),
 ("voice_alias","Assign an alias, or clear with empty alias.","id:i project:s alias:t"),
 ("voice_export","Export a portable Voice Lab JSON file.","id:i"),
 ("voice_delete","Delete voice by ID.","id:i"),
 ("microphones","List devices and remembered recording input.",""),
 ("select_microphone","Remember a device ID or empty string for default.","device:t"),
 ("record_clip","Record 1–30 seconds into Voice Changer using remembered or specified input.","seconds:i device:t?"),
 ("changer_state","List Voice Changer clips and model status.",""),
 ("import_clips","Import up to 16 local audio or video paths.","paths:p"),
 ("convert_clips","Convert clip IDs with options voice, pitch, clean, actor, steps, backend.","ids:a options:j"),
 ("clip_remove","Remove a Voice Changer clip.","id:i"),
 ("clip_export","Export a Voice Changer clip.","id:i mp3:b?"),
 ("process_audio","Process files with any Audio Tools recipe overrides, including merge, trim, stem, noise, EQ and format.","paths:p recipe:j?"),
 ("transcript_list","List saved transcripts.",""),
 ("transcript_open","Read transcript and cues.","id:i"),
 ("transcript_save","Replace cues from transcript_open after editing.","id:i cues:l"),
 ("transcript_export","Export transcript by extension, e.g. srt, vtt, txt.","id:i ext:s"),
 ("transcript_delete","Delete transcript.","id:i"),
 ("screenplays","List screenplays.",""),
 ("open_screenplay","Open screenplay scenes and cast.","id:s"),
 ("save_screenplay","Save an edited screenplay document or parse a new title and screenplay.","document:j? title:s? screenplay:s? cast:o?"),
 ("delete_screenplay","Delete screenplay.","id:s"),
 ("scene_build","Generate missing or changed takes for a zero-based scene, or regenerate one cue by zero-based index. Saves after each cue.","id:s scene:i index:i?"),
 ("dialogue_export","Export scene cues with take, sfx, gap, overlay, gain or plain text script.","clips:l? scene:i? script:s? mp3:b?"),
 ("timeline_list","List timelines or revision history of a project.","project:s?"),
 ("timeline_open","Read timeline or a saved revision.","id:s revision:i?"),
 ("timeline_save","Save complete edited timeline including clip trims, fades, automation, markers, video and captions. Optional revision label.","document:j revision:s?"),
 ("timeline_import","Import a local media file onto a track at start ms or attach as video.","project:s path:s track:s? start:i? video:b?"),
 ("timeline_delete","Delete timeline and revisions.","id:s"),
 ("edit_clip","Edit a clip by UUID. Actions: split (at), trim (start,end), fade (inside,outside), crossfade (other,ms), duplicate (start), delete. Times in milliseconds.","project:s clip:s action:s at:i? start:i? end:i? inside:i? outside:i? other:s? ms:i?"),
 ("import_captions","Replace captions from SRT or WebVTT text.","project:s text:s"),
 ("generate_batch","Generate up to 32 takes in order. Each row has script and optional seed (narrate), or settings and optional tags (generate).","rows:l"),
 ("dub_list","List dubbing projects.",""),
 ("dub_import","Import and transcribe a video.","path:s language:s? speakers:b?"),
 ("dub_open","Read original lines and versions.","id:i"),
 ("dub_save","Save edited versions including timing, background and voices.","id:i versions:l"),
 ("dub_separate","Separate dialogue and background.","id:i"),
 ("translate_dialogue","Translate strings into a target language code.","lines:p target:s"),
 ("dub_build","Create or resume a language version. Translate missing text, optionally generate missing takes. Cast maps speakers to voice IDs.","id:i target:s cast:o? generate:b?"),
 ("dub_export","Export video, mix, tracks, original, background or subtitles using a saved version.","id:i target:s kind:s"),
 ("workflow_list","List workflow presets.",""),
 ("workflow_open","Read definition, revision and checkpoints.","id:i"),
 ("workflow_save","Replace a workflow definition and reset checkpoints.","id:i revision:i definition:j"),
 ("workflow_run","Resume a saved workflow. Set restart or single for one step.","id:i restart:b? single:b?"),
 ("workflow_delete","Delete a preset at the specified revision.","id:i revision:i"),
 ("workflow_export","Export a preset to JSON.","id:i"),
 ("production_list","List productions.",""),
 ("production_open","Read production document and revision.","id:i"),
 ("production_create","Create from category and optional prose with # chapter headings.","category:s title:s text:s?"),
 ("production_save","Save edited chapters, cast, cues and export format at revision.","id:i revision:i document:j"),
 ("production_import","Import audio tracks into zero-based chapter.","id:i chapter:i paths:p music:b?"),
 ("production_build","Build one zero-based chapter or all chapters.","id:i chapter:i?"),
 ("production_export","Render all chapters in selected production format.","id:i"),
 ("production_delete","Delete a production at revision.","id:i revision:i"),
 ("hub_csv","Save CSV text as workflow. Template: full, effects, dialogue.","text:s title:s template:s?"),
 ("hub_export","Export Resolve, Blender, portable project and stems.","project:s fps:i?"),
 ("hub_import","Restore project.json and all .media paths as a new timeline.","paths:p"),
 ("hub_server","Start, stop or check status of loopback REST. Returns URL only; token stays in Integration Hub.","action:s"),
 ("connectors","List profiles, save a profile or remove by name.","profile:j? remove:s?"),
 ("agent_connect","Call a loopback adapter: comfy, comfy-history, tools/list, tools/call, ollama or openai.","endpoint:s kind:s payload:j? prompt:s?"),
 ("preview_media","Play a speech, effect, clip, voice, scene, timeline, file or dub preview on the desktop. Use stop to halt.","kind:s id:i? project:s? path:s? clips:l? fx:j? recipe:j? start:i? target:s? mode:s? index:i?"),
];
pub(super) fn catalog() -> Vec<Value> {
    CATALOG.iter().map(|(name,description,fields)|{
 let mut props=json!({});let mut required=vec![];
 for field in fields.split_whitespace(){
 let (key,t)=field.split_once(':').unwrap();
 if !t.ends_with('?'){required.push(key)}
 props[key]=match t.trim_end_matches('?'){
 "i"=>json!({"type":"integer"}),"b"=>json!({"type":"boolean"}),
 "j"=>json!({"type":"object"}),"l"=>json!({"type":"array","items":{"type":"object"}}),
 "p"=>json!({"type":"array","items":{"type":"string","minLength":1},"minItems":1}),
 "t"=>json!({"type":"string"}),
 "a"=>json!({"type":"array","items":{"type":"integer","minimum":0}}),
 "o"=>json!({"type":"object","additionalProperties":{"type":"integer","minimum":1}}),
 _=>json!({"type":"string","minLength":1})};
 }
 json!({"name":format!("audio.{name}"),"description":description,"inputSchema":{"type":"object","properties":props,"required":required,"additionalProperties":false}})
 }).collect()
}
fn validate(method: &str, args: &Value) -> Result<()> {
    let tool = catalog()
        .into_iter()
        .find(|t| t["name"] == method)
        .context("Unknown audio tool")?;
    let schema = &tool["inputSchema"];
    let map = args.as_object().context("Use named arguments")?;
    ensure!(
        args.to_string().len() <= LIMIT as usize,
        "Request too large"
    );
    for name in schema["required"].as_array().unwrap() {
        ensure!(map.contains_key(name.as_str().unwrap()), "Missing {name}");
    }
    for (k, v) in map {
        let field = &schema["properties"][k];
        let ok = match field["type"].as_str() {
            Some("integer") => v
                .as_i64()
                .is_some_and(|x| x.unsigned_abs() <= 9007199254740991),
            Some("boolean") => v.is_boolean(),
            Some("object") if field.get("additionalProperties").is_none() => v.is_object(),
            Some("object") => v
                .as_object()
                .is_some_and(|o| o.values().all(|n| n.as_u64().is_some_and(|id| id > 0))),
            Some("array") => v
                .as_array()
                .is_some_and(|a| match field["items"]["type"].as_str() {
                    Some("string") => {
                        !a.is_empty()
                            && a.iter()
                                .all(|s| s.as_str().is_some_and(|s| !s.trim().is_empty()))
                    }
                    Some("object") => a.iter().all(Value::is_object),
                    _ => a.iter().all(Value::is_u64),
                }),
            Some("string") => v
                .as_str()
                .is_some_and(|s| field.get("minLength").is_none() || !s.trim().is_empty()),
            _ => false,
        };
        ensure!(ok, "Invalid argument: {k}");
    }
    Ok(())
}
pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_jobs(
 id INTEGER PRIMARY KEY AUTOINCREMENT, external INTEGER NOT NULL, method TEXT NOT NULL,
 args TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',progress INTEGER NOT NULL DEFAULT 0,
 result TEXT NOT NULL DEFAULT 'null',updated INTEGER NOT NULL DEFAULT(unixepoch()));",
    )?;
    Ok(())
}
pub(super) fn enabled(db: &Connection) -> Result<bool> {
    Ok(get(db, "agent_enabled")?.as_deref() == Some("1"))
}
fn jobs(db: &Connection, external: bool, id: Option<i64>) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT id,external,method,args,status,progress,result,updated FROM agent_jobs
 WHERE (?1=0 OR external<>0) AND (?2 IS NULL OR id=?2)
 ORDER BY status IN ('running','canceling') DESC,status='pending' DESC,id DESC LIMIT 50",
    )?;
    let mut rows = stmt.query(params![external, id])?;
    let mut result = vec![];
    while let Some(r) = rows.next()? {
        let mut job = json!({"id":r.get::<_,i64>(0)?,"external":r.get::<_,bool>(1)?,"method":r.get::<_,String>(2)?,"status":r.get::<_,String>(4)?,"progress":r.get::<_,i64>(5)?,"updated":r.get::<_,i64>(7)?});
        if !external {
            job["mcp"] = json!(r.get::<_, i64>(1)? == 2);
            job["args"] = serde_json::from_str(&r.get::<_, String>(3)?)?;
        }
        if !external || id.is_some() {
            job["result"] = serde_json::from_str(&r.get::<_, String>(6)?)?;
        }
        result.push(job);
    }
    Ok(result)
}
fn submit(db: &Connection, external: bool, method: &str, args: &Value) -> Result<Value> {
    enqueue(db, i64::from(external), method, args)
}
// 0 desktop, 1 REST/direct JSON-RPC, 2 MCP tools/call.
fn enqueue(db: &Connection, external: i64, method: &str, args: &Value) -> Result<Value> {
    validate(method, args)?;
    ensure!(db.execute("INSERT INTO agent_jobs(external,method,args) SELECT ?,?,? WHERE (SELECT count(*) FROM agent_jobs WHERE status='pending')<32",params![external,method,args.to_string()])?==1,"Review the pending queue first.");
    Ok(
        json!({"job":db.last_insert_rowid(),"status":"pending","message":"Keep Studio open. Approve in Agent unless automatic MCP execution is enabled. Poll audio.get_job_status."}),
    )
}
fn cancel(db: &Connection, id: i64, external: bool) -> Result<Value> {
    ensure!(db.execute("UPDATE agent_jobs SET status=CASE status WHEN 'pending' THEN 'canceled' ELSE 'canceling' END,updated=unixepoch() WHERE id=? AND status IN ('pending','running') AND (?=0 OR external<>0)",params![id,external])?==1,"Job unavailable or already ended.");
    Ok(json!({"job":id,"cancelRequested":true}))
}
pub(super) fn call(
    db: &Connection,
    method: &str,
    args: &Value,
    notify: impl FnMut(&Value) -> Result<()>,
) -> Result<Value> {
    dispatch(db, method, args, false, notify)
}
fn dispatch(
    db: &Connection,
    method: &str,
    args: &Value,
    mcp: bool,
    mut notify: impl FnMut(&Value) -> Result<()>,
) -> Result<Value> {
    ensure!(enabled(db)?, "Enable local clients in Studio → Agent.");
    validate(method, args)?;
    let id = args["job"].as_i64().unwrap_or_default();
    match method {
        "audio.list_jobs" => Ok(json!(jobs(db, true, None)?)),
        "audio.cancel_job" => cancel(db, id, true),
        "audio.get_job_status" => {
            let ticks = args["wait"].as_u64().unwrap_or(0).min(30) * 4;
            let mut last = Value::Null;
            for n in 0..=ticks {
                ensure!(enabled(db)?, "Client access disabled");
                let job = jobs(db, true, Some(id))?.pop().context("Unknown job")?;
                if last != job["progress"] {
                    notify(&job)?;
                    last = job["progress"].clone()
                }
                if n == ticks
                    || !matches!(
                        job["status"].as_str(),
                        Some("pending" | "running" | "canceling")
                    )
                {
                    return Ok(job);
                }
                std::thread::sleep(Duration::from_millis(250))
            }
            unreachable!()
        }
        _ => enqueue(db, if mcp { 2 } else { 1 }, method, args),
    }
}
fn send(out: &mut impl Write, msg: Value) -> Result<()> {
    writeln!(out, "{msg}")?;
    out.flush()?;
    Ok(())
}
fn rpc(db: &Connection, req: Value, out: &mut impl Write) -> Result<()> {
    let id = &req["id"];
    let method = req["method"].as_str().unwrap_or_default();
    let error = |code, message: &str| json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}});
    if req["jsonrpc"] != "2.0" || method.is_empty() {
        return send(out, error(-32600, "Invalid request"));
    }
    if req.get("id").is_none() {
        return Ok(());
    }
    let p = &req["params"];
    let result = match method {
        "initialize" => {
            json!({"protocolVersion":PROTOCOL,"capabilities":{"tools":{}},"serverInfo":{"name":"audio-agent-studio","title":"Veenara Sound","version":env!("CARGO_PKG_VERSION")},"instructions":"Keep Studio open. Jobs need approval unless automatic MCP execution is enabled. Poll audio.get_job_status with job and wait: 10. Use audio.defaults for example inputs."})
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools":catalog()}),
        _ if method == "tools/call" || method.starts_with("audio.") => {
            let mcp = method == "tools/call";
            let (name, args) = if mcp {
                (p["name"].as_str().unwrap_or_default(), p.get("arguments"))
            } else {
                (method, req.get("params"))
            };
            if !catalog().iter().any(|t| t["name"] == name) {
                return send(
                    out,
                    error(if mcp { -32602 } else { -32601 }, "Unknown tool"),
                );
            }
            let result = dispatch(db, name, args.unwrap_or(&json!({})), mcp, |job| {
                if let Some(token) = p.get("_meta").and_then(|m| m.get("progressToken")) {
                    send(
                        out,
                        json!({"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":token,"progress":job["progress"],"total":100,"message":job["status"]}}),
                    )?;
                }
                Ok(())
            });
            if mcp {
                let failed = result.is_err();
                let text = match result {
                    Ok(v) => v.to_string(),
                    Err(e) => e.to_string(),
                };
                json!({"isError":failed,"content":[{"type":"text","text":text}]})
            } else {
                match result {
                    Ok(v) => v,
                    Err(e) => return send(out, error(-32602, &e.to_string())),
                }
            }
        }
        _ => return send(out, error(-32601, "Method not found")),
    };
    send(out, json!({"jsonrpc":"2.0","id":id,"result":result}))
}
pub(super) fn serve(identifier: &str) -> Result<()> {
    let path = PathBuf::from(std::env::var_os("LOCALAPPDATA").context("Missing LOCALAPPDATA")?)
        .join(identifier)
        .join("studio.sqlite");
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
        .context("Open Studio once before connecting")?;
    db.busy_timeout(Duration::from_secs(5))?;
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    loop {
        let mut buf = Vec::new();
        if Read::by_ref(&mut input)
            .take(LIMIT + 1)
            .read_until(b'\n', &mut buf)?
            == 0
        {
            break;
        }
        ensure!(buf.len() <= LIMIT as usize, "Request too large");
        match serde_json::from_slice(&buf) {
            Ok(req) => rpc(&db, req, &mut out)?,
            Err(_) => send(
                &mut out,
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
            )?,
        }
    }
    Ok(())
}
#[tauri::command]
pub fn agent_state(state: State<Studio>) -> Result<Value, String> {
    state.db().and_then(|db|Ok(json!({"enabled":enabled(&db)?,"jobs":jobs(&db,false,None)?,"tools":catalog(),"exe":std::env::current_exe()?}))).map_err(report)
}
fn update(db: &Connection, action: &str, id: i64, value: Value) -> Result<Value> {
    match action {
        "enable" => put(db, "agent_enabled", if value == true { "1" } else { "0" })?,
        "submit" => {
            return submit(
                db,
                false,
                value["method"].as_str().context("Choose a tool")?,
                &value["args"],
            )
        }
        "cancel" => return cancel(db, id, false),
        "watermark" => {
            let last: i64 =
                db.query_row("SELECT coalesce(max(id),0) FROM agent_jobs", [], |r| {
                    r.get(0)
                })?;
            return Ok(json!(last));
        }
        "next_mcp" => {
            ensure!(enabled(db)?, "Client access disabled");
            let next: Option<i64> = db.query_row(
                "SELECT min(id) FROM agent_jobs
                 WHERE external=2 AND id>? AND status='pending'
                 AND (? OR method!='audio.record_clip')
                 AND NOT EXISTS(SELECT 1 FROM agent_jobs WHERE status IN ('running','canceling'))",
                params![id, value == true],
                |r| r.get(0),
            )?;
            return Ok(json!(next));
        }
        "canceling" => {
            let canceled: bool = db.query_row(
                "SELECT status='canceling' FROM agent_jobs WHERE id=?",
                [id],
                |r| r.get(0),
            )?;
            return Ok(json!(canceled));
        }
        "approve" => {
            ensure!(db.execute("UPDATE agent_jobs SET status='running',updated=unixepoch() WHERE id=? AND status='pending' AND (external=0 OR ?=1) AND NOT EXISTS(SELECT 1 FROM agent_jobs WHERE status IN ('running','canceling'))",params![id,enabled(db)?])?==1,"Job unavailable, disabled or busy.");
            return Ok(jobs(db, false, Some(id))?.remove(0));
        }
        "progress" => {
            ensure!(db.execute("UPDATE agent_jobs SET progress=?,updated=unixepoch() WHERE id=? AND status='running'",params![value.as_u64().unwrap_or(0).min(99),id])?==1,"Job canceled");
        }
        "done" | "failed" => {
            let text = value.to_string();
            ensure!(text.len() <= 4_000_000, "Job result too large");
            ensure!(db.execute("UPDATE agent_jobs SET status=CASE WHEN status='canceling' THEN 'canceled' ELSE ? END,result=?,progress=CASE WHEN ?='done' THEN 100 ELSE progress END,updated=unixepoch() WHERE id=? AND status IN ('running','canceling')",params![action,text,action,id])?==1,"Job already ended.");
        }
        _ => bail!("Unknown job action"),
    }
    Ok(Value::Null)
}
#[tauri::command]
pub fn agent_action(
    state: State<Studio>,
    server: State<hub::Server>,
    action: String,
    id: i64,
    value: Value,
) -> Result<Value, String> {
    state
        .db()
        .and_then(|db| {
            let disable = action == "enable" && value != true;
            let result = update(&db, &action, id, value)?;
            if disable {
                server.stop()
            }
            Ok(result)
        })
        .map_err(report)
}
#[tauri::command]
pub async fn agent_write(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<PathBuf, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected WAV".into());
    };
    let header = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok()?.parse::<i64>().ok())
            .ok_or("Missing job or track")
    };
    let id = header("x-job")?;
    let track = header("x-track")?;
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move||->Result<PathBuf>{
 editor::check_wave(&bytes)?;
 let folder={
 let state=app.state::<Studio>();let db=state.db()?;
 db.query_row("SELECT 1 FROM agent_jobs WHERE id=? AND status='running' AND method IN ('audio.generate_dialogue','audio.export_mix')",[id],|_|Ok(()))?;
 PathBuf::from(get(&db,"workspace")?.context("Set a workspace")?).join("Agent exports").join(format!("Job-{id}"))
 };
 ensure!(folder.is_absolute()&&(0..=16).contains(&track),"Invalid export");
 fs::create_dir_all(&folder)?;
 let temp=tempfile::NamedTempFile::new()?;
 fs::write(temp.path(),bytes)?;
 let name=if track==0{"Mix".into()}else{format!("Stem-{track:02}")};
 tools::publish(temp.path(),&folder,&name,"wav")
 }).await.map_err(|e|e.to_string())?.map_err(report)
}

pub(super) fn destination(
    app: &tauri::AppHandle,
    job: Option<i64>,
    ext: Option<&str>,
    choose: impl FnOnce() -> Option<tauri_plugin_dialog::FilePath>,
) -> Result<Option<tauri_plugin_dialog::FilePath>> {
    let Some(id) = job else { return Ok(choose()) };
    let state = app.state::<Studio>();
    let db = state.db()?;
    db.query_row(
        "SELECT 1 FROM agent_jobs WHERE id=? AND status='running'",
        [id],
        |_| Ok(()),
    )?;
    let mut dir = PathBuf::from(get(&db, "workspace")?.context("Set a workspace")?);
    ensure!(dir.is_absolute(), "Set a workspace");
    dir.push("Agent exports");
    dir.push(format!("Job-{id}"));
    fs::create_dir_all(&dir)?;
    if let Some(ext) = ext {
        ensure!(
            ext.chars().all(|c| c.is_ascii_alphanumeric()),
            "Invalid format"
        );
        dir.push(format!("Output.{ext}"));
        ensure!(!dir.try_exists()?, "Output exists");
    }
    Ok(Some(tauri_plugin_dialog::FilePath::Path(dir)))
}

#[tauri::command]
pub async fn agent_media(path: PathBuf) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<_> {
        let ext = path
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        ensure!(
            path.is_absolute()
                && matches!(
                    ext.as_str(),
                    "wav"
                        | "mp3"
                        | "ogg"
                        | "flac"
                        | "m4a"
                        | "aac"
                        | "mp4"
                        | "webm"
                        | "mov"
                        | "media"
                        | "json"
                ),
            "Expected a local media or package path"
        );
        let file = fs::File::open(path)?;
        let limit = if ext == "json" {
            8_000_000
        } else {
            160 * 1024 * 1024
        };
        ensure!(
            file.metadata()?.is_file() && file.metadata()?.len() <= limit,
            "Invalid or oversized media"
        );
        let mut bytes = vec![];
        file.take(limit + 1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() as u64 <= limit, "Oversized media");
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(report)
}
fn local_url(input: &str) -> Result<reqwest::Url> {
    let url = reqwest::Url::parse(input)?;
    ensure!(
        url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1")
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "Use http://127.0.0.1:port/path without credentials or query."
    );
    Ok(url)
}
fn connect(endpoint: &str, kind: &str, payload: Value) -> Result<Value> {
    let url = local_url(endpoint)?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .build()?;
    let mut session = None;
    let mut post = |body: Value, notification: bool| -> Result<Value> {
        let mut req = client
            .post(url.clone())
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream");
        if body.get("jsonrpc").is_some() && body["method"] != "initialize" {
            req = req.header("MCP-Protocol-Version", PROTOCOL)
        }
        if let Some(s) = &session {
            req = req.header("Mcp-Session-Id", s)
        }
        let r = req.body(body.to_string()).send()?.error_for_status()?;
        ensure!(r.status().is_success(), "Unexpected local server redirect");
        if let Some(s) = r.headers().get("Mcp-Session-Id") {
            session = Some(s.clone())
        }
        if notification {
            return Ok(Value::Null);
        }
        let mut bytes = vec![];
        r.take(1_048_577).read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= 1_048_576, "Response exceeds 1 MiB");
        let reply: Value = serde_json::from_slice(&bytes).context("Expected a JSON response")?;
        if body.get("jsonrpc").is_some() {
            ensure!(
                reply["id"] == body["id"] && reply["jsonrpc"] == "2.0",
                "Invalid MCP response"
            );
            ensure!(reply.get("error").is_none(), "MCP: {}", reply["error"]);
            Ok(reply["result"].clone())
        } else {
            Ok(reply)
        }
    };
    match kind {
        "comfy" => {
            ensure!(
                payload.as_object().is_some_and(|nodes| !nodes.is_empty()
                    && nodes
                        .values()
                        .all(|n| n["class_type"].is_string() && n["inputs"].is_object())),
                "Use ComfyUI API-format workflow JSON."
            );
            post(json!({"prompt":payload}), false)
        }
        "comfy-history" => {
            let id = uuid::Uuid::parse_str(payload.as_str().context("Enter prompt ID")?)?;
            let r = client
                .get(url.join(&format!("/history/{id}"))?)
                .send()?
                .error_for_status()?;
            ensure!(r.status().is_success(), "Unexpected redirect");
            let mut bytes = vec![];
            r.take(1_048_577).read_to_end(&mut bytes)?;
            ensure!(bytes.len() <= 1_048_576, "History exceeds 1 MiB");
            Ok(serde_json::from_slice(&bytes)?)
        }
        "ollama" | "openai" => {
            let model = payload["model"].as_str().context("Enter model")?;
            let prompt = payload["prompt"].as_str().context("Enter prompt")?;
            let r = post(
                json!({"model":model,"messages":[{"role":"user","content":prompt}],"stream":false}),
                false,
            )?;
            let text = if kind == "ollama" {
                &r["message"]["content"]
            } else {
                &r["choices"][0]["message"]["content"]
            };
            Ok(json!(text.as_str().context("Missing model reply")?))
        }
        "tools/list" | "tools/call" => {
            let init = post(
                json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":PROTOCOL,"capabilities":{},"clientInfo":{"name":"audio-agent-studio","version":env!("CARGO_PKG_VERSION")}}}),
                false,
            )?;
            ensure!(
                init["protocolVersion"] == PROTOCOL,
                "Expected MCP 2025-11-25"
            );
            post(
                json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
                true,
            )?;
            post(
                json!({"jsonrpc":"2.0","id":2,"method":kind,"params":payload}),
                false,
            )
        }
        _ => bail!("Unknown adapter"),
    }
}
#[tauri::command]
pub async fn agent_connect(
    endpoint: String,
    kind: String,
    payload: Value,
) -> Result<Value, String> {
    if matches!(kind.as_str(), "ollama" | "openai" | "comfy") {
        let engine = if kind == "comfy" {
            "ComfyUI"
        } else {
            "Local LLM"
        };
        return heavy(engine, move || {
            let reply = connect(&endpoint, &kind, payload)?;
            if kind == "comfy" {
                let id = reply["prompt_id"]
                    .as_str()
                    .context("Missing ComfyUI prompt ID")?;
                let start = std::time::Instant::now();
                loop {
                    ensure!(
                        start.elapsed() < Duration::from_secs(2700),
                        "ComfyUI timed out. Check job {id}."
                    );
                    std::thread::sleep(Duration::from_millis(1500));
                    let history = connect(&endpoint, "comfy-history", json!(id))?;
                    if let Some(item) = history.get(id) {
                        ensure!(
                            item["status"]["status_str"] != "error",
                            "ComfyUI job {id} failed"
                        );
                        break;
                    }
                }
            }
            Ok(reply)
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(report);
    }
    tauri::async_runtime::spawn_blocking(move || connect(&endpoint, &kind, payload))
        .await
        .map_err(|e| e.to_string())?
        .map_err(report)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn permissions_and_transitions() -> Result<()> {
        let d = tempfile::tempdir()?;
        let db = database(&d.path().join("test.sqlite"), d.path())?;
        let request = || {
            call(
                &db,
                "audio.create_project",
                &json!({"title":"Test"}),
                |_| Ok(()),
            )
        };
        assert!(request().is_err());
        update(&db, "enable", 0, json!(true))?;
        let id = request()?["job"].as_i64().unwrap();
        assert!(jobs(&db, true, None)?[0].get("args").is_none());
        let run = || update(&db, "approve", id, Value::Null);
        update(&db, "enable", 0, json!(false))?;
        assert!(run().is_err());
        update(&db, "enable", 0, json!(true))?;
        assert_eq!(run()?["args"]["title"], "Test");
        assert!(run().is_err());
        cancel(&db, id, true)?;
        assert!(update(&db, "progress", id, json!(40)).is_err());
        update(&db, "failed", id, json!("Stopped"))?;
        assert_eq!(jobs(&db, true, Some(id))?[0]["status"], "canceled");
        let local = submit(&db, false, "audio.list_models", &json!({}))?;
        assert!(cancel(&db, local["job"].as_i64().unwrap(), true).is_err());
        Ok(())
    }
    #[test]
    fn mcp_opt_in_excludes_backlog_microphone_and_other_clients() -> Result<()> {
        let d = tempfile::tempdir()?;
        let db = database(&d.path().join("test.sqlite"), d.path())?;
        update(&db, "enable", 0, json!(true))?;
        let mcp = |name: &str, args: Value| dispatch(&db, name, &args, true, |_| Ok(()));
        mcp("audio.snapshot", json!({}))?;
        let after = update(&db, "watermark", 0, Value::Null)?.as_i64().unwrap();
        call(&db, "audio.snapshot", &json!({}), |_| Ok(()))?;
        submit(&db, false, "audio.snapshot", &json!({}))?;
        let mic = mcp("audio.record_clip", json!({"seconds":4}))?["job"].clone();
        let job = mcp(
            "audio.process_audio",
            json!({"paths":["a.wav"],"recipe":{"normalize":true}}),
        )?["job"]
            .clone();
        let next = |allow| update(&db, "next_mcp", after, json!(allow));
        assert_eq!(next(true)?, mic);
        assert_eq!(next(false)?, job);
        let id = job.as_i64().unwrap();
        assert_eq!(update(&db, "approve", id, Value::Null)?["mcp"], true);
        assert!(next(true)?.is_null());
        cancel(&db, id, true)?;
        update(&db, "failed", id, Value::Null)?;
        assert_eq!(jobs(&db, true, Some(id))?[0]["status"], "canceled");
        assert!(mcp("audio.process_audio", json!({"paths":[0]})).is_err());
        assert!(mcp("audio.agent_action", json!({"action":"enable"})).is_err());
        Ok(())
    }
    #[test]
    fn protocol_and_boundaries() -> Result<()> {
        let db = Connection::open_in_memory()?;
        let mut buf = vec![];
        rpc(
            &db,
            json!({"jsonrpc":"2.0","id":"abc","method":"tools/list"}),
            &mut buf,
        )?;
        let reply: Value = serde_json::from_slice(&buf)?;
        assert_eq!(reply["id"], "abc");
        assert_eq!(
            reply["result"]["tools"].as_array().unwrap().len(),
            CATALOG.len()
        );
        assert!(validate("audio.generate_speech", &json!({"text":"Hi","voice":"x"})).is_err());
        assert!(validate("audio.export_mix", &json!({"project":"p","path":"x"})).is_err());
        assert!(local_url("http://127.0.0.1:1234/mcp").is_ok());
        assert!(local_url("http://127.0.0.1@host.example/mcp").is_err());
        Ok(())
    }
}
