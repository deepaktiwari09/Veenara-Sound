import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { Draft } from "./narration";

export const blank = {
  name: "",
  description: "",
  folder: "",
  tags: "",
  language: "Auto",
  style: "neutral",
  speed: 1,
  volume: 0,
  seed: 123,
  authorization: "",
  transcript: "",
};
export type Profile = typeof blank;
export type Voice = {
  id: number;
  profile: Profile;
  alias: string | null;
  seconds: number;
  created: number;
};
export const label = (v: Voice) =>
  `${v.alias ? v.alias + " · " : ""}${v.profile.name} #${v.id}`;
export function settings(v?: Voice): Partial<Draft> {
  if (!v) return { voice: null };
  const { speed, volume, language, style } = v.profile;
  return { voice: v.id, speed, volume, language, style };
}
export const useVoices = create<{
  items: Voice[];
  project: string;
  next: number | null;
  refresh: (project?: string) => Promise<void>;
}>((set, get) => ({
  items: [],
  project: "",
  next: null,
  async refresh(project = get().project) {
    set({ project });
    const items = await invoke<Voice[]>("voice_list", { project });
    if (get().project === project) set({ items });
  },
}));
export const reference = (id: number) =>
  invoke<ArrayBuffer>("voice_audio", { id });
export const saveVoice = (profile: Profile, audio: string) =>
  invoke<number>("voice_save", { profile, audio });
export const removeVoice = (id: number) => invoke<void>("voice_delete", { id });
export const exportVoice = (id: number) =>
  invoke<boolean>("voice_export", { id });
export const aliasVoice = (id: number, project: string, alias: string) =>
  invoke<void>("voice_alias", { id, project, alias });

// These cues adjust delivery, not speaker identity.
export function delivery(text: string) {
  const style = /whisper|hushed/i.test(text)
    ? "whispering"
    : /sad|somber|sombre/i.test(text)
      ? "sad"
      : /excited|energetic|lively/i.test(text)
        ? "excited"
        : /happy|bright|cheerful/i.test(text)
          ? "happy"
          : "neutral";
  return {
    style,
    speed: /slow|calm|gentle/i.test(text)
      ? 0.9
      : /fast|quick|energetic/i.test(text)
        ? 1.1
        : 1,
    volume: /soft|quiet/i.test(text) ? -4 : /loud|bold/i.test(text) ? 2 : 0,
  };
}
export async function decode(blob: Blob, minimum = 3) {
  if (blob.size > 32 * 1024 * 1024) throw Error("Choose a file under 32 MiB.");
  const context = new OfflineAudioContext(1, 1, 44100);
  const audio = await context.decodeAudioData(await blob.arrayBuffer());
  if (audio.duration > 120 || audio.duration < minimum)
    throw Error("Choose a 3–120 second recording.");
  const mix = new Float32Array(audio.length);
  for (let ch = 0; ch < audio.numberOfChannels; ch++) {
    const data = audio.getChannelData(ch);
    for (let i = 0; i < mix.length; i++)
      mix[i] += data[i] / audio.numberOfChannels;
  }
  return Int16Array.from(mix, (s) =>
    Math.round(Math.max(-1, Math.min(1, s)) * 32767),
  );
}
export function analyze(pcm: Int16Array) {
  let peak = 0,
    energy = 0,
    clipped = 0,
    quiet = 0;
  for (const s of pcm) {
    peak = Math.max(peak, Math.abs(s));
    energy += s * s;
    if (Math.abs(s) >= 32760) clipped++;
    if (Math.abs(s) < 104) quiet++;
  }
  const db = (v: number) => 20 * Math.log10(Math.max(1, v) / 32768);
  const rms = db(Math.sqrt(energy / pcm.length));
  return `${(pcm.length / 44100).toFixed(2)} s · Peak ${db(peak).toFixed(1)} dBFS · RMS ${rms.toFixed(1)} dBFS · ${clipped} clipped samples${rms < -35 ? " · Low level" : ""}${quiet > pcm.length * 0.7 ? " · Mostly quiet" : ""}`;
}
export function encode(pcm: Int16Array) {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let raw = "";
  for (let i = 0; i < bytes.length; i += 16384)
    raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(raw);
}
export function wav(pcm: Int16Array) {
  const header = new DataView(new ArrayBuffer(44));
  for (const [offset, text] of [
    [0, "RIFF"],
    [8, "WAVEfmt "],
    [36, "data"],
  ] as const) {
    for (let i = 0; i < text.length; i++)
      header.setUint8(offset + i, text.charCodeAt(i));
  }
  for (const [i, n] of [
    [4, 36 + pcm.byteLength],
    [16, 16],
    [20, 65537],
    [24, 44100],
    [28, 88200],
    [32, 1048578],
    [40, pcm.byteLength],
  ])
    header.setUint32(i, n, true);
  return new Blob([header, pcm.slice()], { type: "audio/wav" });
}
