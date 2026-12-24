import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStudio } from "./native";
import { useVoices, label } from "./voices";
import { cancelSpeech, history, type Recording } from "./narration";
import { library, useQueue, type Take } from "./queue";
import { styles, parse } from "./screenplay";
import { duration, type Timeline, type Track } from "./timeline";
import {
  assign,
  chapter,
  create,
  formats,
  line,
  move,
  prose,
  role,
  templates,
  validate,
  type Category,
  type Chapter,
  type Line,
  type Production,
} from "./production";
import {
  build,
  commit,
  exportProduction,
  importTracks,
  openTimeline,
  previewChapter,
} from "./productionAudio";
import "./production.css";

type Key = { id: number; revision: number };
const fresh = { id: 0, revision: 0 };
const categories = Object.keys(templates) as Category[];
export function ProductionSuite({ active }: { active: boolean }) {
  const { busy, run, data } = useStudio();
  const { items: voices, refresh } = useVoices();
  const queued = useQueue((s) => s.jobs.length);
  const [doc, set] = useState(() => create("audiobook"));
  const [projects, list] = useState<[number, string][]>([]),
    [key, identify] = useState(fresh);
  const [index, select] = useState(0),
    [dirty, mark] = useState(false),
    [confirm, ask] = useState("");
  const [message, say] = useState(""),
    [url, play] = useState("");
  const [speech, recordings] = useState<Recording[]>([]),
    [effects, sounds] = useState<Take[]>([]);
  const [mix, show] = useState<Timeline>();
  const [page, go] = useState(0);
  const canceled = useRef(false);
  const audio = useRef<HTMLAudioElement>(null),
    files = useRef<HTMLInputElement>(null),
    script = useRef<HTMLInputElement>(null);
  const music = useRef(false),
    screenplay = useRef(false);
  const current = doc.chapters[index],
    preset = templates[doc.category];
  const ready = doc.chapters.filter((c) => c.timeline && !c.stale).length;
  const speakers = [
    ...new Set(
      current.lines
        .filter((l) => !l.sfx && l.speaker.trim())
        .map((l) => role(l.speaker)),
    ),
  ];
  const locked = !!busy || !!queued;
  const reload = async () =>
    list(await invoke<[number, string][]>("production_list"));
  async function assets() {
    recordings(await history());
    sounds(await library());
    await refresh();
  }
  useEffect(() => {
    if (active)
      void Promise.all([reload(), assets()]).catch((e) => say(String(e)));
    else audio.current?.pause();
  }, [active]);
  useEffect(() => {
    let ignore = false;
    show(undefined);
    play("");
    if (active && current.timeline)
      void openTimeline(current.timeline)
        .then((t) => {
          if (!ignore) show(t);
        })
        .catch(() => {
          if (!ignore)
            say("Timeline unavailable. Detach it to build a replacement.");
        });
    return () => {
      ignore = true;
    };
  }, [active, current.id, current.timeline, key.revision]);
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  function load(p: Production, k = fresh) {
    set(p);
    identify(k);
    select(0);
    go(0);
    mark(false);
    ask("");
    say("");
    play("");
  }
  function edit(p: Production) {
    set(p);
    mark(true);
    ask("");
    play("");
  }
  function change(values: Partial<Chapter>) {
    edit({
      ...doc,
      chapters: doc.chapters.map((c) =>
        c === current ? { ...c, ...values } : c,
      ),
    });
  }
  function lines(rows: Line[]) {
    change({ lines: rows, stale: true });
    go(Math.min(page, Math.max(0, Math.ceil(rows.length / 8) - 1)));
  }
  function patch(row: Line, values: Partial<Line>) {
    lines(
      current.lines.map((l) => (l === row ? { ...l, take: 0, ...values } : l)),
    );
  }
  function task(name: string, fn: () => Promise<void>) {
    if (locked) return;
    canceled.current = false;
    audio.current?.pause();
    ask("");
    say("");
    void run(async () => {
      try {
        await fn();
      } catch (e) {
        say(
          canceled.current ? "Stopped. Completed takes are saved." : String(e),
        );
        if (!canceled.current) throw e;
      }
    }, `Production · ${name}`);
  }
  function check() {
    if (canceled.current) throw Error("Stopped.");
  }
  async function open(id: number) {
    if (!id) return load(create(doc.category));
    const row = await invoke<Key & { document: Production }>(
      "production_open",
      { id },
    );
    load(row.document, { id, revision: row.revision });
  }
  function job(
    name: string,
    fn: (p: Production, save: () => Promise<void>) => Promise<void>,
  ) {
    task(name, async () => {
      const p = structuredClone(doc);
      validate(p);
      let k = key;
      const save = async () => {
        k = await invoke<Key>("production_save", { ...k, document: p });
        identify(k);
        set(structuredClone(p));
        mark(false);
      };
      if (dirty || !key.id) await save();
      try {
        await fn(p, save);
      } finally {
        await reload();
      }
    });
  }
  function generate(all: boolean) {
    job("Build", async (p, save) => {
      try {
        await build(
          p,
          all ? p.chapters : [p.chapters[index]],
          save,
          check,
          say,
        );
        say(all ? "All timelines ready." : "Timeline ready.");
      } finally {
        await assets();
      }
    });
  }
  function add(items: Chapter[], replace = false) {
    const chapters = replace ? items : [...doc.chapters, ...items];
    if (chapters.length > 128) throw Error("Use up to 128 chapters.");
    edit({ ...doc, chapters });
    select(replace ? 0 : doc.chapters.length);
    go(0);
  }
  function importScripts(input: File[]) {
    if (!input.length) return;
    task("Import", async () => {
      const rows: Chapter[] = [];
      for (const f of input) {
        if (f.size > 1_048_576) throw Error("Use text files up to 1 MiB.");
        const text = await f.text(),
          name = f.name.replace(/\.[^.]+$/, "");
        if (!screenplay.current) rows.push(...prose(text, doc.category, name));
        else
          for (const scene of parse(text)) {
            if (scene.cues.length)
              rows.push({
                ...chapter(doc.category, rows.length),
                name: scene.title,
                lines: scene.cues.map((c) => ({
                  ...line(c.speaker, c.text, c.sfx),
                  style: c.emotion,
                })),
              });
          }
      }
      const replace =
        doc.chapters.length === 1 &&
        !current.timeline &&
        current.lines.every((l) => !l.take && !l.text.trim());
      validate({ ...doc, chapters: rows });
      add(rows, replace);
      say(`Imported ${rows.length} ${preset.unit.toLowerCase()}(s).`);
    });
  }
  function importAudio(input: File[]) {
    if (!input.length) return;
    job("Import", async (p, save) => {
      await importTracks(p, p.chapters[index], input, music.current, check);
      await save();
      say(`Imported ${input.length} track(s).`);
    });
  }
  function trackEdit(row: Track, patch: Partial<Track>) {
    if (!mix) return;
    task("Mix", async () => {
      const t = await openTimeline(mix.id);
      t.tracks = t.tracks.map((r) =>
        r.id === row.id ? { ...r, ...patch } : r,
      );
      await commit(t);
      show(t);
      play("");
    });
  }
  function reorder(delta: number) {
    const dest = index + delta;
    edit({ ...doc, chapters: move(doc.chapters, index, delta) });
    select(dest);
    requestAnimationFrame(() => {
      const el = document.getElementById(`prod-${current.id}`);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "nearest" });
      say(
        `${current.name} moved to position ${dest + 1} of ${doc.chapters.length}.`,
      );
    });
  }
  function remove() {
    if (confirm !== "chapter") {
      ask("chapter");
      return;
    }
    edit({ ...doc, chapters: doc.chapters.filter((c) => c !== current) });
    select(Math.max(0, index - 1));
    go(0);
  }
  function newLine(sfx: boolean) {
    lines([...current.lines, line(sfx ? "" : preset.roles[0], "", sfx)]);
    go(Math.floor(current.lines.length / 8));
  }
  const seconds = mix ? duration(mix) / 1000 : 0;
  return (
    <div className="production">
      <div className="row">
        <span role="status">{message}</span>
        {["Production · Build", "Production · Export"].includes(busy) && (
          <button
            onClick={() => {
              canceled.current = true;
              void cancelSpeech().catch((e) => say(String(e)));
            }}
          >
            Stop
          </button>
        )}
      </div>
      <fieldset disabled={locked}>
        {!key.id && !dirty && (
          <div className="views" role="group" aria-label="Project templates">
            {categories.map((k) => (
              <button
                key={k}
                aria-pressed={doc.category === k}
                onClick={() => load(create(k))}
              >
                {templates[k].name}
              </button>
            ))}
          </div>
        )}
        {dirty && <p>Save or discard your changes to switch projects.</p>}
        <div className="row">
          <label htmlFor="prod-list">Project</label>
          <select
            id="prod-list"
            value={key.id}
            disabled={dirty}
            onChange={(e) => {
              const id = +e.target.value;
              task("Open", () => open(id));
            }}
          >
            <option value={0} disabled>
              Open saved…
            </option>
            {projects.map(([id, title]) => (
              <option key={id} value={id}>
                {title} · #{id}
              </option>
            ))}
          </select>
          <select
            hidden={!key.id && !dirty}
            aria-label="New from template"
            value=""
            disabled={dirty}
            onChange={(e) => load(create(e.target.value as Category))}
          >
            <option disabled value="">
              New from template…
            </option>
            {categories.map((k) => (
              <option key={k} value={k}>
                {templates[k].name}
              </option>
            ))}
          </select>
          <label htmlFor="prod-title">Title</label>
          <input
            id="prod-title"
            maxLength={100}
            value={doc.title}
            onChange={(e) => edit({ ...doc, title: e.target.value })}
          />
          <button
            onClick={() => job("Save", async () => say("Production saved."))}
          >
            Save project
          </button>
          {dirty && (
            <button onClick={() => task("Discard", () => open(key.id))}>
              Discard edits
            </button>
          )}
          {key.id > 0 && !dirty && (
            <button
              onClick={() => {
                if (confirm !== "delete") {
                  ask("delete");
                  return;
                }
                task("Delete", async () => {
                  await invoke("production_delete", { ...key });
                  load(create(doc.category));
                  await reload();
                  say(
                    "Deleted production. Timelines and library takes are retained.",
                  );
                });
              }}
            >
              {confirm === "delete" ? "Confirm delete" : "Delete project"}
            </button>
          )}
        </div>
        <section className="box prod-banner">
          <div className="row">
            <h2>{preset.name}</h2>
            <strong>
              {ready} / {doc.chapters.length} ready
            </strong>
          </div>
          <p>{preset.hint}</p>
          <div className="row">
            <button className="primary" onClick={() => generate(true)}>
              Build all {preset.unit.toLowerCase()}s
            </button>
            <label htmlFor="prod-format">Export preset</label>
            <select
              id="prod-format"
              value={doc.format}
              onChange={(e) =>
                edit({ ...doc, format: e.target.value as Production["format"] })
              }
            >
              {Object.entries(formats).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <button
              disabled={ready !== doc.chapters.length}
              onClick={() =>
                job("Export", async (p) => {
                  const path = await exportProduction(p, check, say);
                  say(`Saved ${path}`);
                })
              }
            >
              Export production
            </button>
          </div>
          <small>
            Output: {data?.workspace}\Production exports · 5 minutes per
            timeline
          </small>
        </section>
        <div className="prod-grid">
          <section className="box">
            <h2>{preset.unit === "Short" ? "Shorts" : `${preset.unit}s`}</h2>
            <ol>
              {doc.chapters.map((c, i) => (
                <li key={c.id}>
                  <button
                    id={`prod-${c.id}`}
                    aria-pressed={c === current}
                    onClick={() => {
                      select(i);
                      go(0);
                      ask("");
                      say("");
                    }}
                  >
                    <strong>
                      {i + 1}. {c.name}
                    </strong>
                    <small>
                      {c.timeline && !c.stale
                        ? "Ready"
                        : `${c.lines.filter((l) => l.take).length} linked · Draft`}
                    </small>
                  </button>
                </li>
              ))}
            </ol>
            <div className="row">
              <button disabled={!index} onClick={() => reorder(-1)}>
                Move up
              </button>
              <button
                disabled={index === doc.chapters.length - 1}
                onClick={() => reorder(1)}
              >
                Move down
              </button>
              <button
                disabled={doc.chapters.length >= 128}
                onClick={() =>
                  add([chapter(doc.category, doc.chapters.length)])
                }
              >
                Add {preset.unit.toLowerCase()}
              </button>
              <button disabled={doc.chapters.length === 1} onClick={remove}>
                {confirm === "chapter" ? "Confirm removal" : "Remove"}
              </button>
            </div>
            <input
              hidden
              type="file"
              multiple
              accept=".txt,.md"
              ref={script}
              onChange={(e) => {
                importScripts(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <div className="row">
              <button
                onClick={() => {
                  screenplay.current = false;
                  script.current?.click();
                }}
              >
                Import prose
              </button>
              <button
                onClick={() => {
                  screenplay.current = true;
                  script.current?.click();
                }}
              >
                Import screenplay
              </button>
            </div>
            <p>
              TXT or Markdown. Use # headings for prose, or SCENE 01, NAME:
              dialogue and [SFX: prompt] for scripts.
            </p>
          </section>
          <section className="box">
            <div className="row">
              <label htmlFor="prod-part">
                {preset.unit} {index + 1}
              </label>
              <input
                id="prod-part"
                value={current.name}
                maxLength={100}
                onChange={(e) => change({ name: e.target.value })}
              />
              <label>
                Gap (ms){" "}
                <input
                  type="number"
                  min={0}
                  max={5000}
                  value={doc.gap}
                  onChange={(e) =>
                    edit({
                      ...doc,
                      gap: +e.target.value,
                      chapters: doc.chapters.map((c) => ({
                        ...c,
                        stale: true,
                      })),
                    })
                  }
                />
              </label>
            </div>
            <div className="row">
              <button className="primary" onClick={() => generate(false)}>
                Build timeline
              </button>
              {current.timeline && (
                <>
                  <button
                    disabled={!mix || current.stale}
                    onClick={() =>
                      task("Preview", async () => {
                        const bytes = await previewChapter(current.timeline!);
                        play(
                          URL.createObjectURL(
                            new Blob([bytes], { type: "audio/wav" }),
                          ),
                        );
                        say("Preview ready.");
                      })
                    }
                  >
                    Preview
                  </button>
                  <button
                    disabled={!mix}
                    onClick={() => {
                      window.dispatchEvent(
                        new CustomEvent("open-chapter", {
                          detail: current.timeline,
                        }),
                      );
                      location.hash = "Audio Editor";
                    }}
                  >
                    Open in Audio Editor
                  </button>
                  <button
                    onClick={() => {
                      if (confirm !== "detach") {
                        ask("detach");
                        return;
                      }
                      change({
                        timeline: undefined,
                        managed: [],
                        lanes: {},
                        stale: true,
                      });
                    }}
                  >
                    {confirm === "detach"
                      ? "Keep old timeline and detach"
                      : "Detach"}
                  </button>
                </>
              )}
            </div>
            {url && (
              <audio
                controls
                src={url}
                ref={audio}
                aria-label={`${current.name} preview`}
              />
            )}
            {mix && (
              <strong>
                {seconds.toFixed(2)} s{" "}
                {"target" in preset && seconds > preset.target
                  ? `· Over ${preset.target}s target`
                  : ""}
              </strong>
            )}
            <h3>Music &amp; stems</h3>
            <input
              hidden
              multiple
              accept="audio/*"
              type="file"
              ref={files}
              onChange={(e) => {
                importAudio(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <div className="row">
              <button
                onClick={() => {
                  music.current = true;
                  files.current?.click();
                }}
              >
                Import music
              </button>
              <button
                onClick={() => {
                  music.current = false;
                  files.current?.click();
                }}
              >
                Import stems
              </button>
            </div>
            {mix?.tracks.map((t) => (
              <div key={t.id} className="row prod-track">
                <span>{t.name}</span>
                <label>
                  Level %{" "}
                  <input
                    key={t.volume}
                    type="number"
                    min={0}
                    max={200}
                    defaultValue={t.volume}
                    onBlur={(e) => {
                      const v = Math.min(
                        200,
                        Math.max(0, Math.round(+e.target.value)),
                      );
                      e.target.value = String(v);
                      if (v !== t.volume) trackEdit(t, { volume: v });
                    }}
                  />
                </label>
                <button
                  aria-pressed={t.mute}
                  onClick={() => trackEdit(t, { mute: !t.mute })}
                >
                  Mute
                </button>
                <button
                  aria-pressed={t.solo}
                  onClick={() => trackEdit(t, { solo: !t.solo })}
                >
                  Solo
                </button>
              </div>
            ))}
            <small>
              Imported tracks start at zero. Trim, move or remove clips in Audio
              Editor. Rebuilding replaces arranged cues and keeps imported
              tracks.
            </small>
            {speakers.length > 0 && (
              <>
                <h3>Cast across production</h3>
                <div className="row">
                  {speakers.map((s) => (
                    <label key={s}>
                      {s}{" "}
                      <select
                        value={doc.cast[s] ?? 0}
                        onChange={(e) => edit(assign(doc, s, +e.target.value))}
                      >
                        <option value={0}>Speaker seed</option>
                        {voices.map((v) => (
                          <option key={v.id} value={v.id}>
                            {label(v)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <small>
                  Changing a voice unlinks all takes for that speaker.
                </small>
              </>
            )}
            <div className="row">
              <h3>Cues · {current.lines.length}</h3>
              <button
                disabled={current.lines.length >= 128}
                onClick={() => newLine(false)}
              >
                Add line
              </button>
              <button
                disabled={current.lines.length >= 128}
                onClick={() => newLine(true)}
              >
                Add SFX
              </button>
              {current.lines.length > 8 && (
                <>
                  <button disabled={!page} onClick={() => go(page - 1)}>
                    Previous
                  </button>
                  <button
                    disabled={(page + 1) * 8 >= current.lines.length}
                    onClick={() => go(page + 1)}
                  >
                    Next
                  </button>
                </>
              )}
            </div>
            <p>
              Build generates missing takes serially. Blank cues without a take
              are skipped.
            </p>
            {current.lines.slice(page * 8, page * 8 + 8).map((l, n) => {
              const i = page * 8 + n;
              return (
                <div className="prod-cue" key={l.id}>
                  <div className="row">
                    <strong>#{i + 1}</strong>
                    {l.sfx ? (
                      <label>
                        SFX seconds{" "}
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={l.seconds}
                          onChange={(e) =>
                            patch(l, { seconds: +e.target.value })
                          }
                        />
                      </label>
                    ) : (
                      <>
                        <input
                          aria-label={`Speaker ${i + 1}`}
                          value={l.speaker}
                          maxLength={80}
                          onChange={(e) =>
                            patch(l, { speaker: e.target.value })
                          }
                        />
                        <select
                          aria-label={`Delivery ${i + 1}`}
                          value={l.style}
                          onChange={(e) => patch(l, { style: e.target.value })}
                        >
                          <option value="">Profile delivery</option>
                          {styles.map((s) => (
                            <option key={s}>{s}</option>
                          ))}
                        </select>
                      </>
                    )}
                    <button
                      disabled={!i}
                      onClick={() => {
                        lines(move(current.lines, i, -1));
                        go(Math.floor((i - 1) / 8));
                      }}
                    >
                      Earlier
                    </button>
                    <button
                      disabled={i === current.lines.length - 1}
                      onClick={() => {
                        lines(move(current.lines, i, 1));
                        go(Math.floor((i + 1) / 8));
                      }}
                    >
                      Later
                    </button>
                    <button
                      onClick={() =>
                        lines(current.lines.filter((row) => row !== l))
                      }
                    >
                      Remove cue
                    </button>
                  </div>
                  <textarea
                    aria-label={`Cue ${i + 1}`}
                    dir="auto"
                    rows={3}
                    maxLength={12000}
                    value={l.text}
                    placeholder={
                      l.sfx
                        ? "Sound effect description"
                        : "Enter dialogue or narration"
                    }
                    onChange={(e) => patch(l, { text: e.target.value })}
                  />
                  <label>
                    Take{" "}
                    <select
                      aria-label={`Take ${i + 1}`}
                      value={l.take}
                      onChange={(e) => patch(l, { take: +e.target.value })}
                    >
                      <option value={0}>Generate on build</option>
                      {(l.sfx ? effects : speech).map((t) => (
                        <option key={t.id} value={t.id}>
                          #{t.id} ·{" "}
                          {("recipe" in t
                            ? t.recipe.source
                            : t.settings.prompt
                          ).slice(0, 58)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              );
            })}
          </section>
        </div>
      </fieldset>
    </div>
  );
}
