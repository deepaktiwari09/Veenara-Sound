import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowDown,
  ArrowUp,
  AudioLines,
  Download,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import WaveSurfer from "wavesurfer.js";
import { pickFolder, pause, useStudio } from "./native";
import { useQueue } from "./queue";
import { Slider } from "./Effects";
import "./audioTools.css";

export const defaults = {
  merge: false,
  start: 0,
  end: 0,
  reverse: false,
  speed: 1,
  stem: "mix",
  noise: "off",
  echo: false,
  silence: false,
  repair: false,
  filter: "None",
  space: "None",
  distance: "Near",
  environment: "None",
  compressor: false,
  gate: false,
  limit: false,
  normalize: false,
  lufs: -16,
  bass: 0,
  mid: 0,
  treble: 0,
  pan: 0,
  width: 100,
  distortion: false,
  delay: 0,
  reverb: 0,
  format: "wav",
  rate: 48000,
  bits: 24,
  channels: 2,
};
type Recipe = typeof defaults;
type Keys<T> = {
  [K in keyof Recipe]: Recipe[K] extends T ? K : never;
}[keyof Recipe];
const job = "Audio Tools · Rendering",
  setup = "Audio Tools · Setup";
const name = (path: string) => path.split(/[\\/]/).at(-1);
const tabs = ["Cleanup", "Effects", "Mix", "Edit"];

function Monitor({
  path,
  start,
  rendered,
}: {
  path: string;
  start: number;
  rendered?: ArrayBuffer;
}) {
  const host = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLAudioElement>(null);
  const [error, fail] = useState("");
  useEffect(() => {
    let stale = false;
    const player = media.current!;
    const wave = WaveSurfer.create({
      container: host.current!,
      media: player,
      height: 70,
      waveColor: "#9c89d4",
      progressColor: "#563bb4",
      barWidth: 2,
      barGap: 2,
      barRadius: 1,
    });
    const timer = setTimeout(() => {
      fail("");
      void (
        rendered
          ? Promise.resolve(rendered)
          : invoke<ArrayBuffer>("tools_preview", { path, start })
      )
        .then((bytes) => {
          if (!stale)
            return wave.loadBlob(new Blob([bytes], { type: "audio/wav" }));
        })
        .catch((e) => {
          if (!stale) fail(String(e));
        });
    }, 220);
    return () => {
      stale = true;
      clearTimeout(timer);
      player.pause();
      wave.destroy();
      player.removeAttribute("src");
      player.load();
    };
  }, [path, start, rendered]);
  return (
    <div className="tool-monitor">
      <div ref={host} />
      <audio
        controls
        ref={media}
        aria-label="Audio Tools monitor"
        onPlay={() =>
          document.querySelector<HTMLAudioElement>("footer audio")?.pause()
        }
      />
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function AudioTools({ active }: { active: boolean }) {
  const { data, busy, run } = useStudio();
  const jobs = useQueue((s) => s.jobs.length);
  const [files, list] = useState<string[]>([]);
  const [outputs, save] = useState<string[]>([]);
  const [selected, select] = useState("");
  const [tab, switchTo] = useState("Cleanup");
  const [r, set] = useState(defaults);
  const [preview, cache] = useState<{
    path: string;
    recipe: Recipe;
    bytes: ArrayBuffer;
  }>();
  const [wet, audition] = useState(false);
  const rendered =
    preview?.recipe === r && preview.path === selected
      ? preview.bytes
      : undefined;
  const [runtime, choose] = useState("");
  const [status, say] = useState("");
  const [problem, fail] = useState("");
  const [manage, toggle] = useState(false);
  const locked = !!busy || !!jobs;
  const needsAI = r.stem !== "mix" || r.noise === "deep";
  const connected = !!data?.tools_runtime;
  const lossless = r.format === "wav" || r.format === "flac";
  const folder = runtime || data?.tools_runtime || data?.drama_runtime || "";
  const output = outputs.includes(selected);
  const invalid = r.end !== 0 && r.end <= r.start;
  useEffect(() => {
    const off = listen<string>("tools-progress", (e) => say(e.payload));
    return () => {
      void off.then((f) => f());
    };
  }, []);
  function patch(values: Partial<Recipe>) {
    set((old) => ({ ...old, ...values }));
  }
  async function previewEdit() {
    if (rendered) {
      audition(true);
      return;
    }
    say("Preparing preview…");
    await run(async () => {
      const bytes = await invoke<ArrayBuffer>("tools_preview", {
        path: selected,
        start: r.start,
        recipe: r,
      });
      cache({ path: selected, recipe: r, bytes });
      audition(true);
    }, job);
  }
  async function add() {
    try {
      const paths = await open({
        multiple: true,
        filters: [
          {
            name: "Audio and video",
            extensions: [
              "wav",
              "flac",
              "mp3",
              "m4a",
              "ogg",
              "aac",
              "aiff",
              "mp4",
              "mov",
              "mkv",
              "webm",
              "wma",
              "avi",
            ],
          },
        ],
      });
      if (!paths?.length) return;
      const all = [...new Set([...files, ...paths])];
      if (all.length > 16) throw Error("Use up to 16 inputs per batch.");
      list(all);
      select(paths[0]);
      fail("");
    } catch (e) {
      fail(String(e));
    }
  }
  function move(i: number, to: number) {
    const next = files.slice();
    next.splice(to, 0, ...next.splice(i, 1));
    list(next);
  }
  async function install(external: boolean) {
    say("Checking audio.cpp…");
    const ok = await run(async () => {
      const models = external ? await pickFolder() : null;
      if (external && !models) return;
      await invoke("setup_tools", { folder: models, runtime: folder });
      toggle(false);
    }, setup);
    if (ok) say("");
  }
  async function process() {
    say("Choose an output folder…");
    fail("");
    await run(async () => {
      const paths = await invoke<string[]>("process_audio", {
        paths: files,
        recipe: r,
      });
      if (paths.length) {
        save(paths);
        select(paths[0]);
      }
      say("");
    }, job);
  }
  function check(k: Keys<boolean>, title: string) {
    return (
      <label className="tool-check">
        <input
          type="checkbox"
          checked={r[k]}
          onChange={(e) => patch({ [k]: e.target.checked })}
        />
        {title}
      </label>
    );
  }
  function slider(
    k: Keys<number>,
    title: string,
    min: number,
    max: number,
    unit = "",
    step = 1,
  ) {
    return (
      <Slider
        name={title}
        min={min}
        max={max}
        value={r[k]}
        unit={unit}
        step={step}
        onChange={(n) => patch({ [k]: n })}
      />
    );
  }
  function dropdown(
    k: Keys<string>,
    title: string,
    values: string[],
    labels = values,
  ) {
    return (
      <label>
        {title}
        <select value={r[k]} onChange={(e) => patch({ [k]: e.target.value })}>
          {values.map((v, i) => (
            <option key={v} value={v}>
              {labels[i]}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <div className="effects tools">
      <div className="row fx-sub">
        <span>Local processing · FFmpeg</span>
        <button aria-expanded={manage} onClick={() => toggle(!manage)}>
          {connected ? "Cleanup models connected" : "Set up AI cleanup"}
        </button>
      </div>
      {manage && (
        <section className="audition">
          <h2>HTDemucs + DeepFilterNet2</h2>
          <p>
            Vulkan separation and CPU speech cleanup · 71.3 MB. Use the
            audio.cpp 0.9.4 Windows Vulkan runtime.
          </p>
          <label>
            Runtime folder
            <input value={folder} onChange={(e) => choose(e.target.value)} />
          </label>
          <div className="row">
            <button
              disabled={locked}
              onClick={() =>
                void run(async () => {
                  const path = await pickFolder();
                  if (path) choose(path);
                })
              }
            >
              Browse runtime
            </button>
            <button
              disabled={locked || !folder}
              onClick={() => void install(true)}
            >
              Connect model folder
            </button>
            <button
              className="primary"
              disabled={locked || !folder}
              onClick={() => void install(false)}
            >
              Download / verify
            </button>
          </div>
        </section>
      )}
      <div className="tool-grid">
        <div>
          <section className="audition">
            <div className="row">
              <h2>1. Source files · {files.length}/16</h2>
              <button
                className={!files.length ? "primary" : undefined}
                disabled={locked || files.length >= 16}
                onClick={() => void add()}
              >
                <Plus />
                Add files
              </button>
            </div>
            {!files.length ? (
              <div className="tool-empty">
                <AudioLines />
                <strong>Choose audio or video</strong>
                <p>
                  Work on one file, process a batch, or merge clips in order.
                </p>
              </div>
            ) : (
              <ul className="tool-files">
                {files.map((path, i) => (
                  <li className="row" key={path}>
                    <button
                      className="tool-path"
                      title={path}
                      aria-pressed={selected === path}
                      onClick={() => select(path)}
                    >
                      {i + 1}. {name(path)}
                    </button>
                    <button
                      aria-label={`Move ${name(path)} up`}
                      disabled={locked || !i}
                      onClick={() => move(i, i - 1)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      aria-label={`Move ${name(path)} down`}
                      disabled={locked || i === files.length - 1}
                      onClick={() => move(i, i + 1)}
                    >
                      <ArrowDown />
                    </button>
                    <button
                      aria-label={`Remove ${name(path)}`}
                      disabled={locked}
                      onClick={() => {
                        const next = files.filter((p) => p !== path);
                        list(next);
                        if (selected === path)
                          select(next[0] || outputs[0] || "");
                      }}
                    >
                      <X />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {selected && (
              <>
                <p>
                  {output ? "Output" : "Input"} · {name(selected)} · Up to 20 s
                  from {output ? 0 : r.start} s
                </p>
                {!output && (
                  <div className="row tool-tabs">
                    <button
                      aria-pressed={!wet || !rendered}
                      onClick={() => audition(false)}
                    >
                      Original
                    </button>
                    <button
                      disabled={locked || invalid || (needsAI && !connected)}
                      aria-pressed={wet && !!rendered}
                      onClick={() => void previewEdit()}
                    >
                      {rendered ? "Processed" : "Preview edits"}
                      {r.stem === "all" ? " · vocals" : ""}
                    </button>
                  </div>
                )}
                {active && (
                  <Monitor
                    path={selected}
                    start={output ? 0 : r.start}
                    rendered={wet && !output ? rendered : undefined}
                  />
                )}
              </>
            )}
          </section>
          <fieldset disabled={locked} className="audition">
            <h2>2. Adjust audio</h2>
            <div className="row tool-tabs">
              {tabs.map((t) => (
                <button
                  key={t}
                  aria-pressed={t === tab}
                  onClick={() => switchTo(t)}
                >
                  {t}
                </button>
              ))}
              <button
                title="Reset all settings"
                aria-label="Reset all settings"
                onClick={() => set(defaults)}
              >
                <RotateCcw />
              </button>
            </div>
            {tab === "Cleanup" && (
              <>
                <div className="fx-pair">
                  {dropdown(
                    "stem",
                    "Isolation",
                    [
                      "mix",
                      "vocals",
                      "dialogue",
                      "drums",
                      "bass",
                      "other",
                      "all",
                    ],
                    [
                      "Full mix",
                      "Voice / vocals",
                      "Dialogue",
                      "Drums",
                      "Bass",
                      "Other",
                      "All four stems",
                    ],
                  )}
                  {dropdown(
                    "noise",
                    "Noise removal",
                    ["off", "fft", "deep"],
                    ["Off", "FFT reduction", "DeepFilterNet2"],
                  )}
                  {check("echo", "Reduce echo tails")}
                  {check("repair", "Repair clicks and clipping")}
                  {check("silence", "Shorten silence")}
                  {check("normalize", "Normalize loudness")}
                </div>
                {r.normalize &&
                  slider("lufs", "Target loudness", -24, -10, " LUFS")}
                <p>
                  Echo reduction gates quiet tails. Dialogue filters the
                  isolated vocal stem. DeepFilterNet2 processes speech in mono.
                </p>
              </>
            )}
            {tab === "Effects" && (
              <>
                <div className="fx-pair">
                  {dropdown("filter", "Filter", [
                    "None",
                    "Telephone",
                    "Radio",
                    "Robot",
                    "Underwater",
                  ])}
                  {dropdown("space", "Space", [
                    "None",
                    "Room",
                    "Hall",
                    "Cave",
                    "Forest",
                  ])}
                  {dropdown("distance", "Distance", ["Near", "Medium", "Far"])}
                  {dropdown("environment", "Environment", [
                    "None",
                    "Office",
                    "Traffic",
                    "Café",
                    "Crowd",
                  ])}
                  {slider("delay", "Delay", 0, 900, " ms", 10)}
                  {slider("reverb", "Reverb", 0, 100, "%")}
                  {check("distortion", "Distortion")}
                </div>
                <p>
                  Spaces and environments use EQ and reflections. No ambient
                  recordings are added.
                </p>
              </>
            )}
            {tab === "Mix" && (
              <div className="fx-pair">
                {slider("bass", "Bass", -12, 12, " dB")}
                {slider("mid", "Midrange", -12, 12, " dB")}
                {slider("treble", "Treble", -12, 12, " dB")}
                {slider("pan", "Pan · left / right", -100, 100, "%")}
                {slider("width", "Stereo width", 0, 200, "%")}
                {check("compressor", "Compressor")}
                {check("limit", "Peak limiter · −1 dB")}
                {check("gate", "Noise gate")}
              </div>
            )}
            {tab === "Edit" && (
              <>
                <div className="fx-pair">
                  {(["start", "end"] as const).map((k) => (
                    <label key={k}>
                      {k === "start" ? "Start (seconds)" : "End (0 = file end)"}
                      <input
                        type="number"
                        min="0"
                        max="86400"
                        step="0.01"
                        value={r[k]}
                        onChange={(e) => patch({ [k]: +e.target.value })}
                      />
                    </label>
                  ))}
                  {slider("speed", "Speed", 0.5, 2, "×", 0.05)}
                  {check("reverse", "Reverse audio")}
                </div>
                <p>
                  Trim applies to each source before merging. Speed changes
                  preserve pitch.
                </p>
              </>
            )}
          </fieldset>
        </div>
        <div>
          <fieldset disabled={locked} className="audition tool-output">
            <h2>3. Export</h2>
            <label>
              Mode
              <select
                value={r.merge ? "merge" : "batch"}
                onChange={(e) => patch({ merge: e.target.value === "merge" })}
              >
                <option value="batch">Separate files</option>
                <option value="merge">Merge in order</option>
              </select>
            </label>
            <div className="fx-pair">
              <label>
                Format
                <select
                  value={r.format}
                  onChange={(e) => {
                    const format = e.target.value;
                    patch({
                      format,
                      bits: format === "wav" ? r.bits : Math.min(r.bits, 24),
                      rate: ["wav", "flac"].includes(format)
                        ? r.rate
                        : Math.min(48000, r.rate),
                    });
                  }}
                >
                  {["wav", "flac", "mp3", "m4a", "ogg"].map((f) => (
                    <option key={f} value={f}>
                      {f.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Channels
                <select
                  value={r.channels}
                  onChange={(e) => patch({ channels: +e.target.value })}
                >
                  <option value="2">Stereo</option>
                  <option value="1">Mono</option>
                </select>
              </label>
            </div>
            <label>
              Sample rate
              <select
                value={r.rate}
                onChange={(e) => patch({ rate: +e.target.value })}
              >
                {[16000, 22050, 32000, 44100, 48000, 96000]
                  .filter((n) => n <= 48000 || lossless)
                  .map((n) => (
                    <option key={n} value={n}>
                      {n / 1000} kHz
                    </option>
                  ))}
              </select>
            </label>
            {lossless && (
              <label>
                Bit depth
                <select
                  value={r.bits}
                  onChange={(e) => patch({ bits: +e.target.value })}
                >
                  <option value="16">16-bit</option>
                  <option value="24">24-bit</option>
                  {r.format === "wav" && (
                    <option value="32">32-bit float</option>
                  )}
                </select>
              </label>
            )}
            <p>
              {needsAI ? "5 minutes per AI job" : "15 minutes per job"} · Saves
              new files in your chosen folder.
            </p>
            {needsAI && !connected && (
              <button onClick={() => toggle(true)}>
                Connect cleanup models
              </button>
            )}
            {invalid && <p role="alert">Set the end after the start.</p>}
            <button
              className="primary"
              disabled={!files.length || invalid || (needsAI && !connected)}
              onClick={() => void process()}
            >
              <Download />
              {r.merge
                ? "Merge & export"
                : `Export ${files.length || ""} ${files.length === 1 ? "file" : "files"}`}
            </button>
          </fieldset>
          {(busy === job || busy === setup) && (
            <div className="row">
              <p role="status">{status}</p>
              <button
                onClick={() =>
                  void (
                    busy === setup ? pause() : invoke("cancel_generation")
                  ).catch((e) => fail(String(e)))
                }
              >
                {busy === setup ? "Pause" : "Cancel"}
              </button>
            </div>
          )}
          {problem && <p role="alert">{problem}</p>}
          {outputs.length > 0 && (
            <section className="audition">
              <h2>Last export · {outputs.length}</h2>
              <p>{outputs[0].slice(0, -name(outputs[0])!.length)}</p>
              <ul className="tool-files">
                {outputs.map((path) => (
                  <li key={path}>
                    <button
                      className="tool-path"
                      title={path}
                      aria-pressed={selected === path}
                      onClick={() => select(path)}
                    >
                      {name(path)}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
