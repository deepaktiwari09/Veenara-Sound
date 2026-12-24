export const formats = {
  m4b: "Audiobook · chaptered M4B",
  mp3: "Podcast · MP3 192 kbps",
  wav: "Video master · WAV 48 kHz",
  m4a: "Social · AAC 192 kbps",
  flac: "Lossless · FLAC",
  stems: "Isolated tracks · WAV",
};
export const templates = {
  audiobook: {
    name: "Audiobook",
    unit: "Chapter",
    format: "m4b",
    gap: 500,
    roles: ["Narrator"],
    hint: "Import prose with # chapter headings. Each paragraph becomes a narration cue.",
  },
  podcast: {
    name: "Podcast",
    unit: "Segment",
    format: "mp3",
    gap: 220,
    roles: ["Host", "Guest"],
    hint: "Alternate hosts and guests, or import separate microphone stems.",
  },
  youtube: {
    name: "YouTube narration",
    unit: "Section",
    format: "wav",
    gap: 250,
    roles: ["Presenter"],
    hint: "Build a narration track for each section of your edit.",
  },
  shorts: {
    name: "Shorts & Reels",
    unit: "Short",
    format: "m4a",
    gap: 80,
    roles: ["Presenter"],
    hint: "Keep the hook, story and payoff close together.",
    target: 60,
  },
  documentary: {
    name: "Documentary",
    unit: "Sequence",
    format: "wav",
    gap: 400,
    roles: ["Narrator", "Interview"],
    hint: "Layer interview audio and field recordings under narration.",
  },
  animation: {
    name: "Animation dialogue",
    unit: "Scene",
    format: "stems",
    gap: 120,
    roles: ["Actor A", "Actor B"],
    hint: "Assign character voices and export separate dialogue and effects tracks.",
  },
  ad: {
    name: "Advertisement",
    unit: "Spot",
    format: "wav",
    gap: 100,
    roles: ["Announcer"],
    hint: "Build alternative spots and check each against the 30-second target.",
    target: 30,
  },
  game: {
    name: "Game audio",
    unit: "Asset",
    format: "flac",
    gap: 0,
    roles: ["Player", "NPC"],
    hint: "Use one asset per unit for individually named exports, or group character lines.",
  },
} as const;
export type Category = keyof typeof templates;
export type Line = {
  id: string;
  speaker: string;
  text: string;
  style: string;
  sfx: boolean;
  seconds: number;
  take: number;
};
export type Chapter = {
  id: string;
  name: string;
  lines: Line[];
  timeline?: string;
  managed: string[];
  lanes: Record<string, string>;
  stale: boolean;
};
export type Production = {
  title: string;
  category: Category;
  format: keyof typeof formats;
  gap: number;
  chapters: Chapter[];
  cast: Record<string, number>;
};
export const role = (name: string) =>
  name.trim().normalize("NFC").toUpperCase();
export function line(speaker: string, text = "", sfx = false): Line {
  return {
    id: crypto.randomUUID(),
    speaker,
    text,
    sfx,
    style: "",
    seconds: 3,
    take: 0,
  };
}
export function chapter(category: Category, index: number): Chapter {
  const t = templates[category];
  return {
    id: crypto.randomUUID(),
    name: `${t.unit} ${index + 1}`,
    lines: t.roles.map((name) => line(name)),
    managed: [],
    lanes: {},
    stale: true,
  };
}
export function create(category: Category): Production {
  const t = templates[category];
  return {
    title: `New ${t.name}`,
    category,
    format: t.format,
    gap: t.gap,
    chapters: [chapter(category, 0)],
    cast: {},
  };
}
export function prose(source: string, category: Category, filename: string) {
  const rows: Chapter[] = [];
  let current: Chapter | undefined;
  const begin = (name: string) => {
    current = chapter(category, rows.length);
    current.name = name.trim().slice(0, 100) || current.name;
    current.lines = [];
    rows.push(current);
  };
  for (const block of source
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/^(#{1,3}\s+.+)$/gm, "\n\n$1\n\n")
    .split(/\n\s*\n/)) {
    const text = block.trim();
    if (!text) continue;
    if (/^#{1,3}\s/.test(text)) {
      begin(text.replace(/^#+\s+/, ""));
      continue;
    }
    if (!current) begin(filename);
    current!.lines.push(
      line(templates[category].roles[0], text.replace(/\n/g, " ")),
    );
  }
  if (!rows.length || rows.some((c) => !c.lines.length))
    throw Error("Add text under each heading.");
  return rows;
}
export function move<T>(items: T[], index: number, delta: number) {
  const dest = index + delta;
  if (index < 0 || index >= items.length || dest < 0 || dest >= items.length)
    return items;
  const next = items.slice();
  next.splice(dest, 0, ...next.splice(index, 1));
  return next;
}
export function assign(doc: Production, name: string, id: number): Production {
  const key = role(name);
  const cast = { ...doc.cast, [key]: id };
  return {
    ...doc,
    cast,
    chapters: doc.chapters.map((c) => {
      if (!c.lines.some((l) => !l.sfx && role(l.speaker) === key)) return c;
      return {
        ...c,
        stale: true,
        lines: c.lines.map((l) =>
          !l.sfx && role(l.speaker) === key ? { ...l, take: 0 } : l,
        ),
      };
    }),
  };
}
export function validate(p: Production) {
  if (!p.title.trim() || !p.chapters.length || p.chapters.length > 128)
    throw Error("Name the production and use 1–128 chapters.");
  if (!Number.isInteger(p.gap) || p.gap < 0 || p.gap > 5000)
    throw Error("Set a gap of 0–5000 ms.");
  for (const c of p.chapters) {
    if (!c.name.trim() || c.lines.length > 128)
      throw Error("Name each chapter and use up to 128 cues per chapter.");
    if (c.lines.some((l) => l.text.length > 12000))
      throw Error(
        `Break long paragraphs in ${c.name} into cues of up to 12,000 characters.`,
      );
    if (
      c.lines.some(
        (l) =>
          l.sfx &&
          (!Number.isInteger(l.seconds) || l.seconds < 1 || l.seconds > 30),
      )
    )
      throw Error(`Choose 1–30 seconds for effects in ${c.name}.`);
  }
}
