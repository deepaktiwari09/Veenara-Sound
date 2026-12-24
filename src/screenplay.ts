export type Cue = {
  id: string;
  sfx: boolean;
  speaker: string;
  emotion: string;
  text: string;
  gap: number;
  gain: number;
  overlay: boolean;
  seconds: number;
  take: number;
  stamp: string;
  attempt: number;
};
export type Scene = { id: string; title: string; cues: Cue[] };
export type Book = {
  id: string;
  title: string;
  scenes: Scene[];
  cast: Record<string, number>;
};
export const identity = (speaker: string) =>
  speaker.trim().normalize("NFC").toUpperCase();
export const scene = (title: string): Scene => ({
  id: crypto.randomUUID(),
  title,
  cues: [],
});
export const book = (): Book => ({
  id: crypto.randomUUID(),
  title: "Untitled screenplay",
  scenes: [scene("Scene 01")],
  cast: {},
});
export function cue(sfx = false, speaker = "", emotion = "", text = ""): Cue {
  return {
    id: crypto.randomUUID(),
    sfx,
    speaker,
    emotion,
    text,
    gap: 0,
    gain: 0,
    overlay: false,
    seconds: 3,
    take: 0,
    stamp: "",
    attempt: 0,
  };
}
export function signature(c: Cue, cast: Book["cast"]) {
  return JSON.stringify(
    c.sfx
      ? [c.text, c.seconds]
      : [
          c.text,
          identity(c.speaker),
          c.emotion,
          cast[identity(c.speaker)] || 0,
        ],
  );
}
export function speakers(b: Book) {
  return [
    ...new Set(
      b.scenes
        .flatMap((s) =>
          s.cues.filter((c) => !c.sfx).map((c) => identity(c.speaker)),
        )
        .filter(Boolean),
    ),
  ];
}
// Keep the fallback voice stable when scenes or speakers change order.
export function characterSeed(name: string) {
  return Array.from(identity(name)).reduce(
    (seed, ch) => (seed * 31 + ch.codePointAt(0)!) % 2147483647,
    123,
  );
}
// Match repeated lines in occurrence order, only within the same named scene.
export function rebuild(text: string, previous: Scene[]) {
  const unused = previous.slice();
  const key = (c: Cue) =>
    JSON.stringify([
      c.sfx,
      identity(c.speaker),
      c.emotion,
      c.text.replace(/\r?\n/g, " "),
    ]);
  return parse(text).map((s) => {
    const index = unused.findIndex((old) => old.title === s.title);
    if (index < 0) return s;
    const [old] = unused.splice(index, 1);
    const cues = old.cues.slice();
    return {
      ...s,
      id: old.id,
      cues: s.cues.map((c) => {
        const i = cues.findIndex((row) => key(row) === key(c));
        return i < 0 ? c : cues.splice(i, 1)[0];
      }),
    };
  });
}
export const styles = [
  "neutral",
  "happy",
  "sad",
  "excited",
  "whispering",
  "scared",
];
export function direction(emotion: string, fallback = "neutral") {
  const value = emotion.trim().toLowerCase() || fallback;
  if (value === "scared" || value === "afraid")
    return { style: "whispering", speed: 1.12 };
  if (value === "whisper") return { style: "whispering", speed: 1 };
  return { style: styles.includes(value) ? value : "neutral", speed: 1 };
}
export function parse(text: string): Scene[] {
  const scenes: Scene[] = [];
  let line: Cue | undefined;
  function append(c: Cue) {
    if (!scenes.length) scenes.push(scene("Scene 01"));
    scenes.at(-1)!.cues.push(c);
  }
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const row = raw.trim();
    if (!row) continue;
    const heading = row.match(/^scene\s+(\d+)(?:\s*[:—–-]?\s*(.*))?$/i);
    const effect = row.match(/^\[sfx:\s*(.+)\]$/i);
    const speech = row.match(
      /^([^:()[\]]{1,80}?)(?:\s*\(([^()]+)\))?\s*:\s*(.*)$/u,
    );
    if (heading) {
      scenes.push(scene(heading[2] || `Scene ${heading[1]}`));
      line = undefined;
    } else if (effect) {
      append(cue(true, "", "", effect[1].trim()));
      line = undefined;
    } else if (speech) {
      line = cue(false, speech[1].trim(), speech[2]?.trim(), speech[3]);
      append(line);
    } else if (line && !/^\[sfx:/i.test(row)) {
      line.text += (line.text ? "\n" : "") + row;
    } else
      throw Error(
        `Line ${i + 1}: use NAME (emotion): dialogue, SCENE 01 — title or [SFX: prompt].`,
      );
  }
  const all = scenes.flatMap((s) => s.cues);
  if (!all.length || all.some((c) => !c.text.trim()))
    throw Error("Add dialogue or an effect prompt to each cue.");
  if (scenes.length > 100 || scenes.some((s) => s.cues.length > 128))
    throw Error("Use up to 100 scenes with 128 cues each.");
  return scenes;
}
export function screenplay(scenes: Scene[]) {
  return scenes
    .map((s, i) =>
      [
        `SCENE ${String(i + 1).padStart(2, "0")} — ${s.title}`,
        ...s.cues.map((c) =>
          c.sfx
            ? `[SFX: ${c.text.replace(/\s+/g, " ")}]`
            : `${c.speaker.trim()}${c.emotion ? ` (${c.emotion})` : ""}: ${c.text.replace(/\r?\n/g, " ")}`,
        ),
      ].join("\n\n"),
    )
    .join("\n\n");
}
export function move<T>(items: T[], at: number, delta: number) {
  const copy = items.slice();
  copy.splice(at + delta, 0, ...copy.splice(at, 1));
  return copy;
}
