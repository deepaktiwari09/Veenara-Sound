import { invoke } from "@tauri-apps/api/core";
import { exclusive } from "./engineQueue";
import { effect, speech, insert, save, timelineBuffers } from "./agentJobs";
import {
  bounce,
  clip,
  end,
  maxTime,
  timeline,
  track,
  uid,
  wav,
  type Timeline,
} from "./timeline";
import { role, type Chapter, type Production } from "./production";
import { useVoices } from "./voices";

export const openTimeline = (id: string) =>
  invoke<Timeline>("timeline_open", { id, revision: null });
export async function commit(t: Timeline, revision: string | null = null) {
  await save(t, revision);
  window.dispatchEvent(new CustomEvent("agent-timeline", { detail: t.id }));
}
type Check = () => void;
type Report = (message: string) => void;
async function changeMix(
  p: Production,
  c: Chapter,
  fn: (t: Timeline) => Promise<void>,
) {
  const t = c.timeline ? await openTimeline(c.timeline) : timeline();
  if (!c.timeline) {
    t.title = `${p.title} · ${c.name}`.slice(0, 110);
    t.tracks = [track("Dialogue")];
    await save(t);
    t.tracks = [];
  } else await save(t, "Before Production Suite edit");
  try {
    await fn(t);
    if (!t.tracks.length || t.tracks.length > 16)
      throw Error("Use 1–16 tracks per chapter.");
    await commit(t, "Production Suite");
    c.timeline = t.id;
  } catch (e) {
    if (!c.timeline) await invoke("timeline_delete", { id: t.id });
    throw e;
  }
}
export async function importTracks(
  p: Production,
  c: Chapter,
  files: File[],
  music: boolean,
  check: Check,
) {
  await changeMix(p, c, async (t) => {
    if (files.length + t.tracks.length > 16)
      throw Error("Up to 16 tracks per chapter.");
    for (const f of files) {
      check();
      if (!f.size || f.size > 160 * 1024 * 1024)
        throw Error("Import up to 160 MiB per track.");
      const bytes = await f.arrayBuffer();
      const b = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(
        bytes.slice(0),
      );
      const length = Math.round(b.duration * 1000);
      if (length < 1 || length > maxTime)
        throw Error("Trim source files to five minutes in Audio Tools first.");
      const id = uid();
      const row = track(`${music ? "Music" : "Stem"} · ${f.name}`.slice(0, 70));
      if (music) row.volume = 25;
      await invoke("timeline_put", new Uint8Array(bytes), {
        headers: { "x-project": t.id, "x-asset": id },
      });
      t.tracks.push(row);
      t.clips.push(clip(row.id, id, f.name, 0, length));
    }
  });
  if (!c.lines.some((l) => l.take || l.text.trim()) && !c.managed.length)
    c.stale = false;
}
async function arrange(p: Production, c: Chapter, check: Check) {
  await changeMix(p, c, async (t) => {
    const old = new Set(c.managed);
    const previous = new Set(Object.values(c.lanes));
    // Split and duplicated cues in the editor still refer to the same source.
    const sources = new Set(
      t.clips.filter((o) => old.has(o.id)).map((o) => o.asset),
    );
    t.clips = t.clips.filter((o) => !sources.has(o.asset));
    const lanes: Record<string, string> = {};
    const managed: string[] = [];
    let cursor = 0;
    for (const l of c.lines) {
      check();
      if (!l.take) continue;
      const name = l.sfx ? "SFX" : l.speaker.trim();
      const key = l.sfx ? "fx" : `actor:${role(name)}`;
      let row = t.tracks.find((r) => r.id === (lanes[key] ?? c.lanes[key]));
      if (!row) {
        row = track(name);
        t.tracks.push(row);
      }
      lanes[key] = row.id;
      await insert(
        t,
        row.id,
        l.sfx ? "effect" : "speech",
        l.take,
        cursor,
        l.text || `${name} #${l.take}`,
      );
      const added = t.clips.at(-1)!;
      managed.push(added.id);
      cursor = end(added) + p.gap;
    }
    t.tracks = t.tracks.filter(
      (r) => !previous.has(r.id) || t.clips.some((o) => o.track === r.id),
    );
    if (!t.clips.length)
      throw Error(`Add dialogue or imported tracks to ${c.name}.`);
    c.lanes = lanes;
    c.managed = managed;
  });
  c.stale = false;
}
export async function build(
  p: Production,
  chapters: Chapter[],
  persist: () => Promise<void>,
  check: Check,
  report: Report,
) {
  await useVoices.getState().refresh();
  for (const c of chapters) {
    check();
    if (c.timeline && !c.stale) {
      await openTimeline(c.timeline);
      continue;
    }
    for (const [i, l] of c.lines.entries()) {
      if (!l.take && !l.text.trim()) continue;
      if (!l.sfx && !l.speaker.trim())
        throw Error(`Name the speaker for cue ${i + 1}.`);
      if (l.take) continue;
      check();
      report(
        `${c.name} · ${l.sfx ? "SFX" : l.speaker} · ${i + 1}/${c.lines.length}`,
      );
      l.take = l.sfx
        ? await effect(l.text, l.seconds, 123 + i)
        : await speech(
            l.text,
            p.cast[role(l.speaker)] || undefined,
            l.speaker,
            l.style,
          );
      await persist();
    }
    check();
    report(`Arranging ${c.name}…`);
    await arrange(p, c, check);
    await persist();
  }
}
export async function previewChapter(id: string) {
  const t = await openTimeline(id);
  return wav(await bounce(t, await timelineBuffers(t, async () => {}))).bytes;
}
export async function exportProduction(
  p: Production,
  check: Check,
  report: Report,
) {
  if (p.chapters.some((c) => c.stale || !c.timeline))
    throw Error("Build all chapters before export.");
  await invoke("production_reset", { start: true });
  try {
    for (const [index, c] of p.chapters.entries()) {
      check();
      report(`Rendering ${index + 1}/${p.chapters.length} · ${c.name}`);
      const t = await openTimeline(c.timeline!);
      const buffers = await timelineBuffers(t, async () => check());
      const rows =
        p.format === "stems"
          ? t.tracks.filter((r) => t.clips.some((o) => o.track === r.id))
          : [undefined];
      if (!rows.length) throw Error(`Empty chapter: ${c.name}`);
      for (const row of rows) {
        check();
        const { bytes } = await exclusive("Audio mix", async () => {
          check();
          return wav(await bounce(t, buffers, row?.id));
        });
        await invoke("production_stage", bytes, {
          headers: {
            "x-chapter": String(index),
            "x-track": String(row ? t.tracks.indexOf(row) + 1 : 0),
          },
        });
      }
    }
    check();
    report("Encoding production…");
    return await invoke<string>("production_finish", {
      title: p.title,
      names: p.chapters.map((c) => c.name),
      preset: p.format,
    });
  } finally {
    await invoke("production_reset", { start: false });
  }
}
