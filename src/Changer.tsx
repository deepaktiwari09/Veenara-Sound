import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AudioWaveform, Upload, Trash2 } from "lucide-react";
import { useStudio, pause, pickFolder, pickModel } from "./native";
import { useQueue } from "./queue";
import { label, useVoices } from "./voices";
import { Recorder } from "./VoiceLab";
import { Slider } from "./Effects";
import "./changer.css";

interface Options {
  voice: number | null;
  pitch: number;
  clean: boolean;
  actor: boolean;
  steps: number;
  backend: string;
}
interface Clip {
  id: number;
  name: string;
  source: number | null;
  recipe: Options | null;
  seconds: number;
  created: number;
}
interface Inventory {
  clips: Clip[];
  runtime: string | null;
  model: string | null;
}
const inventory = () => invoke<Inventory>("changer_state");
const setup = "Voice Changer · Seed-VC setup";
const running = "Voice Changer · Converting";
const importing = "Voice Changer · Importing";

function Preview({ clip, title }: { clip: Clip; title: string }) {
  const [url, set] = useState("");
  const [error, fail] = useState("");
  useEffect(() => {
    let active = true,
      src = "";
    void invoke<ArrayBuffer>("clip_audio", { id: clip.id })
      .then((bytes) => {
        if (active) {
          src = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
          set(src);
        }
      })
      .catch((e) => fail(String(e)));
    return () => {
      active = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [clip.id]);
  return (
    <div className="vc-preview">
      <strong>{title}</strong>
      <p>
        #{clip.id} · {clip.name} · {clip.seconds.toFixed(2)} s
      </p>
      <audio
        controls
        {...{ loading: "lazy" }}
        preload="metadata"
        aria-label={title}
        src={url || undefined}
        onPlay={(e) =>
          document.querySelectorAll("audio").forEach((a) => {
            if (a !== e.currentTarget) a.pause();
          })
        }
      />
      <div className="row">
        {["WAV", "MP3"].map((ext) => (
          <button
            key={ext}
            onClick={() =>
              void invoke("clip_export", {
                id: clip.id,
                mp3: ext === "MP3",
              }).catch((e) => fail(String(e)))
            }
          >
            Save {ext}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function Changer() {
  const { busy, run } = useStudio();
  const jobs = useQueue((s) => s.jobs.length);
  const { items, refresh } = useVoices();
  const [state, list] = useState<Inventory>({
    clips: [],
    runtime: null,
    model: null,
  });
  const [runtime, setRuntime] = useState("");
  const [selected, select] = useState<number[]>([]);
  const [focus, view] = useState(0);
  const [recording, record] = useState(false);
  const [local, lock] = useState(false);
  const [error, fail] = useState("");
  const [progress, say] = useState("");
  const [options, set] = useState<Options>({
    voice: null,
    clean: false,
    pitch: 0,
    actor: true,
    steps: 30,
    backend: "vulkan",
  });
  const [pending, ask] = useState<number>();
  const locked = !!busy || !!jobs || local || recording;
  const originals = state.clips.filter((t) => !t.source);
  const results = state.clips.filter((t) => t.source);
  const current = state.clips.find((t) => t.id === focus) ?? state.clips[0];
  const original = current?.source
    ? originals.find((t) => t.id === current.source)
    : current;
  const voices = items.filter((v) => v.seconds > 0);
  useEffect(() => {
    void refresh().catch((e) => fail(String(e)));
    const off = listen<number>("seed-progress", (e) =>
      say(`${Math.floor(e.payload * 100)}% downloaded`),
    );
    const batch = listen<[number, number]>("conversion-progress", (e) =>
      say(`Clip ${e.payload[0]} of ${e.payload[1]}`),
    );
    return () => {
      void off.then((f) => f());
      void batch.then((f) => f());
    };
  }, []);
  useEffect(() => {
    if (!busy)
      void inventory()
        .then((s) => {
          list(s);
          setRuntime((r) => r || s.runtime || "");
        })
        .catch((e) => fail(String(e)));
  }, [busy]);
  async function action(job: () => Promise<void>) {
    fail("");
    lock(true);
    try {
      await job();
    } catch (e) {
      fail(String(e));
    } finally {
      lock(false);
    }
  }
  async function connect(existing: boolean) {
    const model = existing ? await pickModel() : null;
    if (existing && !model) return;
    say("Checking runtime…");
    await run(() => invoke("setup_seed", { model, runtime }), setup);
  }
  async function convert() {
    say("Preparing…");
    await run(async () => {
      try {
        await invoke("convert_clips", { ids: selected, options });
      } finally {
        const s = await inventory();
        list(s);
        view(s.clips[0]?.id ?? 0);
      }
    }, running);
  }
  async function add(ids: number[]) {
    if (!ids.length) return;
    list(await inventory());
    select(ids);
    view(ids[0]);
  }
  function row(t: Clip) {
    const r = t.recipe;
    return (
      <li className="row vc-take" key={t.id}>
        {!r && (
          <input
            type="checkbox"
            disabled={
              locked || (!selected.includes(t.id) && selected.length >= 16)
            }
            aria-label={`Include ${t.name} ${t.id}`}
            checked={selected.includes(t.id)}
            onChange={(e) =>
              select(
                e.target.checked
                  ? [...selected, t.id]
                  : selected.filter((i) => i !== t.id),
              )
            }
          />
        )}
        <button
          className="vc-title"
          aria-pressed={current?.id === t.id}
          onClick={() => view(t.id)}
        >
          <strong>
            #{t.id} · {t.name}
          </strong>
          <small>
            {t.seconds.toFixed(2)} s ·{" "}
            {new Date(t.created * 1000).toLocaleString()}{" "}
            {r &&
              `· ${r.voice ? `Voice #${r.voice}` : "Original voice"} · ${r.pitch} st ${r.clean ? "· Clean" : ""} ${r.actor ? "· Actor" : ""}`}
          </small>
        </button>
        {r && (
          <button
            disabled={locked}
            onClick={() => {
              set(r);
              select([t.source!]);
              view(t.id);
            }}
          >
            Reuse
          </button>
        )}
        <button
          disabled={locked}
          aria-label={`Delete clip ${t.id}`}
          onClick={() => {
            if (pending !== t.id) return ask(t.id);
            void action(async () => {
              await invoke("clip_remove", { id: t.id });
              list(await inventory());
              select(selected.filter((i) => i !== t.id));
              ask(undefined);
            });
          }}
        >
          {pending === t.id ? "Confirm" : <Trash2 />}
        </button>
      </li>
    );
  }
  return (
    <div className="effects lab changer">
      <div className="row fx-sub">
        <span>Speech to speech · Local audio</span>
        <a href="#Voice Lab">Manage references →</a>
      </div>
      <details className="vc-setup">
        <summary>
          Seed-VC v2 ·{" "}
          {state.model ? "Connected" : "Set up reference conversion"}
        </summary>
        <p>
          Q8_0 · 3.12 GB · audio.cpp 0.9.4 Windows Vulkan · Seed-VC upstream
          GPL-3.0
        </p>
        {state.model && <p>{state.model}</p>}
        <label>
          Runtime directory
          <input
            value={runtime}
            placeholder="Folder containing audiocpp_cli.exe"
            onChange={(e) => setRuntime(e.target.value)}
          />
        </label>
        <div className="row">
          <button
            disabled={locked}
            onClick={() =>
              void action(async () => {
                const p = await pickFolder();
                if (p) setRuntime(p);
              })
            }
          >
            Browse runtime
          </button>
          <button
            disabled={locked || !runtime}
            onClick={() => void action(() => connect(true))}
          >
            Connect GGUF
          </button>
          <button
            disabled={locked || !runtime}
            onClick={() => void action(() => connect(false))}
          >
            Download / resume
          </button>
        </div>
      </details>
      <div className="composer">
        <section className="prompt">
          <h2>Source performance</h2>
          <p>
            Import up to 16 clips of 1–30 seconds. Video uses the first audio
            track.
          </p>
          <button
            className="primary"
            disabled={locked}
            onClick={() =>
              void run(
                async () => add(await invoke<number[]>("import_clips")),
                importing,
              )
            }
          >
            <Upload />
            Import audio or video
          </button>
          <Recorder
            disabled={locked}
            recording={recording}
            record={record}
            fail={fail}
            action={action}
            accept={async (samples) => {
              const bytes = new Uint8Array(
                samples.buffer,
                samples.byteOffset,
                Math.min(samples.byteLength, 30 * 88200),
              );
              await add([await invoke<number>("record_clip", bytes)]);
            }}
          />
          <div className="row">
            <h2>Sources · {selected.length} selected</h2>
            <button
              disabled={locked || !originals.length}
              onClick={() =>
                select(
                  selected.length
                    ? []
                    : originals.slice(0, 16).map((t) => t.id),
                )
              }
            >
              {selected.length ? "Clear" : "Select up to 16"}
            </button>
          </div>
          <ul className="vc-list">{originals.map(row)}</ul>
        </section>
        <section className="controls">
          <h2>Target voice</h2>
          <label>
            Voice Lab reference
            <select
              value={options.voice ?? ""}
              disabled={locked}
              onChange={(e) =>
                set({ ...options, voice: +e.target.value || null })
              }
            >
              <option value="">Original · pitch / cleanup</option>
              {options.voice && !voices.some((v) => v.id === options.voice) && (
                <option value={options.voice}>Missing reference</option>
              )}
              {voices.map((v) => (
                <option key={v.id} value={v.id}>
                  {label(v)}
                </option>
              ))}
            </select>
          </label>
          {!voices.length && (
            <a href="#Voice Lab">Add a reference in Voice Lab →</a>
          )}
          {options.voice && (
            <>
              {!state.model && (
                <p>Connect Seed-VC above to convert to a reference.</p>
              )}
              <details className="advanced">
                <summary>Processing settings · {options.backend}</summary>
                <label>
                  Backend
                  <select
                    value={options.backend}
                    onChange={(e) =>
                      set({ ...options, backend: e.target.value })
                    }
                  >
                    <option value="vulkan">Vulkan</option>
                    <option value="cpu">CPU</option>
                  </select>
                </label>
                <Slider
                  name="Steps"
                  min={5}
                  max={60}
                  value={options.steps}
                  onChange={(steps) => set({ ...options, steps })}
                />
              </details>
            </>
          )}
          <Slider
            name="Pitch"
            min={-12}
            max={12}
            unit=" st"
            value={options.pitch}
            onChange={(pitch) => set({ ...options, pitch })}
          />
          <label>
            <input
              type="checkbox"
              checked={options.clean}
              onChange={(e) => set({ ...options, clean: e.target.checked })}
            />{" "}
            Reduce input noise
          </label>
          <label>
            <input
              type="checkbox"
              checked={options.actor}
              onChange={(e) => set({ ...options, actor: e.target.checked })}
            />{" "}
            Actor Mode
          </label>
          <p>
            Match the original length and favor clear delivery over voice
            similarity. Check expression in A/B.
          </p>
          {!!selected.length &&
            !options.voice &&
            !options.pitch &&
            !options.clean && (
              <p className="setup-note">
                Choose a target voice, change pitch or turn on noise reduction
                to continue.
              </p>
            )}
          <button
            className="primary"
            disabled={
              locked ||
              !selected.length ||
              (options.voice
                ? !state.model || !voices.some((v) => v.id === options.voice)
                : !options.pitch && !options.clean)
            }
            onClick={() => void convert()}
          >
            <AudioWaveform />
            Convert {selected.length || ""}
          </button>
        </section>
      </div>
      {busy.startsWith("Voice Changer") && (
        <div className="row">
          <p role="status">
            {busy} {busy !== importing && progress}
          </p>
          {busy !== importing && (
            <button
              onClick={() =>
                void (
                  busy === setup ? pause() : invoke("cancel_generation")
                ).catch((e) => fail(String(e)))
              }
            >
              {busy === setup ? "Pause" : "Cancel"}
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {original && (
        <section className="audition">
          <h2>Compare</h2>
          <div className="fx-pair">
            <Preview
              key={`a${original.id}`}
              clip={original}
              title="A · Original"
            />
            {current?.source ? (
              <Preview
                key={`b${current.id}`}
                clip={current}
                title="B · Converted"
              />
            ) : (
              <p>Select a converted take to compare it with its source.</p>
            )}
          </div>
        </section>
      )}
      <h2>Converted takes · {results.length}</h2>
      <ul>{results.map(row)}</ul>
    </div>
  );
}
