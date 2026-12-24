// Times in the document are integer milliseconds; only Web Audio uses seconds.
export const maxTime = 300000,
  rate = 48000;
export const uid = () => crypto.randomUUID() as string;
export const clamp = (x: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, x));
export type Point = { at: number; value: number };
export type Track = {
  id: string;
  name: string;
  mute: boolean;
  solo: boolean;
  volume: number;
  pan: number;
  levels: Point[];
  pans: Point[];
};
export type Clip = {
  id: string;
  track: string;
  asset: string;
  name: string;
  start: number;
  offset: number;
  length: number;
  env: Point[];
  gain: number;
};
export type Caption = { id: string; start: number; end: number; text: string };
export type Timeline = {
  id: string;
  title: string;
  tracks: Track[];
  clips: Clip[];
  markers: { id: string; at: number; name: string }[];
  captions: Caption[];
  video: null | { asset: string; name: string; duration: number; type: string };
};
export function track(name: string): Track {
  return {
    id: uid(),
    name,
    mute: false,
    solo: false,
    volume: 100,
    pan: 0,
    levels: [],
    pans: [],
  };
}
export function timeline(): Timeline {
  return {
    id: uid(),
    title: "Untitled mix",
    tracks: [
      "Narrator",
      "Character 1",
      "Character 2",
      "SFX",
      "Ambience",
      "Music",
    ].map(track),
    clips: [],
    markers: [],
    captions: [],
    video: null,
  };
}
export function clip(
  track: string,
  asset: string,
  name: string,
  start: number,
  length: number,
): Clip {
  return {
    id: uid(),
    track,
    asset,
    name,
    start,
    length,
    offset: 0,
    env: [],
    gain: 100,
  };
}
export const end = (c: Clip) => c.start + c.length;
export const duration = (t: Timeline) =>
  Math.max(
    0,
    t.video?.duration || 0,
    ...t.clips.map(end),
    ...t.captions.map((c) => c.end),
  );
export const clock = (ms: number) =>
  `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${((ms % 60000) / 1000).toFixed(3).padStart(6, "0")}`;
export function point(points: Point[], at: number, value: number) {
  return [...points.filter((p) => p.at !== at), { at, value }].sort(
    (a, b) => a.at - b.at,
  );
}
export function valueAt(points: Point[], at: number, base: number) {
  const i = points.findIndex((p) => p.at >= at);
  if (i < 0) return points.at(-1)?.value ?? base;
  const a = points[i - 1] ?? { at: 0, value: base },
    b = points[i];
  return b.at === a.at
    ? b.value
    : a.value + ((b.value - a.value) * (at - a.at)) / (b.at - a.at);
}
export function fade(c: Clip, inside: number, outside: number): Clip {
  const a = clamp(inside, 0, c.length),
    b = clamp(outside, 0, c.length - a);
  let env: Point[] = [];
  if (a)
    env = [
      { at: 0, value: 0 },
      { at: a, value: 1 },
    ];
  if (b) env = [...point(env, c.length - b, 1), { at: c.length, value: 0 }];
  return { ...c, env };
}
export function fades(c: Clip) {
  const e = c.env;
  return [
    e[0]?.value === 0 ? e[1]?.at || 0 : 0,
    e.at(-1)?.value === 0 ? c.length - (e.at(-2)?.at ?? c.length) : 0,
  ];
}
export function split(c: Clip, at: number): [Clip, Clip] {
  const n = at - c.start;
  if (n <= 0 || n >= c.length)
    throw Error("Place the playhead inside the selected clip.");
  const v = valueAt(c.env, n, 1);
  const left = c.env.filter((p) => p.at < n);
  const right = c.env
    .filter((p) => p.at > n)
    .map((p) => ({ ...p, at: p.at - n }));
  return [
    { ...c, length: n, env: c.env.length ? point(left, n, v) : [] },
    {
      ...c,
      id: uid(),
      start: at,
      length: c.length - n,
      offset: c.offset + n,
      env: c.env.length ? point(right, 0, v) : [],
    },
  ];
}
export function trim(
  c: Clip,
  start: number,
  stop: number,
  sourceLength: number,
) {
  const a = clamp(start, Math.max(0, c.start - c.offset), end(c) - 1);
  const b = clamp(
    stop,
    a + 1,
    Math.min(maxTime, c.start - c.offset + sourceLength),
  );
  const [fi, fo] = fades(c);
  return fade(
    { ...c, start: a, offset: c.offset + a - c.start, length: b - a },
    fi,
    fo,
  );
}
export function crossfade(a: Clip, b: Clip, ms: number): [Clip, Clip] {
  const n = Math.min(ms, a.length, b.length);
  if (n < 1) throw Error("Enter a positive crossfade duration.");
  const [fi] = fades(a),
    [, fo] = fades(b);
  if (end(a) - n + b.length > maxTime)
    throw Error("Crossfade would exceed five minutes.");
  return [
    fade(a, Math.min(a.length - n, fi), n),
    fade({ ...b, start: end(a) - n }, n, fo),
  ];
}
export function snap(at: number, targets: number[], px: number) {
  let best = Math.round(at / 100) * 100;
  for (const target of targets)
    if (Math.abs(target - at) < Math.abs(best - at)) best = target;
  return Math.abs(best - at) * px <= 7000 ? best : Math.round(at);
}
export function captions(text: string): Caption[] {
  const time = (v: string) =>
    v
      .replace(",", ".")
      .split(":")
      .reduce((t, n) => t * 60 + Number(n), 0);
  const rows: Caption[] = [];
  for (const block of text.replace(/\r/g, "").split(/\n[ \t]*\n/)) {
    const lines = block.trim().split("\n");
    const i = lines.findIndex((s) => s.includes("-->"));
    if (i < 0) continue;
    const m = lines[i].match(/^([\d:.,]+)\s*-->\s*([\d:.,]+)/);
    if (!m) throw Error("Invalid subtitle timestamp.");
    const start = Math.round(time(m[1]) * 1000),
      end = Math.round(time(m[2]) * 1000);
    const body = lines
      .slice(i + 1)
      .join("\n")
      .trim();
    if (!(start >= 0 && end > start && end <= maxTime && body))
      throw Error("Check subtitle text and times (maximum 5 minutes).");
    rows.push({ id: uid(), start, end, text: body });
  }
  if (!rows.length || rows.length > 1000)
    throw Error("Import 1–1000 SRT or WebVTT cues.");
  return rows;
}

export type Sources = Map<string, AudioBuffer>;
function automate(
  param: AudioParam,
  points: Point[],
  base: number,
  scale: number,
  offset: number,
  when: number,
) {
  param.setValueAtTime(valueAt(points, offset, base) * scale, when);
  for (const p of points)
    if (p.at > offset)
      param.linearRampToValueAtTime(
        p.value * scale,
        when + (p.at - offset) / 1000,
      );
}
// Live transport, clip bounces and full-length stems share the same graph.
export function schedule(
  ctx: BaseAudioContext,
  t: Timeline,
  buffers: Sources,
  from: number,
  when: number,
  stem?: string,
) {
  const solo = t.tracks.some((tr) => tr.solo);
  const sources: AudioBufferSourceNode[] = [];
  for (const tr of t.tracks) {
    if (stem ? tr.id !== stem : tr.mute || (solo && !tr.solo)) continue;
    const gain = ctx.createGain(),
      pan = ctx.createStereoPanner();
    automate(gain.gain, tr.levels, tr.volume, 0.01, from, when);
    automate(pan.pan, tr.pans, tr.pan, 0.01, from, when);
    gain.connect(pan).connect(ctx.destination);
    for (const c of t.clips) {
      if (c.track !== tr.id || end(c) <= from) continue;
      const buffer = buffers.get(c.asset);
      if (!buffer) throw Error(`Missing audio: ${c.name}`);
      const skip = Math.max(0, from - c.start),
        start = when + Math.max(0, c.start - from) / 1000;
      const src = ctx.createBufferSource(),
        level = ctx.createGain();
      src.buffer = buffer;
      automate(level.gain, c.env, 1, c.gain / 100, skip, start);
      src.connect(level).connect(gain);
      src.start(start, (c.offset + skip) / 1000, (c.length - skip) / 1000);
      sources.push(src);
    }
  }
  return sources;
}
export async function bounce(t: Timeline, buffers: Sources, stem?: string) {
  const ms = duration(t);
  if (!ms || ms > maxTime) throw Error("Use a timeline up to five minutes.");
  const ctx = new OfflineAudioContext(2, ms * 48, rate);
  if (!schedule(ctx, t, buffers, 0, 0, stem).length)
    throw Error("No active audio clips to export.");
  return ctx.startRendering();
}
export function wav(buffer: AudioBuffer) {
  const a = buffer.getChannelData(0),
    b = buffer.getChannelData(1);
  const bytes = new Uint8Array(44 + 4 * buffer.length),
    view = new DataView(bytes.buffer);
  const text = (i: number, s: string) =>
    bytes.set(new TextEncoder().encode(s), i);
  text(0, "RIFF");
  text(8, "WAVEfmt ");
  text(36, "data");
  for (const [i, v] of [
    [4, bytes.length - 8],
    [16, 16],
    [24, rate],
    [28, rate * 4],
    [40, bytes.length - 44],
  ])
    view.setUint32(i, v, true);
  for (const [i, v] of [
    [20, 1],
    [22, 2],
    [32, 4],
    [34, 16],
  ])
    view.setUint16(i, v, true);
  let peak = 0;
  for (let i = 0; i < a.length; i++)
    peak = Math.max(peak, Math.abs(a[i]), Math.abs(b[i]));
  const scale = 32767 / Math.max(1, peak);
  for (let i = 0; i < a.length; i++) {
    view.setInt16(44 + 4 * i, Math.round(a[i] * scale), true);
    view.setInt16(46 + 4 * i, Math.round(b[i] * scale), true);
  }
  return { bytes, peak };
}
