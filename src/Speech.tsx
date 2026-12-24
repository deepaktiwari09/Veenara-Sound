import { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import { useVoices, settings, label, type Voice } from "./voices";
import { listen } from "@tauri-apps/api/event";
import { Mic, Download, Pause, RotateCcw } from "lucide-react";
import { useStudio } from "./native";
import { useQueue } from "./queue";
import { Slider } from "./Effects";
import {
  draft,
  segments,
  history,
  narrate,
  speechPreview,
  exportSpeech,
  cancelSpeech,
  type Recording,
  type Script,
} from "./narration";
import "./speech.css";

function Player({ take }: { take: Recording }) {
  const canvas = useRef<HTMLDivElement>(null),
    audio = useRef<HTMLAudioElement>(null);
  const [error, fail] = useState("");
  useEffect(() => {
    let closed = false;
    const media = audio.current!;
    const wave = WaveSurfer.create({
      container: canvas.current!,
      media,
      height: 64,
      barWidth: 2,
      barGap: 2,
      barRadius: 2,
      waveColor: "#947acd",
      progressColor: "#52369b",
    });
    void speechPreview(take.id)
      .then((bytes) =>
        closed
          ? undefined
          : wave.loadBlob(new Blob([bytes], { type: "audio/wav" })),
      )
      .catch((e) => {
        if (!closed) fail(String(e));
      });
    return () => {
      closed = true;
      media.pause();
      wave.destroy();
    };
  }, [take.id]);
  return (
    <>
      <div className="wave" ref={canvas} />
      <audio
        aria-label={`Narration ${take.id}`}
        controls
        ref={audio}
        onPlay={() =>
          document.querySelector<HTMLAudioElement>("footer audio")?.pause()
        }
      />
      <div className="row">
        <span>44.1 kHz · Mono</span>
        {["WAV", "MP3"].map((format) => (
          <button
            key={format}
            onClick={() =>
              void exportSpeech(take.id, format === "MP3").catch((e) =>
                fail(String(e)),
              )
            }
          >
            <Download />
            {format}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

const examples: Record<string, string> = {
  English: "The train arrived just before sunrise.",
  Hindi: "आज सुबह बारिश हुई।",
  Hinglish: "आज की meeting थोड़ी जल्दी शुरू होगी।",
};
export function Speech({ active }: { active: boolean }) {
  const { busy, data, run } = useStudio();
  const jobs = useQueue((s) => s.jobs.length);
  const [input, set] = useState(draft);
  const [seed, chooseSeed] = useState(123);
  const { items, project, refresh, next } = useVoices();
  function apply(v?: Voice) {
    set((current) => ({ ...current, ...settings(v) }));
    if (v) chooseSeed(v.profile.seed);
  }
  useEffect(() => {
    if (!active) return;
    void refresh().catch((e) => say(String(e)));
    if (next) {
      apply(items.find((v) => v.id === next));
      useVoices.setState({ next: null });
    }
  }, [active, next]);
  const [count, setCount] = useState(1);
  const [batch, setBatch] = useState(false);
  const [takes, list] = useState<Recording[]>([]);
  const [selected, select] = useState(0);
  const [notice, say] = useState("");
  const [progress, step] = useState("");
  const [stopping, stop] = useState(false);
  const canceled = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const connected = data?.drama && data.drama_runtime;
  const running = busy.startsWith("Narrating");
  const locked = !!busy || !!jobs || !connected;
  const take = takes.find((t) => t.id === selected) ?? takes[0];
  useEffect(() => {
    if (active)
      void history()
        .then(list)
        .catch((e) => say(String(e)));
  }, [active]);
  useEffect(() => {
    const off = listen<[number, number]>("speech-progress", (e) =>
      step(`Segment ${e.payload[0]} of ${e.payload[1]}`),
    );
    return () => {
      void off.then((f) => f());
    };
  }, []);
  async function submit(retryIndex?: number) {
    if (locked) return;
    const requests: {
      script: Script;
      retry?: { id: number; index: number };
    }[] = [];
    try {
      if (retryIndex !== undefined && take) {
        const script = structuredClone(take.recipe);
        const line = script.lines[retryIndex];
        line.seed = (line.seed + 1) % 2147483647;
        requests.push({ script, retry: { id: take.id, index: retryIndex } });
      } else {
        const texts = batch
          ? input.source.split(/\r?\n/).filter((t) => t.trim())
          : [input.source];
        if (!texts.length || texts.length * count > 16)
          throw Error("Queue 1–16 narrations at a time.");
        for (const source of texts)
          for (let i = 0; i < count; i++) {
            const item = { ...input, source };
            requests.push({
              script: {
                ...item,
                lines: segments(item, (seed + i) % 2147483647),
              },
            });
          }
        if (requests.reduce((n, r) => n + r.script.lines.length, 0) > 128)
          throw Error("Use at most 128 total segments per batch.");
      }
    } catch (e) {
      say(String(e));
      return;
    }
    canceled.current = false;
    stop(false);
    step("");
    const ok = await run(async () => {
      for (const [i, r] of requests.entries()) {
        if (canceled.current) break;
        say(`Take ${i + 1} of ${requests.length} · Checking Drama-3 files…`);
        step("");
        const id = await narrate(r.script, r.retry);
        list(await history());
        select(id);
      }
    }, "Narrating speech");
    say(
      canceled.current
        ? "Stopped. Completed takes are saved."
        : ok
          ? "Narration saved."
          : "Speech stopped. See the error above.",
    );
  }
  const insertPause = () => {
    const el = editor.current!;
    const pos = el.selectionStart;
    set({
      ...input,
      source:
        input.source.slice(0, pos) +
        "[pause:500]" +
        input.source.slice(el.selectionEnd),
    });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos + 11, pos + 11);
    });
  };
  return (
    <div className="speech effects">
      <div className="row fx-sub">
        <span>Drama-3 V2 · Local narration</span>
        <a href="#Models">{connected ? "Manage model" : "Connect Drama-3 →"}</a>
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="prompt">
          <div className="row">
            <label htmlFor="script">Script</label>
            <label>
              <input
                type="checkbox"
                checked={batch}
                onChange={(e) => setBatch(e.target.checked)}
              />{" "}
              Batch · one take per line
            </label>
          </div>
          <textarea
            id="script"
            ref={editor}
            rows={7}
            maxLength={12000}
            value={input.source}
            onChange={(e) => set({ ...input, source: e.target.value })}
            placeholder="Type or paste your narration. Start a new line for a paragraph."
            required
          />
          <div className="row examples">
            <button type="button" onClick={insertPause}>
              <Pause />
              500 ms
            </button>
            {!input.source &&
              Object.entries(examples).map(([language, source]) => (
                <button
                  key={language}
                  type="button"
                  onClick={() => set({ ...input, language, source })}
                >
                  {language}
                </button>
              ))}
          </div>
          <p>
            {batch
              ? "Each nonempty line produces a separate recording."
              : "Paragraphs include a 350 ms pause. Edit [pause:500] to change the length in milliseconds."}
          </p>
          <details className="advanced">
            <summary>
              Pronunciation & text cleanup
              {input.dictionary.trim() ? " · Dictionary active" : ""}
            </summary>
            <label htmlFor="dictionary">Pronunciation dictionary</label>
            <textarea
              id="dictionary"
              rows={2}
              maxLength={2000}
              value={input.dictionary}
              onChange={(e) => set({ ...input, dictionary: e.target.value })}
              placeholder="One per line, e.g. GPU = G P U"
            />
            <label>
              <input
                type="checkbox"
                checked={input.normalize}
                onChange={(e) => set({ ...input, normalize: e.target.checked })}
              />{" "}
              Normalize spacing, quotes and Unicode
            </label>
          </details>
        </div>
        <div className="controls">
          <label>
            Voice
            <select
              value={input.voice ?? ""}
              onChange={(e) =>
                apply(items.find((v) => v.id === Number(e.target.value)))
              }
            >
              <option value="">Generate a new voice</option>
              {input.voice && !items.some((v) => v.id === input.voice) && (
                <option value={input.voice}>Unavailable #{input.voice}</option>
              )}
              {items.map((v) => (
                <option key={v.id} value={v.id}>
                  {label(v)} · {v.seconds ? "Clone" : "Preset"}
                </option>
              ))}
            </select>
          </label>
          <a href="#Voice Lab">
            {project ? `Aliases: ${project} · ` : ""}Manage voices →
          </a>
          <div className="fx-pair">
            <label>
              Language
              <select
                value={input.language}
                onChange={(e) => set({ ...input, language: e.target.value })}
              >
                {["Auto", ...Object.keys(examples)].map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            </label>
            <label>
              Expression
              <select
                value={input.style}
                onChange={(e) => set({ ...input, style: e.target.value })}
              >
                {["neutral", "happy", "excited", "sad", "whispering"].map(
                  (s) => (
                    <option key={s}>{s}</option>
                  ),
                )}
              </select>
            </label>
          </div>
          <Slider
            name="Speed"
            min={0.75}
            max={1.5}
            step={0.05}
            value={input.speed}
            unit="×"
            onChange={(speed) => set({ ...input, speed })}
          />
          <details className="advanced">
            <summary>Volume, voice seed & takes · {count}</summary>
            <Slider
              name="Volume"
              min={-18}
              max={6}
              value={input.volume}
              unit=" dB"
              onChange={(volume) => set({ ...input, volume })}
            />
            <div className="fx-pair">
              <label>
                Voice seed
                <input
                  type="number"
                  min={0}
                  max={2147483646}
                  value={seed}
                  required
                  onChange={(e) => chooseSeed(Number(e.target.value))}
                />
              </label>
              <label>
                Takes
                <select
                  value={count}
                  onChange={(e) => setCount(+e.target.value)}
                >
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </div>
          </details>
          {!connected && (
            <p className="setup-note">
              <a href="#Models">Connect Drama-3</a> to generate speech.
            </p>
          )}
          <button className="primary" disabled={locked || !input.source.trim()}>
            <Mic />
            {jobs
              ? "Waiting for effects"
              : running
                ? "Narrating…"
                : "Generate speech"}
          </button>
        </div>
      </form>
      <div className="row">
        <p role="status">
          {notice} {running && progress}
        </p>
        {running && (
          <button
            disabled={stopping}
            onClick={() => {
              canceled.current = true;
              stop(true);
              void cancelSpeech().catch((e) => say(String(e)));
            }}
          >
            Cancel narration
          </button>
        )}
      </div>
      <div className="row library">
        <h2>Speech history · {takes.length}</h2>
      </div>
      {!take ? (
        <div className="empty">Finished narrations will appear here.</div>
      ) : (
        <>
          <section className="audition">
            <h2>
              Take {take.id} · {take.recipe.language}
              {take.recipe.voice && ` · Voice #${take.recipe.voice}`}
            </h2>
            {active && <Player key={take.id} take={take} />}
            <p>
              {take.recipe.style} · {take.recipe.speed}× · {take.recipe.volume}{" "}
              dB
            </p>
            <ol>
              {take.recipe.lines.map((line, i) => (
                <li className="row job" key={i}>
                  <p>
                    {line.text} {line.pause > 0 && `· ${line.pause} ms`}
                  </p>
                  <button
                    disabled={locked}
                    title="Make a new take with only this segment regenerated using the next seed"
                    onClick={() => void submit(i)}
                  >
                    <RotateCcw />
                    Retake {i + 1}
                  </button>
                </li>
              ))}
            </ol>
          </section>
          {takes.map((t) => (
            <div className="row take" key={t.id}>
              <button
                className="summary"
                aria-pressed={take.id === t.id}
                onClick={() => select(t.id)}
              >
                <strong>
                  {t.id} · {t.recipe.source.slice(0, 100)}
                </strong>
                <small>
                  {new Date(t.created * 1000).toLocaleString()} ·{" "}
                  {t.recipe.language} · Seed {t.recipe.lines[0].seed}
                </small>
              </button>
              <button
                onClick={() => {
                  const { lines, ...form } = t.recipe;
                  set(form);
                  chooseSeed(lines[0].seed);
                  setBatch(false);
                  setCount(1);
                  editor.current?.focus();
                }}
              >
                Edit script
              </button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
