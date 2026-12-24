import { invoke } from "@tauri-apps/api/core";

export const draft = {
  voice: null as number | null,
  source: "",
  language: "Auto",
  style: "neutral",
  speed: 1,
  volume: 0,
  dictionary: "",
  normalize: true,
};
export type Draft = typeof draft;
export interface Line {
  text: string;
  pause: number;
  seed: number;
}
export type Script = Draft & { lines: Line[] };
export type Recording = { id: number; recipe: Script; created: number };
export const history = () => invoke<Recording[]>("speech_history");
export const narrate = (
  script: Script,
  retry?: { id: number; index: number },
) => invoke<number>("narrate", { script, retry: retry ?? null });
export const exportSpeech = (id: number, mp3: boolean) =>
  invoke<void>("speech_export", { id, mp3 });
export const speechPreview = (id: number) =>
  invoke<ArrayBuffer>("speech_preview", { id });
export const cancelSpeech = () => invoke<void>("cancel_generation");

// Apply literal whole-term replacements once; dictionary entries cannot inject pause markers.
export function segments(input: Draft, seed: number): Line[] {
  const terms = new Map<string, string>();
  for (const row of input.dictionary.split("\n").filter((r) => r.trim())) {
    const index = row.indexOf("=");
    const key = row.slice(0, index).trim(),
      value = row.slice(index + 1).trim();
    if (index < 1 || !key || !value)
      throw Error("Use one pronunciation per line: term = spoken form.");
    terms.set(key, value);
  }
  const escaped = [...terms.keys()]
    .sort((a, b) => b.length - a.length)
    .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const match = escaped.length
    ? new RegExp(
        `(?<![\\p{L}\\p{N}\\p{M}])(?:${escaped.join("|")})(?![\\p{L}\\p{N}\\p{M}])`,
        "gu",
      )
    : null;
  const locale =
    input.language === "Hindi" || input.language === "Hinglish" ? "hi" : "en";
  const tokenizer = new Intl.Segmenter(locale, { granularity: "sentence" });
  const result: Line[] = [];
  const add = (text: string) => {
    result.push({ text, pause: 0, seed });
  };
  for (const paragraph of input.source
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)) {
    const prev = result.at(-1);
    if (prev) prev.pause ||= 350;
    for (const chunk of paragraph.split(/(\[pause:\d+\])/gi)) {
      const pause = chunk.match(/^\[pause:(\d+)\]$/i);
      if (pause) {
        const last = result.at(-1);
        if (!last || +pause[1] > 5000)
          throw Error("Place pauses of 0–5000 ms after spoken text.");
        last.pause = +pause[1];
        continue;
      }
      if (/\[pause:/i.test(chunk))
        throw Error("Use [pause:500] for a half-second pause.");
      let text = input.normalize
        ? chunk
            .normalize("NFKC")
            .replace(/\s+/g, " ")
            .replace(/[“”]/g, '"')
            .replace(/[‘’]/g, "'")
        : chunk;
      if (match) text = text.replace(match, (key) => terms.get(key)!);
      for (const item of tokenizer.segment(text)) {
        let part = item.segment.trim();
        while ([...part].length > 180) {
          const cut = [...part].slice(0, 180).join("").lastIndexOf(" ");
          if (cut <= 0)
            throw Error("Break up words longer than 180 characters.");
          add(part.slice(0, cut));
          part = part.slice(cut).trim();
        }
        if (part) add(part);
      }
    }
  }
  if (!result.length || result.length > 64)
    throw Error("Use 1–64 sentences per narration.");
  return result;
}
