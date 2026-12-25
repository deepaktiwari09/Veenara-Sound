import { invoke } from "@tauri-apps/api/core";
import { exclusive } from "./engineQueue";
import { save, timelineBuffers } from "./agentJobs";
import { openTimeline } from "./productionAudio";
import { bounce, duration, wav } from "./timeline";
import { template, validateFlow, type Item } from "./workflow";
import { inspect } from "./workflowRunner";
import { project, copyTimeline } from "./interchange";

export async function batch(file: File, kind: string) {
  if (file.size > 1048576) throw Error("CSV exceeds 1 MiB.");
  const items = await invoke<Item[]>("hub_csv", { text: await file.text() });
  const definition = {
    ...template(kind),
    title: file.name.replace(/\.csv$/i, "").slice(0, 80),
    items,
  };
  validateFlow(definition);
  for (const row of items) {
    const { cues } = inspect(row.script);
    if (row.takes.length && row.takes.length !== cues.length)
      throw Error(`${row.name}: include one take ID per cue (0 to generate).`);
  }
  const { id } = await invoke<{ id: number }>("workflow_save", {
    id: 0,
    revision: 0,
    definition,
    checkpoint: [],
  });
  return `Saved ${items.length} inputs as Workflow Studio preset #${id} · ${definition.title}.`;
}
export function handoff(...args: Parameters<typeof exportStems>) {
  return exclusive("Audio mix", () => exportStems(...args));
}
async function exportStems(
  id: string,
  fps: number,
  check: () => void,
  progress: (v: number) => void,
) {
  const t = await openTimeline(id);
  project({ version: 1, timeline: t });
  const buffers = await timelineBuffers(t, async () => check());
  const tracks = t.tracks.filter((r) => t.clips.some((c) => c.track === r.id));
  await invoke("production_reset", { start: true });
  try {
    for (const [i, row] of tracks.entries()) {
      check();
      const { bytes } = wav(await bounce(t, buffers, row.id));
      check();
      await invoke("production_stage", bytes, {
        headers: {
          "x-chapter": "0",
          "x-track": String(t.tracks.indexOf(row) + 1),
        },
      });
      progress((i + 1) / (tracks.length + 1));
    }
    check();
    const path = await invoke<string>("hub_export", {
      document: t,
      ms: duration(t),
      fps,
    });
    return `Saved ${tracks.length} stems and project files in ${path}`;
  } finally {
    await invoke("production_reset", { start: false });
  }
}
export async function restore(files: File[]) {
  const input = files.filter((f) => f.name === "project.json");
  if (input.length !== 1 || input[0].size > 8_000_000)
    throw Error("Select project.json and its .media files together.");
  const { doc, assets } = copyTimeline(
    project(JSON.parse(await input[0].text())),
  );
  const media = new Map(files.map((f) => [f.name, f]));
  for (const key of assets.keys()) {
    const f = media.get(`${key}.media`);
    if (!f?.size || f.size > 160 * 1024 * 1024)
      throw Error(`Missing or invalid ${key}.media`);
  }
  await save({ ...doc, clips: [], video: null });
  try {
    for (const [key, id] of assets) {
      const bytes = await media.get(`${key}.media`)!.arrayBuffer();
      const clips = doc.clips.filter((c) => c.asset === id);
      if (clips.length) {
        const audio = await new OfflineAudioContext(
          2,
          1,
          48000,
        ).decodeAudioData(bytes.slice(0));
        if (
          clips.some(
            (c) => c.offset + c.length > Math.ceil(audio.duration * 1000) + 1,
          )
        )
          throw Error("Clip exceeds source duration.");
      }
      await invoke("timeline_put", new Uint8Array(bytes), {
        headers: { "x-project": doc.id, "x-asset": id },
      });
    }
    await save(doc, "Imported from Integration Hub");
    return doc;
  } catch (e) {
    await invoke("timeline_delete", { id: doc.id });
    throw e;
  }
}
