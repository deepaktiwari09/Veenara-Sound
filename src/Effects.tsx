import { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import {
  AudioLines,
  Download,
  Star,
  RotateCcw,
  SlidersHorizontal,
  X,
  Layers,
} from "lucide-react";
import { useStudio } from "./native";
import {
  useQueue,
  library,
  preview,
  saveAudio,
  annotate,
  type Take,
  type Edits,
  type Recipe,
} from "./queue";
import "./effects.css";

const categories = [
  "Cinematic",
  "Nature",
  "Animals",
  "Human actions",
  "Household",
  "Vehicles",
  "Weapons",
  "Impacts",
  "Technology",
  "Science fiction",
  "Horror",
  "Transitions",
  "Cartoon",
  "Ambience",
  "Custom",
];
const examples = [
  "A heavy wooden door closing with a sharp latch click",
  "Gentle rain on a tin roof",
  "Two quick footsteps on gravel",
];
const defaults = {
  seconds: 3,
  steps: 100,
  cfg_scale: 4,
  negative_prompt: "",
  category: "Custom",
  prompt: "",
  seed: 0,
};
const dry: Edits = { fade_in: 0, fade_out: 0, crossfade: 0 };
export function Slider({
  name,
  value,
  min,
  max,
  step = 1,
  unit = "",
  onChange,
}: {
  name: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="slider">
      {name}
      <span>
        {value}
        {unit}
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={`${value}${unit}`}
        onChange={(e) => onChange(e.target.valueAsNumber)}
      />
    </label>
  );
}

function Audition({
  take,
  update,
}: {
  take: Take;
  update: () => Promise<void>;
}) {
  const [fx, setFx] = useState(dry);
  const [tags, setTags] = useState(take.tags);
  const [status, say] = useState("");
  const [saving, setSaving] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const player = audio.current!;
    const wave = WaveSurfer.create({
      container: container.current!,
      media: player,
      waveColor: "#9f8ad2",
      progressColor: "#6743b0",
      height: 64,
      barWidth: 2,
      barGap: 2,
      barRadius: 2,
      cursorWidth: 1,
    });
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const bytes = await preview(take.id, fx);
        if (!stale)
          await wave.loadBlob(new Blob([bytes], { type: "audio/wav" }));
      } catch (e) {
        if (!stale) say(String(e));
      }
    }, 120);
    return () => {
      stale = true;
      clearTimeout(timer);
      player.pause();
      wave.destroy();
      player.removeAttribute("src");
      player.load();
    };
  }, [take.id, fx]);
  async function save(mp3: boolean) {
    setSaving(true);
    try {
      const file = await saveAudio(take.id, fx, mp3);
      say(file ? `Saved ${file}` : "");
    } catch (e) {
      say(String(e));
    } finally {
      setSaving(false);
    }
  }
  const maxFade = Math.min(1000, take.settings.seconds * 500);
  return (
    <section className="audition">
      <div className="row">
        <strong>Take {take.id}</strong>
        <span>
          {take.settings.seconds - fx.crossfade / 1000} s · 48 kHz mono · Seed{" "}
          {take.settings.seed}
        </span>
      </div>
      <p>{take.settings.prompt}</p>
      <div className="wave" ref={container} />
      <audio
        aria-label={`Take ${take.id}`}
        controls
        ref={audio}
        loop={fx.crossfade > 0}
        onPlay={() =>
          document.querySelector<HTMLAudioElement>("footer audio")?.pause()
        }
      />
      <div className="row">
        <label>
          <input
            type="checkbox"
            checked={fx.crossfade > 0}
            onChange={(e) =>
              setFx({ ...dry, crossfade: e.target.checked ? 100 : 0 })
            }
          />{" "}
          Loop with 100 ms crossfade
        </label>
        <button disabled={saving} onClick={() => void save(false)}>
          <Download />
          WAV
        </button>
        <button disabled={saving} onClick={() => void save(true)}>
          <Download />
          MP3
        </button>
      </div>
      {!fx.crossfade && (
        <div className="fx-pair">
          {(["fade_in", "fade_out"] as const).map((key, i) => (
            <Slider
              key={key}
              name={i ? "Fade out" : "Fade in"}
              min={0}
              max={maxFade}
              step={10}
              value={fx[key]}
              unit=" ms"
              onChange={(n) => setFx({ ...fx, [key]: n })}
            />
          ))}
        </div>
      )}
      <form
        className="row"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await annotate(take.id, { tags });
            await update();
            say("Tags saved.");
          } catch (err) {
            say(String(err));
          }
        }}
      >
        <input
          aria-label="Edit take tags"
          placeholder="Add tags, separated by commas"
          maxLength={200}
          value={tags}
          onChange={(e) => setTags(e.target.value)}
        />
        <button disabled={take.tags === tags}>Save tags</button>
      </form>
      <p role="status">{status}</p>
    </section>
  );
}

export function Effects() {
  const { data, busy } = useStudio();
  const { jobs, failed, last, enqueue, cancel, canceling } = useQueue();
  const [recipe, set] = useState<Recipe>(defaults);
  const [seed, setSeed] = useState("");
  const [tags, setTags] = useState("");
  const [count, variations] = useState(1);
  const [batch, setBatch] = useState(false);
  const [takes, list] = useState<Take[]>([]);
  const [selected, select] = useState<number | null>(null);
  const [a, setA] = useState<number | null>(null);
  const [b, setB] = useState<number | null>(null);
  const [query, search] = useState("");
  const [favorites, starred] = useState(false);
  const [error, fail] = useState("");
  const refresh = async () => {
    list(await library());
  };
  useEffect(() => {
    void refresh().catch((e) => fail(String(e)));
    if (last) select(last);
  }, [last]);
  const current = takes.find((t) => t.id === selected) ?? takes[0];
  const prompts = (batch ? recipe.prompt.split(/\r?\n/) : [recipe.prompt])
    .map((s) => s.trim())
    .filter(Boolean);
  const total = prompts.length * count;
  function submit() {
    const requests = prompts.flatMap((prompt) =>
      Array.from({ length: count }, (_, i) => ({
        ...recipe,
        prompt,
        seed:
          seed === ""
            ? crypto.getRandomValues(new Uint32Array(1))[0]
            : (Number(seed) + i) >>> 0,
      })),
    );
    enqueue(requests, tags);
  }
  function reuse(t: Take) {
    set(t.settings);
    setTags(t.tags);
    setSeed(String(t.settings.seed));
    setBatch(false);
    variations(1);
    document.getElementById("prompt")?.focus();
  }
  const shown = takes.filter(
    (t) =>
      (!favorites || t.favorite) &&
      `${t.settings.prompt} ${t.tags} ${t.settings.category} ${t.settings.seed}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <div className="effects">
      <div className="row fx-sub">
        <span>MOSS-SoundEffect v2</span>
        <span>Local · Vulkan</span>
        <a href="#Models">{data?.moss ? "Manage model" : "Connect MOSS →"}</a>
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="prompt">
          <div className="row">
            <label htmlFor="prompt">
              {batch ? "One sound per line" : "Describe your sound"}
            </label>
            <label>
              <input
                type="checkbox"
                checked={batch}
                onChange={(e) => setBatch(e.target.checked)}
              />{" "}
              Batch
            </label>
          </div>
          <textarea
            id="prompt"
            required
            rows={5}
            maxLength={batch ? 12000 : 1000}
            placeholder={
              batch
                ? examples.join("\n")
                : "A single brass bell rings, then slowly fades in an empty hall…"
            }
            value={recipe.prompt}
            onChange={(e) => set({ ...recipe, prompt: e.target.value })}
          />
          <div className="row examples">
            {examples.map((text, i) => (
              <button
                key={text}
                type="button"
                onClick={() =>
                  set({
                    ...recipe,
                    prompt:
                      batch && recipe.prompt
                        ? recipe.prompt + "\n" + text
                        : text,
                  })
                }
              >
                {["Door close", "Rain", "Footsteps"][i]}
              </button>
            ))}
          </div>
          <details className="advanced">
            <summary>Exclude sounds, set category & tags</summary>
            <label>
              Sounds to avoid
              <input
                maxLength={500}
                placeholder="Sounds to avoid (optional)"
                value={recipe.negative_prompt}
                onChange={(e) =>
                  set({ ...recipe, negative_prompt: e.target.value })
                }
              />
            </label>
            <div className="fx-pair">
              <label>
                Category
                <select
                  value={recipe.category}
                  onChange={(e) => set({ ...recipe, category: e.target.value })}
                >
                  {categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label>
                Tags
                <input
                  placeholder="Foley, indoor"
                  maxLength={200}
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                />
              </label>
            </div>
          </details>
        </div>
        <div className="controls">
          <h2 className="row">
            <SlidersHorizontal /> Settings
          </h2>
          <Slider
            name="Duration"
            min={1}
            max={30}
            value={recipe.seconds}
            unit=" s"
            onChange={(seconds) => set({ ...recipe, seconds })}
          />
          <details className="advanced">
            <summary>
              Generation settings · {count} {count === 1 ? "take" : "takes"}
            </summary>
            <Slider
              name="Steps"
              min={1}
              max={150}
              value={recipe.steps}
              onChange={(steps) => set({ ...recipe, steps })}
            />
            <Slider
              name="Guidance"
              min={1}
              max={12}
              step={0.5}
              value={recipe.cfg_scale}
              onChange={(cfg_scale) => set({ ...recipe, cfg_scale })}
            />
            <div className="fx-pair">
              <label>
                Seed
                <input
                  type="number"
                  min={0}
                  max={4294967295}
                  placeholder="Random"
                  value={seed}
                  onChange={(e) => setSeed(e.target.value)}
                />
              </label>
              <label>
                Variations
                <select
                  value={count}
                  onChange={(e) => variations(+e.target.value)}
                >
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </div>
          </details>
          {!data?.moss && (
            <p className="setup-note">
              <a href="#Models">Connect MOSS</a> to generate effects.
            </p>
          )}
          <button
            className="primary"
            disabled={
              !data?.moss ||
              !!busy ||
              !total ||
              jobs.length + total > 32 ||
              prompts.some((p) => p.length > 1000)
            }
          >
            <AudioLines />
            {jobs.length ? "Queue" : "Generate"}
            {total > 1 ? ` ${total} takes` : " sound"}
          </button>
          {(jobs.length + total > 32 ||
            prompts.some((p) => p.length > 1000)) && (
            <p>Limit: 32 queued takes, 1,000 characters per prompt.</p>
          )}
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
      {jobs.length > 0 && (
        <section className="box">
          <h2 className="row">
            <Layers />
            Queue · {jobs.length}
          </h2>
          {jobs.map((j, i) => (
            <div key={j.key} className="row job">
              <span>
                {i ? "Waiting" : canceling ? "Canceling…" : "Generating…"}
              </span>
              <p>
                {j.settings.prompt} · {j.settings.seed}
              </p>
              <button
                disabled={i === 0 && canceling}
                onClick={() => void cancel(j.key).catch((e) => fail(String(e)))}
              >
                <X />
                Cancel
              </button>
            </div>
          ))}
        </section>
      )}
      {failed.map(({ job, message }) => (
        <div key={job.key} className="row error">
          <span>
            {job.settings.prompt} · {message}
          </span>
          <button
            disabled={!!busy || jobs.length >= 32}
            onClick={() => {
              enqueue([job.settings], job.tags);
              useQueue.setState({
                failed: failed.filter((f) => f.job !== job),
              });
            }}
          >
            Retry
          </button>
          <button
            aria-label="Dismiss failure"
            onClick={() =>
              useQueue.setState({ failed: failed.filter((f) => f.job !== job) })
            }
          >
            <X />
          </button>
        </div>
      ))}
      <div className="row library">
        <h2>Sound library · {takes.length}</h2>
        <input
          aria-label="Search sounds"
          type="search"
          placeholder="Search prompts, categories or tags"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <button aria-pressed={favorites} onClick={() => starred(!favorites)}>
          <Star />
          Favorites
        </button>
      </div>
      {current && (
        <>
          <div className="row compare">
            {[
              ["A", a],
              ["B", b],
            ].map(([key, id]) => (
              <button
                key={key}
                disabled={!id}
                aria-pressed={current.id === id}
                onClick={() => select(Number(id))}
              >
                {key} · {id ? `Take ${id}` : "Unassigned"}
              </button>
            ))}
            <span>Assign two takes below to compare.</span>
          </div>
          <Audition key={current.id} take={current} update={refresh} />
        </>
      )}
      {!shown.length && (
        <div className="empty">
          {takes.length
            ? "No matching takes."
            : "Generated sounds will appear here."}
        </div>
      )}
      <ul>
        {shown.map((t) => (
          <li key={t.id} className="row take">
            <button
              className="summary"
              aria-pressed={current?.id === t.id}
              onClick={() => select(t.id)}
            >
              <strong>
                {t.id} · {t.settings.prompt}
              </strong>
              <small>
                {t.settings.category} · {t.settings.seconds}s ·{" "}
                {t.settings.steps} steps ·{" "}
                {new Date(t.created * 1000).toLocaleString()}{" "}
                {t.tags && `· ${t.tags}`}
              </small>
            </button>
            <button
              aria-label={`Favorite take ${t.id}`}
              aria-pressed={t.favorite}
              onClick={async () => {
                try {
                  await annotate(t.id, { favorite: !t.favorite });
                  await refresh();
                } catch (e) {
                  fail(String(e));
                }
              }}
            >
              <Star fill={t.favorite ? "currentColor" : "none"} />
            </button>
            <button
              aria-label={`Assign take ${t.id} to A`}
              aria-pressed={a === t.id}
              onClick={() => setA(t.id)}
            >
              A
            </button>
            <button
              aria-label={`Assign take ${t.id} to B`}
              aria-pressed={b === t.id}
              onClick={() => setB(t.id)}
            >
              B
            </button>
            <button onClick={() => reuse(t)}>Edit</button>
            <button
              disabled={!!busy || !data?.moss || jobs.length >= 32}
              onClick={() => enqueue([t.settings], t.tags)}
            >
              <RotateCcw />
              Regenerate
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
