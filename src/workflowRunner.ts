import { invoke } from "@tauri-apps/api/core";
import { effect, speech, takeBytes, insert, save, render } from "./agentJobs";
import { parse, identity, type Cue } from "./screenplay";
import { track, timeline, duration, type Timeline } from "./timeline";
import { useVoices } from "./voices";
import {
  enabled,
  nextStep,
  stages,
  validateFlow,
  type Flow,
  type Checkpoint,
} from "./workflow";

export function inspect(script: string) {
  const scenes = parse(script);
  const cues = scenes.flatMap((s) => s.cues);
  if (cues.length > 128) throw Error("Use up to 128 cues per input.");
  const characters = [
    ...new Set(cues.filter((c) => !c.sfx).map((c) => identity(c.speaker))),
  ];
  return { scenes, cues, characters, effects: cues.some((c) => c.sfx) };
}
async function gain(c: Cue, take: number, db: number) {
  const bytes = await takeBytes(c.sfx ? "effect" : "speech", take);
  const buffer = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(
    bytes,
  );
  let peak = 0;
  for (let i = 0; i < buffer.numberOfChannels; i++) {
    const data = buffer.getChannelData(i);
    for (let j = 0; j < data.length; j++)
      peak = Math.max(peak, Math.abs(data[j]));
  }
  if (!peak) throw Error(`Silent take #${take}.`);
  return Math.min(200, Math.round((100 * 10 ** (db / 20)) / peak));
}
type Run = {
  id: number;
  flow: Flow;
  points: Checkpoint[];
  single: boolean;
  persist: () => Promise<void>;
  canceled: () => boolean;
  report: (item: number, message: string) => void;
};
export async function executeFlow({
  id,
  flow,
  points,
  single,
  persist,
  canceled,
  report,
}: Run) {
  const order = validateFlow(flow);
  const check = () => {
    if (canceled()) throw Error("Stopped at the last checkpoint.");
  };
  await useVoices.getState().refresh();
  for (const [i, item] of flow.items.entries()) {
    const cp = points[i];
    while (true) {
      const n = nextStep(order, cp);
      if (!n) break;
      const label = `${item.name} · ${stages[n.kind]}`;
      report(i, label);
      delete cp.error;
      try {
        check();
        const { scenes, cues, characters, effects } = inspect(item.script);
        if (item.takes.length && item.takes.length !== cues.length)
          throw Error("Supply one take ID per cue, or leave all blank.");
        if (
          !enabled(n, characters.length, effects) ||
          (n.kind === "cast" && cp.skipped.includes("characters")) ||
          (n.kind === "speech" && cp.skipped.includes("cast")) ||
          ((n.kind === "mix" || n.kind === "stems") && !cp.project)
        ) {
          cp.skipped.push(n.kind);
        } else {
          switch (n.kind) {
            case "input":
              cp.takes = cues.map(() => 0);
              cp.gains = cues.map(() => 0);
              break;
            case "characters":
              cp.characters = characters;
              break;
            case "cast": {
              const voices = useVoices.getState().items;
              const assigned = new Map(
                Object.entries(flow.voices).map(([k, v]) => [identity(k), v]),
              );
              cp.assigned = Object.fromEntries(
                cp.characters.map((k) => {
                  const voice = assigned.get(k);
                  if (voice && !voices.some((v) => v.id === voice))
                    throw Error(`Missing voice #${voice} for ${k}.`);
                  return [k, voice ?? 0];
                }),
              );
              break;
            }
            case "speech":
            case "effects":
              for (const [j, c] of cues.entries()) {
                if (c.sfx !== (n.kind === "effects") || cp.takes[j]) continue;
                check();
                report(i, `${label} · cue ${j + 1}/${cues.length}`);
                const linked = item.takes[j];
                if (linked)
                  await takeBytes(c.sfx ? "effect" : "speech", linked);
                cp.takes[j] =
                  linked ||
                  (c.sfx
                    ? await effect(c.text, flow.seconds, 123 + j)
                    : await speech(
                        c.text,
                        cp.assigned[identity(c.speaker)] || undefined,
                        c.speaker,
                        c.emotion,
                      ));
                await persist();
              }
              break;
            case "normalize":
              for (const [j, c] of cues.entries()) {
                if (!cp.takes[j] || cp.gains[j]) continue;
                check();
                cp.gains[j] = await gain(c, cp.takes[j], flow.peak);
                await persist();
              }
              break;
            case "arrange": {
              const lane = (c: Cue) => (c.sfx ? "" : identity(c.speaker));
              const lanes = new Map(
                cues
                  .filter((_, j) => cp.takes[j])
                  .map((c) => [lane(c), track(c.sfx ? "SFX" : c.speaker)]),
              );
              if (!lanes.size) {
                cp.skipped.push(n.kind);
                break;
              }
              if (lanes.size > 16) throw Error("Use up to 16 audio tracks.");
              const t = {
                ...timeline(),
                title: item.name,
                tracks: [...lanes.values()],
              };
              await save(t);
              try {
                let j = 0;
                for (const scene of scenes) {
                  let marked = false;
                  for (const c of scene.cues) {
                    const idx = j++;
                    if (!cp.takes[idx]) continue;
                    check();
                    const start = duration(t) + (t.clips.length ? flow.gap : 0);
                    if (!marked) {
                      t.markers.push({
                        id: crypto.randomUUID(),
                        at: start,
                        name: scene.title,
                      });
                      marked = true;
                    }
                    await insert(
                      t,
                      lanes.get(lane(c))!.id,
                      c.sfx ? "effect" : "speech",
                      cp.takes[idx],
                      start,
                      c.text,
                    );
                    t.clips.at(-1)!.gain = cp.gains[idx] || 100;
                  }
                }
                await save(t, `Workflow ${id} · input ${i + 1}`);
                cp.project = t.id;
              } catch (e) {
                await invoke("timeline_delete", { id: t.id });
                throw e;
              }
              break;
            }
            case "mix":
            case "stems": {
              const t = await invoke<Timeline>("timeline_open", {
                id: cp.project,
                revision: null,
              });
              await render(t, id, n.kind === "stems", async () => check(), {
                item: i + 1,
                skip: cp.exported ?? 0,
                written: async (path) => {
                  cp.files.push(path);
                  cp.exported = (cp.exported ?? 0) + 1;
                  await persist();
                },
              });
              delete cp.exported;
              break;
            }
          }
          if (!cp.skipped.includes(n.kind)) cp.done.push(n.kind);
        }
        await persist();
        if (single) return;
      } catch (e) {
        cp.error = canceled()
          ? "Stopped at the last checkpoint."
          : `${label}: ${String(e)}`;
        await persist();
        throw Error(cp.error);
      }
    }
  }
}
