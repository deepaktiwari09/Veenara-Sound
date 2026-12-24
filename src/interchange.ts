import type { Timeline, Point } from "./timeline";

export const drivers = {
  mcp: ["MCP", "http://127.0.0.1:8000/mcp"],
  comfy: ["ComfyUI", "http://127.0.0.1:8188/prompt"],
  ollama: ["Ollama", "http://127.0.0.1:11434/api/chat"],
  openai: ["OpenAI compatible", "http://127.0.0.1:1234/v1/chat/completions"],
} as const;
export type Driver = keyof typeof drivers;
export type Plugin = {
  version: 1;
  name: string;
  driver: Driver;
  endpoint: string;
  model: string;
  input: string;
  enabled: boolean;
};
export function profile(driver: Driver): Plugin {
  const [name, endpoint] = drivers[driver];
  return {
    version: 1,
    name,
    driver,
    endpoint,
    model: "",
    input: driver === "mcp" ? "{}" : "",
    enabled: true,
  };
}
export function plugin(raw: Plugin): Plugin {
  if (
    raw?.version !== 1 ||
    typeof raw.driver !== "string" ||
    !Object.hasOwn(drivers, raw.driver) ||
    typeof raw.name !== "string" ||
    !raw.name.trim() ||
    raw.name.length > 80 ||
    typeof raw.endpoint !== "string" ||
    typeof raw.model !== "string" ||
    typeof raw.input !== "string" ||
    raw.input.length > 1048576 ||
    typeof raw.enabled !== "boolean"
  )
    throw Error("Expected a v1 connector manifest.");
  const url = new URL(raw.endpoint);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.password ||
    url.username ||
    url.search ||
    url.hash
  )
    throw Error("Use http://127.0.0.1:port/path without credentials or query.");
  return {
    version: 1,
    name: raw.name.trim(),
    driver: raw.driver,
    endpoint: url.href,
    model: raw.model,
    input: raw.input,
    enabled: raw.enabled,
  };
}
export function openCode(exe: string) {
  return {
    $schema: "https://opencode.ai/config.json",
    mcp: {
      servers: {
        studio: { type: "local", protocol: "legacy", command: [exe, "--mcp"] },
      },
    },
  };
}

const number = (x: number, min: number, max: number) =>
  Number.isFinite(x) && x >= min && x <= max;
const time = (x: number) => Number.isInteger(x) && number(x, 0, 300000);
const text = (s: string) => typeof s === "string";
const uuid = (s: string) =>
  text(s) && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(s);
const points = (rows: Point[], min: number, max: number) =>
  Array.isArray(rows) &&
  rows.every(
    (p, i) =>
      time(p.at) && number(p.value, min, max) && (!i || rows[i - 1].at <= p.at),
  );
export function project(
  raw: { version: number; timeline: Timeline },
  allowEmpty = false,
) {
  const t = raw?.timeline;
  if (
    raw?.version !== 1 ||
    !t ||
    !text(t.title) ||
    !t.title.trim() ||
    !Array.isArray(t.tracks) ||
    !number(t.tracks.length, 1, 16) ||
    !Array.isArray(t.clips) ||
    (!allowEmpty && !t.clips.length) ||
    !Array.isArray(t.markers) ||
    !Array.isArray(t.captions)
  )
    throw Error("Choose a Studio v1 project.json.");
  const ids = new Set<string>();
  for (const row of [...t.tracks, ...t.clips, ...t.markers, ...t.captions]) {
    if (!uuid(row?.id) || ids.has(row.id))
      throw Error("Missing or duplicate timeline ID.");
    ids.add(row.id);
  }
  for (const r of t.tracks)
    if (
      !text(r.name) ||
      typeof r.mute !== "boolean" ||
      typeof r.solo !== "boolean" ||
      !number(r.volume, 0, 200) ||
      !number(r.pan, -100, 100) ||
      !points(r.levels, 0, 200) ||
      !points(r.pans, -100, 100)
    )
      throw Error("Invalid track or automation.");
  for (const c of t.clips)
    if (
      !text(c.name) ||
      !uuid(c.asset) ||
      !t.tracks.some((r) => r.id === c.track) ||
      !time(c.start) ||
      !time(c.length) ||
      !c.length ||
      !time(c.offset) ||
      !time(c.start + c.length) ||
      !number(c.gain, 0, 200) ||
      !points(c.env, 0, 1)
    )
      throw Error("Invalid clip, track or timing.");
  if (
    t.markers.some((m) => !text(m.name) || !time(m.at)) ||
    t.captions.some(
      (c) =>
        !text(c.text) || !time(c.start) || !time(c.end) || c.end <= c.start,
    )
  )
    throw Error("Invalid markers or captions.");
  if (
    t.video !== null &&
    (!t.video ||
      !uuid(t.video.asset) ||
      !text(t.video.type) ||
      !text(t.video.name) ||
      !time(t.video.duration))
  )
    throw Error("Invalid reference video.");
  return t;
}
export function copyTimeline(t: Timeline) {
  const assets = new Map<string, string>();
  for (const id of new Set([
    ...t.clips.map((c) => c.asset),
    ...(t.video ? [t.video.asset] : []),
  ]))
    assets.set(id, crypto.randomUUID());
  const doc = structuredClone(t);
  doc.id = crypto.randomUUID();
  for (const c of doc.clips) c.asset = assets.get(c.asset)!;
  if (doc.video) doc.video.asset = assets.get(doc.video.asset)!;
  return { doc, assets };
}
