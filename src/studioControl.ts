import { invoke } from "@tauri-apps/api/core";
import type { Job } from "./agentJobs";
import { defaults } from "./AudioTools";
import { draft, narrate, segments, type Script } from "./narration";
import {
  blank,
  decode,
  encode,
  saveVoice,
  reference,
  settings,
  useVoices,
  type Profile,
} from "./voices";
import { micKey, rememberDevice } from "./VoiceLab";
import {
  book,
  parse,
  characterSeed,
  signature,
  identity,
  type Book,
} from "./screenplay";
import { generateCue } from "./Dialogue";
import {
  timeline,
  clip,
  uid,
  captions,
  split,
  trim,
  fade,
  crossfade,
  end,
  type Timeline,
} from "./timeline";
import {
  template,
  empty,
  validateFlow,
  type Flow,
  type Checkpoint,
} from "./workflow";
import { executeFlow, inspect } from "./workflowRunner";
import {
  build,
  exportProduction,
  importTracks,
  commit,
  openTimeline,
  previewChapter,
} from "./productionAudio";
import {
  create,
  formats,
  templates,
  prose,
  validate,
  type Production,
  type Category,
} from "./production";
import { batch, handoff, restore } from "./hubJobs";
import { profile, plugin, project, type Plugin } from "./interchange";
import { saved, storage } from "./IntegrationHub";
import type { Entry } from "./Dubbing";

type Key = { id: number; revision: number };
const fx = { fade_in: 0, fade_out: 0, crossfade: 0 };
const conversion = {
  voice: null,
  clean: false,
  pitch: 0,
  actor: true,
  steps: 30,
  backend: "vulkan",
};
const effect = {
  prompt: "",
  negative_prompt: "",
  seconds: 3,
  steps: 100,
  cfg_scale: 4,
  seed: 123,
  category: "Agent",
};

async function media(path: string) {
  const data = await invoke<ArrayBuffer>("agent_media", { path });
  return new File([data], path.split(/[\\/]/).pop()!);
}
async function files(paths: string[], signal: AbortSignal) {
  const result: File[] = [];
  let size = 0;
  for (const path of paths) {
    signal.throwIfAborted();
    const file = await media(path);
    size += file.size;
    if (size > 512 * 1024 * 1024)
      throw Error("Import up to 512 MiB per batch.");
    result.push(file);
  }
  return result;
}
const selected = () => localStorage.getItem(micKey) ?? "";
async function record(seconds: number, device: string, signal: AbortSignal) {
  if (seconds < 1 || seconds > 30) throw Error("Choose 1–30 seconds.");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: device ? { deviceId: { exact: device } } : true,
  });
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    await new Promise<void>((resolve, reject) => {
      const stop = () => {
        if (recorder.state === "recording") recorder.stop();
      };
      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.start();
      const timer = setTimeout(stop, seconds * 1000);
      signal.addEventListener("abort", stop, { once: true });
      recorder.onerror = () => reject(Error("Microphone recording failed."));
      recorder.onstop = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        resolve();
      };
    });
    signal.throwIfAborted();
    const pcm = await decode(
      new Blob(chunks, { type: recorder.mimeType }),
      0.5,
    );
    return await invoke(
      "record_clip",
      new Uint8Array(pcm.buffer, 0, Math.min(30 * 88200, pcm.byteLength)),
    );
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

async function runWorkflow(
  id: number,
  restart: boolean,
  single: boolean,
  signal: AbortSignal,
  progress: (v: number) => Promise<void>,
) {
  const {
    definition: flow,
    checkpoint,
    revision,
  } = await invoke<Key & { definition: Flow; checkpoint: Checkpoint[] | null }>(
    "workflow_open",
    { id },
  );
  const order = validateFlow(flow);
  for (const row of flow.items) inspect(row.script);
  const points = flow.items.map(
    (_, i) => (!restart && checkpoint?.[i]) || empty(),
  );
  let key = { id, revision };
  const persist = async () => {
    key = await invoke<Key>("workflow_save", {
      ...key,
      definition: flow,
      checkpoint: points,
    });
    const done = points.reduce(
      (n, p) => n + p.done.length + p.skipped.length,
      0,
    );
    await progress(Math.floor((99 * done) / (order.length * points.length)));
  };
  await persist();
  await executeFlow({
    id,
    flow,
    points,
    single,
    persist,
    canceled: () => signal.aborted,
    report: () => {},
  });
  return { ...key, checkpoint: points };
}

async function dub(
  id: number,
  target: string,
  cast: Record<string, number>,
  generate: boolean,
  signal: AbortSignal,
  progress: (n: number) => Promise<void>,
) {
  const { document: d } = await invoke<Entry>("dub_open", { id });
  let version = d.versions.find((v) => v.target === target);
  if (!version) {
    version = {
      target,
      lines: d.original.map((c) => ({ ...c, text: "", take: null })),
      background: "off",
      level: -6,
    };
    d.versions.push(version);
  }
  const save = () => invoke("dub_save", { id, versions: d.versions });
  const pending = version.lines.filter((c) => !c.text.trim());
  if (pending.length) {
    const text = await invoke<string[]>("translate_dialogue", {
      target,
      lines: pending.map((c) => c.source),
    });
    pending.forEach((c, i) => {
      c.text = text[i];
      c.take = null;
    });
  }
  for (const c of version.lines) {
    if (Object.hasOwn(cast, c.speaker) && cast[c.speaker] !== c.voice) {
      c.voice = cast[c.speaker];
      c.take = null;
    }
  }
  await save();
  if (generate) {
    await useVoices.getState().refresh();
    for (const [i, c] of version.lines.entries()) {
      signal.throwIfAborted();
      if (c.take) continue;
      await progress(10 + Math.floor((i * 88) / version.lines.length));
      const voice = useVoices.getState().items.find((v) => v.id === c.voice);
      if (c.voice && !voice) throw Error(`Missing voice for ${c.speaker}`);
      const input = {
        ...draft,
        ...settings(voice),
        language:
          target === "hi" ? "Hindi" : target === "en" ? "English" : "Auto",
        source: c.text,
      };
      const seed =
        ((voice?.profile.seed ?? characterSeed(c.speaker)) + c.attempt) %
        2147483647;
      c.take = await narrate({ ...input, lines: segments(input, seed) });
      c.attempt++;
      await save();
    }
  }
  return version;
}

let player: HTMLAudioElement | undefined;
function stop() {
  if (player) {
    player.pause();
    URL.revokeObjectURL(player.src);
    player = undefined;
  }
}
async function preview(a: Record<string, unknown>) {
  stop();
  if (a.kind === "stop") return { playing: false };
  let data: ArrayBuffer | Uint8Array;
  const id = a.id;
  switch (a.kind) {
    case "timeline":
      data = await previewChapter(String(a.project));
      break;
    case "speech":
      data = await invoke("speech_preview", { id });
      break;
    case "voice":
      data = await invoke("voice_audio", { id });
      break;
    case "clip":
      data = await invoke("clip_audio", { id });
      break;
    case "effect":
      data = await invoke("preview", { id, fx: a.fx ?? fx });
      break;
    case "scene":
      data = await invoke("scene_preview", { clips: a.clips });
      break;
    case "file":
      data = await invoke("tools_preview", {
        path: a.path,
        start: a.start ?? 0,
        recipe: a.recipe ? { ...defaults, ...a.recipe } : null,
      });
      break;
    case "dub":
      data = await invoke("dub_preview", {
        id,
        target: a.target,
        index: a.index ?? null,
        kind: a.mode ?? "preview",
      });
      break;
    default:
      throw Error("Unknown preview type");
  }
  player = new Audio(URL.createObjectURL(new Blob([new Uint8Array(data)])));
  player.onended = stop;
  try {
    await player.play();
    return { playing: true, seconds: player.duration };
  } catch (e) {
    stop();
    throw e;
  }
}

async function generateTake(row: {
  script?: Partial<Script>;
  seed?: number;
  retry?: { id: number; index: number };
  settings?: Partial<typeof effect>;
  tags?: string;
}) {
  if (row.script && !row.settings) {
    const script = { ...draft, ...row.script };
    return narrate(
      { ...script, lines: script.lines ?? segments(script, row.seed ?? 123) },
      row.retry,
    );
  }
  if (row.settings && !row.script)
    return invoke<number>("generate", {
      settings: { ...effect, ...row.settings },
      tags: row.tags ?? "Agent",
    });
  throw Error("Provide one script or one sound effect settings object.");
}

// Only explicitly listed commands may cross the MCP -> desktop boundary.
export async function control(
  job: Job,
  signal: AbortSignal,
  progress: (n: number) => Promise<void>,
) {
  const name = job.method.slice("audio.".length);
  const a = job.args as unknown as Record<string, unknown> &
    Partial<
      Record<
        "script" | "profile" | "recipe" | "options" | "settings" | "fx",
        Record<string, unknown>
      >
    >;
  const {
    id,
    project: projectId,
    path,
    seconds,
    device,
    paths,
    chapter,
    category,
    target,
    cast,
  } = job.args as typeof job.args & {
    device?: string;
    paths: string[];
    chapter: number;
    category: Category;
    target: string;
  };
  const check = () => signal.throwIfAborted();
  const output = { job: job.id };
  check();
  switch (name) {
    case "snapshot":
    case "preference":
    case "save_project":
    case "discover":
    case "set_storage":
    case "manage":
    case "disconnect":
    case "setup_moss":
    case "connect_drama":
    case "setup_seed":
    case "setup_tools":
    case "setup_asr":
    case "setup_translation":
    case "speech_history":
    case "library":
    case "annotate":
    case "voice_alias":
    case "voice_delete":
    case "changer_state":
    case "import_clips":
    case "clip_remove":
    case "transcript_list":
    case "transcript_open":
    case "transcript_save":
    case "transcript_delete":
    case "screenplays":
    case "open_screenplay":
    case "delete_screenplay":
    case "timeline_list":
    case "timeline_open":
    case "timeline_delete":
    case "dub_list":
    case "dub_open":
    case "dub_save":
    case "dub_separate":
    case "translate_dialogue":
    case "workflow_list":
    case "workflow_open":
    case "workflow_delete":
    case "production_list":
    case "production_open":
    case "production_delete":
      return invoke(name, a);
    case "defaults":
      return {
        script: draft,
        profile: blank,
        recipe: defaults,
        options: conversion,
        settings: effect,
        fx,
        timeline: timeline(),
        workflow: template(),
        templates,
        formats,
        production: create("podcast"),
        connector: profile("comfy"),
      };
    case "narrate":
    case "generate":
      return { take: await generateTake(a) };
    case "generate_batch": {
      const rows = a.rows as Parameters<typeof generateTake>[0][];
      if (!rows.length || rows.length > 32) throw Error("Supply 1–32 rows.");
      const takes = [];
      for (const [i, row] of rows.entries()) {
        check();
        await progress(1 + Math.floor((98 * i) / rows.length));
        takes.push(await generateTake(row));
      }
      return { takes };
    }
    case "voice_list":
      return invoke(name, { project: projectId ?? "" });
    case "voice_save": {
      let profile = { ...blank, ...a.profile } as Profile;
      let audio = "";
      if (a.package) {
        const pkg = JSON.parse(await (await media(String(a.package))).text());
        if (pkg.format !== "aas-voice-1" || typeof pkg.audio !== "string")
          throw Error("Expected Voice Lab JSON.");
        profile = { ...pkg.profile, ...a.profile };
        audio = pkg.audio;
      } else if (path || a.clip || a.voice) {
        const source = path
          ? await media(path)
          : new Blob([
              a.voice
                ? await reference(Number(a.voice))
                : await invoke<ArrayBuffer>("clip_audio", { id: a.clip }),
            ]);
        const samples = await decode(source);
        const first = Math.round(Number(a.start ?? 0) * 44.1);
        const last =
          a.end === undefined
            ? samples.length
            : Math.round(Number(a.end) * 44.1);
        if (first < 0 || last > samples.length || last <= first)
          throw Error("Invalid reference range.");
        audio = encode(samples.slice(first, last));
      }
      return { voice: await saveVoice(profile, audio) };
    }
    case "microphones":
      return {
        selected: selected(),
        devices: (await navigator.mediaDevices.enumerateDevices())
          .filter((d) => d.kind === "audioinput")
          .map(({ deviceId, label }) => ({ deviceId, label })),
      };
    case "select_microphone":
      rememberDevice(device!);
      return { selected: selected() };
    case "record_clip":
      return { clip: await record(seconds!, device ?? selected(), signal) };
    case "convert_clips":
      await invoke(name, {
        ids: a.ids,
        options: { ...conversion, ...a.options },
      });
      return invoke("changer_state");
    case "process_audio":
      return invoke(name, {
        ...output,
        paths,
        recipe: { ...defaults, ...a.recipe },
      });
    case "dub_import":
      return invoke(name, { language: "auto", speakers: false, ...a });
    case "dub_build":
      return dub(id, target, cast ?? {}, !!a.generate, signal, progress);
    case "speech_export":
    case "clip_export":
    case "voice_export":
    case "transcript_export":
    case "dialogue_export":
    case "export_audio":
    case "dub_export": {
      const result = await invoke(name, {
        ...output,
        mp3: false,
        scene: 1,
        clips: [],
        ...a,
        fx: { ...fx, ...a.fx },
      });
      if (typeof result === "string" || Array.isArray(result)) return result;
      const { workspace } = await invoke<{ workspace: string }>("snapshot");
      return `${workspace}\\Agent exports\\Job-${job.id}\\Output.${name === "voice_export" ? "json" : a.mp3 ? "mp3" : "wav"}`;
    }
    case "save_screenplay": {
      const document = (a.document ?? {
        ...book(),
        title: a.title,
        scenes: parse(job.args.screenplay),
        cast: Object.fromEntries(
          Object.entries(cast ?? {}).map(([name, id]) => [identity(name), id]),
        ),
      }) as Book;
      if (
        !document.scenes.length ||
        !document.cast ||
        document.scenes.some(
          (s) =>
            !s.title.trim() ||
            !Array.isArray(s.cues) ||
            s.cues.some(
              (c) =>
                typeof c.text !== "string" || typeof c.speaker !== "string",
            ),
        )
      )
        throw Error("Invalid screenplay.");
      await invoke(name, { document });
      return document;
    }
    case "scene_build": {
      const document = await invoke<Book>("open_screenplay", { id });
      const scene = document.scenes[Number(a.scene)];
      if (!scene || (a.index !== undefined && !scene.cues[Number(a.index)]))
        throw Error("Unknown scene or cue.");
      await useVoices.getState().refresh();
      for (const [i, c] of scene.cues.entries()) {
        if (
          a.index !== undefined
            ? i !== a.index
            : c.take && c.stamp === signature(c, document.cast)
        )
          continue;
        check();
        await progress(1 + Math.floor((i * 98) / scene.cues.length));
        scene.cues[i] = await generateCue(c, i, document.cast);
        await invoke("save_screenplay", { document });
      }
      return scene;
    }
    case "import_captions": {
      const t = await openTimeline(projectId);
      t.captions = captions(job.args.text);
      project({ version: 1, timeline: t }, true);
      await commit(t, "MCP captions");
      return t.captions;
    }
    case "edit_clip": {
      const t = await openTimeline(projectId);
      const i = t.clips.findIndex((c) => c.id === a.clip);
      const c = t.clips[i];
      if (!c) throw Error("Unknown clip.");
      switch (a.action) {
        case "delete":
          t.clips.splice(i, 1);
          break;
        case "duplicate":
          t.clips.push({ ...c, id: uid(), start: Number(a.start ?? end(c)) });
          break;
        case "split":
          t.clips.splice(i, 1, ...split(c, Number(a.at)));
          break;
        case "fade":
          t.clips[i] = fade(c, Number(a.inside ?? 0), Number(a.outside ?? 0));
          break;
        case "trim": {
          const bytes = await invoke<ArrayBuffer>("timeline_media", {
            project: t.id,
            id: c.asset,
          });
          const b = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(
            bytes,
          );
          t.clips[i] = trim(
            c,
            Number(a.start ?? c.start),
            Number(a.end ?? end(c)),
            Math.round(b.duration * 1000),
          );
          break;
        }
        case "crossfade": {
          const j = t.clips.findIndex(
            (b) => b.id === a.other && b.track === c.track,
          );
          if (i === j || j < 0 || !a.ms)
            throw Error(
              "Choose a second clip on the same track and specify ms.",
            );
          [t.clips[i], t.clips[j]] = crossfade(c, t.clips[j], Number(a.ms));
          break;
        }
        default:
          throw Error("Unknown clip edit.");
      }
      project({ version: 1, timeline: t }, true);
      await commit(t, `MCP ${a.action}`);
      return t.clips;
    }
    case "timeline_save": {
      const t = project({ version: 1, timeline: a.document as Timeline }, true);
      await commit(t, typeof a.revision === "string" ? a.revision : null);
      return { project: t.id };
    }
    case "timeline_import": {
      const t = await openTimeline(projectId);
      const f = await media(path),
        asset = uid();
      const bytes = await f.arrayBuffer();
      if (a.video) {
        const video = document.createElement("video");
        video.src = URL.createObjectURL(f);
        try {
          await new Promise<void>((resolve, reject) => {
            video.onloadedmetadata = () => resolve();
            video.onerror = () => reject(Error("Unsupported video."));
          });
          t.video = {
            asset,
            name: f.name,
            type: path.toLowerCase().endsWith(".webm")
              ? "video/webm"
              : "video/mp4",
            duration: Math.round(video.duration * 1000),
          };
        } finally {
          URL.revokeObjectURL(video.src);
        }
      } else {
        const decoded = await new OfflineAudioContext(
          2,
          1,
          48000,
        ).decodeAudioData(bytes.slice(0));
        t.clips.push(
          clip(
            job.args.track ?? t.tracks[0].id,
            asset,
            f.name,
            job.args.start ?? 0,
            Math.round(decoded.duration * 1000),
          ),
        );
      }
      project({ version: 1, timeline: t }, true);
      await invoke("timeline_put", new Uint8Array(bytes), {
        headers: { "x-project": t.id, "x-asset": asset },
      });
      await commit(t, "MCP import");
      return t;
    }
    case "workflow_save":
      validateFlow(a.definition as Flow);
      return invoke(name, { ...a, checkpoint: [] });
    case "workflow_run":
      return runWorkflow(id, !!a.restart, !!a.single, signal, progress);
    case "workflow_export": {
      const { definition } = await invoke<{ definition: Flow }>(
        "workflow_open",
        { id },
      );
      return invoke(name, { ...output, definition });
    }
    case "production_create":
    case "production_save": {
      if (name === "production_create" && !Object.hasOwn(templates, category))
        throw Error("See audio.defaults for categories.");
      const doc =
        name === "production_create"
          ? create(category)
          : (a.document as Production);
      if (name === "production_create") {
        doc.title = job.args.title;
        if (a.text) doc.chapters = prose(job.args.text, category, doc.title);
      }
      if (
        !Object.hasOwn(templates, doc.category) ||
        !Object.hasOwn(formats, doc.format) ||
        !doc.cast
      )
        throw Error("Invalid production.");
      validate(doc);
      return invoke("production_save", {
        id: id ?? 0,
        revision: a.revision ?? 0,
        document: doc,
      });
    }
    case "production_import":
    case "production_build":
    case "production_export": {
      const { document: p, revision } = await invoke<
        Key & { document: Production }
      >("production_open", { id });
      validate(p);
      let key = { id, revision };
      const save = async () => {
        key = await invoke<Key>("production_save", { ...key, document: p });
      };
      const report = () => check();
      if (name === "production_export")
        return exportProduction(p, check, report);
      if (chapter !== undefined && !p.chapters[chapter])
        throw Error("Unknown chapter.");
      if (name === "production_import") {
        await importTracks(
          p,
          p.chapters[chapter],
          await files(paths, signal),
          !!a.music,
          check,
        );
        await save();
      } else
        await build(
          p,
          chapter === undefined ? p.chapters : [p.chapters[chapter]],
          save,
          check,
          report,
        );
      return { ...key, document: p };
    }
    case "hub_server": {
      if (!["start", "stop", "status"].includes(String(a.action)))
        throw Error("Choose start, stop or status.");
      const session = await invoke<{ url: string } | null>(name, a);
      window.dispatchEvent(new Event("studio-rest"));
      return { url: session?.url ?? null };
    }
    case "hub_csv":
      return batch(
        new File([job.args.text], `${job.args.title}.csv`),
        job.args.template ?? "full",
      );
    case "hub_import":
      return restore(await files(paths, signal));
    case "hub_export":
      return handoff(projectId, Number(a.fps ?? 24), check, (v) => {
        void progress(Math.round(v * 99)).catch(() => {});
      });
    case "connectors": {
      const rows = saved();
      if (!a.profile && !a.remove) return rows;
      const next = a.profile ? plugin(a.profile as Plugin) : null;
      const updated = rows.filter((p) => p.name !== (next?.name ?? a.remove));
      if (next) updated.push(next);
      localStorage.setItem(storage, JSON.stringify(updated));
      window.dispatchEvent(new Event("studio-connectors"));
      return updated;
    }
    case "agent_connect":
      return invoke(name, {
        endpoint: a.endpoint,
        kind: a.kind,
        payload: a.prompt ?? a.payload ?? {},
      });
    case "preview_media":
      return preview(a);
    default:
      throw Error("Unknown Studio operation.");
  }
}
