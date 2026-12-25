import { invoke } from "@tauri-apps/api/core";
import { exclusive } from "./engineQueue";
import { hardware, setupMoss, useStudio } from "./native";
import { blank, saveVoice, settings, useVoices } from "./voices";
import { draft, narrate, segments, speechPreview } from "./narration";
import { preview } from "./queue";
import { parse, characterSeed, direction, identity } from "./screenplay";
import {
  timeline,
  uid,
  track,
  clip,
  bounce,
  wav,
  duration,
  maxTime,
  type Timeline,
  type Sources,
} from "./timeline";
import { defaults } from "./AudioTools";
import { fromAgent } from "./workflow";

// Native discovery validates required fields and types before a job can enter this queue.
type Args = {
  definition?: string;
  template?: string;
  title: string;
  screenplay: string;
  cast?: Record<string, number>;
  takes?: number[];
  stems?: boolean;
  voice?: number;
  text: string;
  prompt: string;
  seconds?: number;
  model: string;
  name: string;
  style?: string;
  project: string;
  track: string;
  clip: string | number;
  kind: string;
  take: number;
  start: number;
  gain?: number;
  path: string;
  effect: string;
  pitch?: number;
  language?: string;
  speakers?: boolean;
  id: number;
  index: number;
};
export type Job = {
  mcp?: boolean;
  id: number;
  method: string;
  args: Args;
  external: boolean;
  status: string;
  progress: number;
  result: unknown;
  updated: number;
};
export type Tool = {
  name: string;
  description: string;
  inputSchema: {
    properties: Record<string, { type: string }>;
    required: string[];
  };
};
export type AgentState = {
  jobs: Job[];
  tools: Tool[];
  enabled: boolean;
  exe: string;
};
export const action = async <T = void>(
  action: string,
  id = 0,
  value: unknown = null,
) => {
  const result = await invoke<T>("agent_action", { action, id, value });
  if (action === "enable" && !value)
    window.dispatchEvent(new Event("studio-access-disabled"));
  return result;
};
export const save = (document: Timeline, revision: string | null = null) =>
  invoke("timeline_save", { document, revision });
const decode = (bytes: ArrayBuffer) =>
  new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes);
export const effect = (prompt: string, seconds = 3, seed = 123) =>
  invoke<number>("generate", {
    settings: {
      prompt,
      negative_prompt: "",
      seconds,
      steps: 100,
      cfg_scale: 4,
      seed,
      category: "Dialogue",
    },
    tags: "Agent",
  });
export async function speech(
  text: string,
  id?: number,
  speaker = "Narrator",
  emotion = "",
) {
  const voice = useVoices.getState().items.find((v) => v.id === id);
  if (id !== undefined && !voice) throw Error(`Unknown voice for ${speaker}`);
  const delivery = direction(emotion, voice?.profile.style);
  const input = {
    ...draft,
    ...settings(voice),
    source: text,
    style: delivery.style,
    speed: Math.min(1.5, (voice?.profile.speed ?? 1) * delivery.speed),
  };
  return narrate({
    ...input,
    lines: segments(input, voice?.profile.seed ?? characterSeed(speaker)),
  });
}
export async function insert(
  t: Timeline,
  trackId: string,
  kind: string,
  id: number,
  start: number,
  name: string,
) {
  if (
    !["speech", "effect"].includes(kind) ||
    !t.tracks.some((row) => row.id === trackId) ||
    start < 0
  )
    throw Error("Check track, kind and start time.");
  const bytes = await takeBytes(kind, id);
  const buffer = await decode(bytes.slice(0));
  const key = uid(),
    length = Math.round(buffer.duration * 1000);
  if (!length || start + length > maxTime)
    throw Error("Clip exceeds the five-minute timeline.");
  await invoke("timeline_put", new Uint8Array(bytes), {
    headers: { "x-project": t.id, "x-asset": key },
  });
  t.clips.push(clip(trackId, key, name.slice(0, 100), start, length));
  return buffer;
}
export const takeBytes = (kind: string, id: number) =>
  kind === "speech"
    ? speechPreview(id)
    : preview(id, { fade_in: 0, fade_out: 0, crossfade: 0 });
type Progress = (n: number) => Promise<void>;
export async function timelineBuffers(t: Timeline, progress: Progress) {
  const buffers: Sources = new Map();
  for (const asset of new Set(t.clips.map((c) => c.asset))) {
    await progress(1 + Math.floor((buffers.size / t.clips.length) * 20));
    buffers.set(
      asset,
      await decode(
        await invoke<ArrayBuffer>("timeline_media", {
          project: t.id,
          id: asset,
        }),
      ),
    );
  }
  return buffers;
}
export function render(...args: Parameters<typeof mixTracks>) {
  return exclusive("Audio mix", () => mixTracks(...args));
}
async function mixTracks(
  t: Timeline,
  id: number,
  stems: boolean,
  progress: Progress,
  workflow?: {
    item: number;
    skip: number;
    written: (path: string) => Promise<void>;
  },
) {
  const buffers = await timelineBuffers(t, progress);
  const tracks = stems
    ? t.tracks.filter((row) => t.clips.some((c) => c.track === row.id))
    : [undefined];
  if (!tracks.length) throw Error("No clips to export.");
  const files = [];
  for (const [i, row] of tracks.entries()) {
    if (workflow && i < workflow.skip) continue;
    await progress(25 + Math.floor((i / tracks.length) * 70));
    const { bytes, peak } = wav(await bounce(t, buffers, row?.id));
    await progress(26 + Math.floor((i / tracks.length) * 70));
    const path = await invoke<string>(
      workflow ? "workflow_write" : "agent_write",
      bytes,
      {
        headers: {
          "x-item": String(workflow?.item ?? 0),
          "x-job": String(id),
          "x-track": String(row ? t.tracks.indexOf(row) + 1 : 0),
        },
      },
    );
    await workflow?.written(path);
    files.push({ track: row?.name ?? "Mix", path, peak });
  }
  return files;
}
async function dialogue({ id, args: a }: Job, progress: Progress) {
  const scenes = parse(a.screenplay);
  const cues = scenes.flatMap((s) => s.cues);
  if (cues.length > 128 || (a.takes && a.takes.length !== cues.length))
    throw Error("Use up to 128 cues and one take ID per cue if linking.");
  const cast = new Map(
    Object.entries(a.cast ?? {}).map(([name, v]) => [identity(name), v]),
  );
  const lane = (c: (typeof cues)[number]) => (c.sfx ? "" : identity(c.speaker));
  const lanes = new Map(
    cues.map((c) => [lane(c), track(c.sfx ? "SFX" : c.speaker)]),
  );
  if (lanes.size > 16) throw Error("Use up to 16 tracks.");
  const t = { ...timeline(), title: a.title, tracks: [...lanes.values()] };
  const takes: number[] = [];
  await save(t);
  for (const scene of scenes) {
    if (scene.cues.length)
      t.markers.push({ id: uid(), at: duration(t), name: scene.title });
    for (const c of scene.cues) {
      const n = takes.length;
      await progress(2 + Math.floor((n / cues.length) * 70));
      const take =
        a.takes?.[n] ||
        (c.sfx
          ? await effect(c.text, c.seconds, 123 + n)
          : await speech(c.text, cast.get(lane(c)), c.speaker, c.emotion));
      takes.push(take);
      await progress(2 + Math.floor(((n + 1) / cues.length) * 70));
      await insert(
        t,
        lanes.get(lane(c))!.id,
        c.sfx ? "effect" : "speech",
        take,
        duration(t),
        c.text,
      );
      await save(t);
    }
  }
  await save(t, "Approved screenplay");
  const files = a.stems
    ? await render(t, id, true, (n) => progress(73 + Math.floor(n / 4)))
    : [];
  return { project: t.id, takes, files };
}
async function install(model: string) {
  const data = useStudio.getState().data!;
  const runtime = data.tools_runtime || data.drama_runtime || data.asr_runtime;
  switch (model) {
    case "translation":
      await invoke("setup_translation", { folder: null });
      break;
    case "whisper":
      await invoke("setup_asr", { folder: null, runtime: data.asr_runtime });
      break;
    case "moss":
      await setupMoss(null);
      break;
    case "tools":
    case "seed":
      if (!runtime) throw Error("Connect an audio.cpp runtime first.");
      if (model === "tools")
        await invoke("setup_tools", { folder: null, runtime });
      else await invoke("setup_seed", { model: null, runtime });
      break;
    default:
      throw Error("Unknown managed model.");
  }
  return { model, installed: true };
}
export async function executeJob(job: Job, signal: AbortSignal) {
  const { method, args: a, id } = job;
  const progress: Progress = (n) => action("progress", id, n);
  await progress(1);
  const data = useStudio.getState().data!;
  if (
    [
      "audio.generate_speech",
      "audio.generate_dialogue",
      "audio.list_voices",
    ].includes(method)
  )
    await useVoices.getState().refresh();
  switch (method) {
    case "audio.create_workflow":
      return invoke("workflow_save", {
        id: 0,
        revision: 0,
        definition: fromAgent(a),
        checkpoint: null,
      });
    case "audio.list_models":
      return {
        moss: !!data.moss,
        drama: !!data.drama,
        seed: !!data.seed_model,
        tools: !!data.tools_runtime,
        whisper: !!data.asr_root,
        translation: !!data.translation_root,
      };
    case "audio.get_system_status":
      return {
        hardware: await hardware(),
        timelines: await invoke("timeline_list", { project: null }),
      };
    case "audio.install_model":
      return install(a.model);
    case "audio.list_voices":
      return useVoices.getState().items.map((v) => ({
        id: v.id,
        name: v.profile.name,
        reference: v.seconds > 0,
      }));
    case "audio.create_voice_profile":
      return {
        voice: await saveVoice(
          { ...blank, name: a.name, style: a.style ?? "neutral" },
          "",
        ),
      };
    case "audio.generate_speech":
      return { take: await speech(a.text, a.voice) };
    case "audio.generate_sound_effect":
      return { take: await effect(a.prompt, a.seconds) };
    case "audio.generate_dialogue":
      return dialogue(job, progress);
    case "audio.convert_voice": {
      await invoke("convert_clips", {
        ids: [a.clip],
        options: {
          voice: a.voice,
          pitch: a.pitch ?? 0,
          clean: false,
          actor: false,
          steps: 25,
          backend: "vulkan",
        },
      });
      return { converted: a.clip };
    }
    case "audio.isolate_voice":
    case "audio.apply_effect": {
      const recipe = { ...defaults };
      if (method === "audio.isolate_voice") recipe.stem = "vocals";
      else if (a.effect === "denoise") recipe.noise = "fft";
      else if (
        a.effect === "normalize" ||
        a.effect === "reverse" ||
        a.effect === "compressor"
      )
        recipe[a.effect] = true;
      else throw Error("Unsupported effect.");
      const files = await invoke<string[]>("process_audio", {
        job: id,
        paths: [a.path],
        recipe,
      });
      if (!files.length) throw Error("No output folder chosen.");
      return { files };
    }
    case "audio.transcribe": {
      const id = await invoke<number>("transcribe", {
        path: a.path,
        language: a.language ?? "auto",
        speakers: a.speakers ?? false,
      });
      return { id, document: await invoke("transcript_open", { id }) };
    }
    case "audio.align_transcript": {
      const { cues } = await invoke<{ cues: Record<string, unknown>[] }>(
        "transcript_open",
        { id: a.id },
      );
      const cue = cues[a.index];
      if (!cue) throw Error("Unknown transcript cue.");
      const words = await invoke("align_cue", { id: a.id, cue });
      await progress(90);
      cues[a.index] = { ...cue, words, aligned: true };
      await invoke("transcript_save", { id: a.id, cues });
      return { words };
    }
    case "audio.create_project": {
      const t = { ...timeline(), title: a.title };
      await save(t);
      return { project: t.id, tracks: t.tracks };
    }
  }
  if (
    ![
      "audio.open_project",
      "audio.export_mix",
      "audio.add_track",
      "audio.add_clip",
      "audio.update_clip",
    ].includes(method)
  ) {
    const { control } = await import("./studioControl");
    return control(job, signal, progress);
  }
  const t = await invoke<Timeline>("timeline_open", {
    id: a.project,
    revision: null,
  });
  switch (method) {
    case "audio.open_project":
      return t;
    case "audio.export_mix":
      return render(t, id, !!a.stems, progress);
    case "audio.add_track":
      if (t.tracks.length >= 16) throw Error("Track limit reached.");
      t.tracks.push(track(a.name));
      break;
    case "audio.add_clip":
      await insert(t, a.track, a.kind, a.take, a.start, `${a.kind} #${a.take}`);
      break;
    case "audio.update_clip": {
      const c = t.clips.find((c) => c.id === a.clip);
      if (!c) throw Error("Unknown clip.");
      c.start = a.start ?? c.start;
      c.track = a.track ?? c.track;
      c.gain = a.gain ?? c.gain;
      if (
        c.start < 0 ||
        duration(t) > maxTime ||
        c.gain < 0 ||
        c.gain > 200 ||
        !t.tracks.some((row) => row.id === c.track)
      )
        throw Error("Check clip time, track and gain (0–200%).");
      break;
    }
    default:
      throw Error("Unknown tool.");
  }
  await save(t, `Agent job ${id}`);
  window.dispatchEvent(new CustomEvent("agent-timeline", { detail: t.id }));
  return { project: t.id, tracks: t.tracks, clips: t.clips };
}
