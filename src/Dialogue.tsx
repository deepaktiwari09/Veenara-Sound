import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowUp,
  ArrowDown,
  Play,
  Plus,
  Save,
  Trash2,
  Download,
  Clapperboard,
} from "lucide-react";
import { useStudio } from "./native";
import { useVoices, label, settings } from "./voices";
import {
  draft,
  segments,
  history,
  narrate,
  cancelSpeech,
  type Recording,
} from "./narration";
import { library, useQueue, type Take } from "./queue";
import {
  book,
  scene,
  cue,
  rebuild,
  characterSeed,
  screenplay,
  signature,
  identity,
  styles,
  speakers,
  direction,
  move,
  type Book,
  type Cue,
  type Scene,
} from "./screenplay";
import "./dialogue.css";

const sample = `SCENE 01 — NIGHT

[SFX: Heavy rain]

RAHUL (whispering):
Tumne kuch suna?

[SFX: Wooden door closing]

AMAN (scared):
Bhai, yahan koi hai!

[SFX: Running footsteps]`;
const generating = "Dialogue · Generating",
  mixing = "Dialogue · Mixing";
const save = (document: Book) => invoke<void>("save_screenplay", { document });
const clip = ({ sfx, take, gain, gap, overlay }: Cue) => ({
  sfx,
  take,
  gain,
  gap,
  overlay,
});

export function Dialogue({ active }: { active: boolean }) {
  const { busy, run, data } = useStudio();
  const queued = useQueue((s) => s.jobs.length);
  const { items, refresh } = useVoices();
  const [speech, recordings] = useState<Recording[]>([]);
  const [effects, sounds] = useState<Take[]>([]);
  const [books, list] = useState<[string, string][]>([]);
  const [doc, set] = useState(book);
  const [index, select] = useState(0);
  const [dirty, mark] = useState(false);
  const [source, write] = useState<string | null>(null);
  const [notice, say] = useState("");
  const [remove, confirm] = useState("");
  const [mp3, format] = useState(false);
  const [playing, show] = useState("");
  const player = useRef<HTMLAudioElement>(null);
  const canceled = useRef(false);
  const file = useRef<HTMLInputElement>(null);
  const locked = !!busy || !!queued;
  const current = doc.scenes[index];
  const cast = speakers(doc);
  const saved = books.some(([id]) => id === doc.id);
  const available = (c: Cue) =>
    !!c.take &&
    c.stamp === signature(c, doc.cast) &&
    (c.sfx ? effects : speech).some((t) => t.id === c.take);
  const pending = current.cues.filter((c) => !available(c));
  const missing = (c: Cue) =>
    c.sfx ? !data?.moss : !data?.drama || !data.drama_runtime;
  const voiceId = (c: Cue) => doc.cast[identity(c.speaker)] || 0;
  const voice = (c: Cue) => items.find((v) => v.id === voiceId(c));
  const all = doc.scenes.flatMap((s) => s.cues);
  const notes: string[] = [];
  for (const name of cast) {
    const id = doc.cast[name] || 0;
    const profile = items.find((v) => v.id === id);
    if (id && !profile) notes.push(`${name}: missing profile #${id}.`);
    else if (!profile?.seconds)
      notes.push(
        `${name}: no reference audio. A fixed seed cannot guarantee voice identity.`,
      );
    if (id && cast.some((n) => n !== name && doc.cast[n] === id))
      notes.push(`${name}: shares a profile with another character.`);
    const used = all
      .filter((c) => !c.sfx && identity(c.speaker) === name && available(c))
      .map((c) => speech.find((t) => t.id === c.take)?.recipe.voice || 0);
    if (used.some((v) => v !== id))
      notes.push(`${name}: a linked take uses a different voice.`);
  }
  async function reload() {
    list(await invoke<[string, string][]>("screenplays"));
  }
  async function takes() {
    const [a, b] = await Promise.all([history(), library()]);
    recordings(a);
    sounds(b);
  }
  function clear() {
    player.current?.pause();
    show("");
  }
  useEffect(() => {
    if (active)
      void Promise.all([reload(), takes(), refresh()]).catch((e) =>
        say(String(e)),
      );
    else clear();
  }, [active]);
  useEffect(
    () => () => {
      if (playing) URL.revokeObjectURL(playing);
    },
    [playing],
  );
  function change(next: Book, i = index, message = "") {
    clear();
    set(next);
    mark(true);
    select(i);
    say(message);
    confirm("");
  }
  function reset(next: Book) {
    change(next, 0);
    mark(false);
    write(null);
  }
  function update(values: Partial<Scene>, message = "") {
    change(
      {
        ...doc,
        scenes: doc.scenes.map((s, i) =>
          i === index ? { ...s, ...values } : s,
        ),
      },
      index,
      message,
    );
  }
  function patch(c: Cue, values: Partial<Cue>) {
    update({
      cues: current.cues.map((row) =>
        row.id === c.id ? { ...row, ...values } : row,
      ),
    });
  }
  function apply() {
    try {
      const scenes = rebuild(source!, doc.scenes);
      change(
        { ...doc, scenes },
        0,
        `Detected ${scenes.length} scenes. Assign your cast below.`,
      );
      write(null);
    } catch (e) {
      say(String(e));
    }
  }
  async function persist(next: Book) {
    await save(next);
    mark(false);
    await reload();
  }
  async function generate(rows: Cue[]) {
    canceled.current = false;
    clear();
    const ok = await run(async () => {
      let next = doc;
      await persist(next);
      for (const [n, c] of rows.entries()) {
        if (canceled.current) break;
        if (!c.text.trim() || (!c.sfx && !identity(c.speaker)))
          throw Error("Give every cue a prompt or a character and dialogue.");
        if (!c.sfx && voiceId(c) && !voice(c))
          throw Error(`Reconnect ${c.speaker} in Cast.`);
        say(
          `${n + 1} / ${rows.length} · ${c.sfx ? "MOSS" : c.speaker} · ${c.text.slice(0, 60)}`,
        );
        const attempt = c.attempt + 1;
        let take: number;
        if (c.sfx) {
          take = await invoke<number>("generate", {
            settings: {
              prompt: c.text,
              negative_prompt: "",
              seconds: c.seconds,
              steps: 100,
              cfg_scale: 4,
              seed:
                (123 + attempt + current.cues.indexOf(c) * 1000) % 2147483647,
              category: "Dialogue",
            },
            tags: "Dialogue Studio",
          });
        } else {
          const v = voice(c);
          const delivery = direction(c.emotion, v?.profile.style);
          const input = {
            ...draft,
            ...settings(v),
            source: c.text,
            style: delivery.style,
            speed: Math.min(1.5, (v?.profile.speed || 1) * delivery.speed),
          };
          const seed = v?.profile.seed ?? characterSeed(c.speaker);
          take = await narrate({
            ...input,
            lines: segments(input, (seed + attempt - 1) % 2147483647),
          });
        }
        next = {
          ...next,
          scenes: next.scenes.map((s, i) =>
            i !== index
              ? s
              : {
                  ...s,
                  cues: s.cues.map((old) =>
                    old.id === c.id
                      ? { ...old, take, attempt, stamp: signature(c, doc.cast) }
                      : old,
                  ),
                },
          ),
        };
        set(next);
        mark(true);
        await persist(next);
        await takes();
      }
    }, generating);
    say(
      canceled.current
        ? "Stopped. Finished clips are saved."
        : ok
          ? "Clips saved."
          : "Generation stopped. Review the error above.",
    );
  }
  async function preview(rows: Cue[]) {
    clear();
    await run(async () => {
      const bytes = await invoke<ArrayBuffer>("scene_preview", {
        clips: rows.map((c) => ({
          ...clip(c),
          gap: rows === current.cues ? c.gap : 0,
        })),
      });
      if (!player.current || player.current.parentElement?.closest("[hidden]"))
        return;
      const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
      show(url);
      player.current.src = url;
      document.querySelector<HTMLAudioElement>("footer audio")?.pause();
      await player.current.play();
    }, mixing);
  }
  function exportFile(text: boolean) {
    void run(async () => {
      const path = await invoke<string | null>("dialogue_export", {
        clips: text ? [] : current.cues.map(clip),
        script: text ? screenplay(doc.scenes) : null,
        mp3,
        scene: index + 1,
      });
      if (path) say(`Saved ${path}`);
    }, "Dialogue · Exporting");
  }
  function order(i: number, isScene = false) {
    const rows = isScene ? doc.scenes : current.cues;
    return [-1, 1].map((d) => {
      const to = i + d;
      const title = `Move ${isScene ? "scene" : "cue"} ${i + 1} ${d < 0 ? "up" : "down"}`;
      return (
        <button
          key={d}
          aria-label={title}
          title={title}
          disabled={to < 0 || to >= rows.length}
          onClick={() => {
            const message = `Moved ${isScene ? "scene" : "cue"} ${i + 1} to ${to + 1}.`;
            if (isScene)
              change({ ...doc, scenes: move(doc.scenes, i, d) }, to, message);
            else update({ cues: move(current.cues, i, d) }, message);
          }}
        >
          {d < 0 ? <ArrowUp /> : <ArrowDown />}
        </button>
      );
    });
  }
  function deletion(id: string, title: string, action: () => void) {
    return remove === id ? (
      <>
        <button onClick={() => confirm("")}>Keep</button>
        <button onClick={action}>Confirm delete</button>
      </>
    ) : (
      <button title={title} aria-label={title} onClick={() => confirm(id)}>
        <Trash2 />
      </button>
    );
  }
  const ready = current.cues.length > 0 && !pending.length;
  return (
    <div className="dialogue">
      <div className="row director-status">
        <span role="status">
          {notice || "Local screenplay · Drama-3 + MOSS"}
        </span>
        {(busy === generating || busy === mixing) && (
          <button
            onClick={() => {
              canceled.current = true;
              void cancelSpeech().catch((e) => say(String(e)));
            }}
          >
            Cancel
          </button>
        )}
      </div>
      <fieldset disabled={locked}>
        <legend>Screenplay</legend>
        <div className="row">
          <select
            aria-label="Saved screenplays"
            disabled={dirty || source !== null}
            value={saved ? doc.id : ""}
            onChange={(e) =>
              void run(
                async () =>
                  reset(
                    await invoke<Book>("open_screenplay", {
                      id: e.target.value,
                    }),
                  ),
                "Dialogue · Opening",
              )
            }
          >
            <option value="" disabled>
              Saved screenplays
            </option>
            {books.map(([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
          </select>
          <button
            disabled={dirty || source !== null}
            onClick={() => reset(book())}
          >
            <Plus />
            New script
          </button>
          <input
            className="grow"
            aria-label="Screenplay title"
            maxLength={100}
            value={doc.title}
            onChange={(e) => change({ ...doc, title: e.target.value })}
          />
          <button
            disabled={source !== null || (!dirty && saved)}
            onClick={() =>
              void run(async () => {
                await persist(doc);
                say("Screenplay saved.");
              }, "Dialogue · Saving")
            }
          >
            <Save />
            {dirty ? "Save changes" : "Save"}
          </button>
          {dirty && source === null && (
            <button
              onClick={() =>
                void run(
                  async () =>
                    reset(
                      saved
                        ? await invoke<Book>("open_screenplay", { id: doc.id })
                        : book(),
                    ),
                  "Dialogue · Opening",
                )
              }
            >
              Discard edits
            </button>
          )}
          {saved &&
            !dirty &&
            source === null &&
            deletion(
              doc.id,
              "Delete screenplay",
              () =>
                void run(async () => {
                  await invoke("delete_screenplay", { id: doc.id });
                  reset(book());
                  await reload();
                }, "Dialogue · Deleting"),
            )}
        </div>
        <div className="row">
          <input
            hidden
            ref={file}
            type="file"
            accept=".txt,.md,text/plain"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              try {
                if (f.size > 1_000_000)
                  throw Error("Choose a UTF-8 script under 1 MB.");
                write(await f.text());
                say("Review the imported script before applying.");
              } catch (error) {
                say(String(error));
              }
            }}
          />
          <button onClick={() => file.current?.click()}>Import script</button>
          {source === null && (
            <>
              <button
                onClick={() => write(all.length ? screenplay(doc.scenes) : "")}
              >
                {all.length ? "Edit screenplay" : "Write a screenplay"}
              </button>
              {!all.length && (
                <button className="primary" onClick={() => write(sample)}>
                  Try a sample scene
                </button>
              )}
              <button disabled={!all.length} onClick={() => exportFile(true)}>
                <Download />
                Export TXT
              </button>
            </>
          )}
        </div>
        {source !== null && (
          <>
            <label>
              Script · SCENE 01 — title, NAME (emotion): dialogue, [SFX: prompt]
              <textarea
                rows={10}
                value={source}
                placeholder={sample}
                onChange={(e) => write(e.target.value)}
              />
            </label>
            <p>
              Unchanged cues in matching scenes keep their takes and timing. New
              or rewritten lines start without linked audio.
            </p>
            <div className="row">
              <button className="primary" onClick={apply}>
                Build scenes
              </button>
              <button
                onClick={() => {
                  write(null);
                  say("");
                }}
              >
                Cancel edit
              </button>
            </div>
          </>
        )}
      </fieldset>
      {source === null && (
        <>
          <div className="director-grid">
            <div>
              <fieldset disabled={locked}>
                <legend>Scenes · {doc.scenes.length}</legend>
                {doc.scenes.map((s, i) => (
                  <button
                    className="scene-tab"
                    key={s.id}
                    aria-pressed={index === i}
                    onClick={() => {
                      select(i);
                      clear();
                      confirm("");
                      say("");
                    }}
                  >
                    {String(i + 1).padStart(2, "0")} · {s.title || "Untitled"} (
                    {s.cues.length})
                  </button>
                ))}
                <button
                  disabled={doc.scenes.length >= 100}
                  onClick={() =>
                    change(
                      {
                        ...doc,
                        scenes: [
                          ...doc.scenes,
                          scene(`Scene ${doc.scenes.length + 1}`),
                        ],
                      },
                      doc.scenes.length,
                    )
                  }
                >
                  <Plus />
                  Add scene
                </button>
              </fieldset>
              <fieldset disabled={locked}>
                <legend>Cast · {cast.length}</legend>
                {!cast.length && (
                  <p>Enter a character on a line to add them here.</p>
                )}
                {cast.map((name) => (
                  <label key={name}>
                    {name}
                    <select
                      value={doc.cast[name] || 0}
                      onChange={(e) =>
                        change({
                          ...doc,
                          cast: { ...doc.cast, [name]: +e.target.value },
                        })
                      }
                    >
                      <option value={0}>Default · Drama-3</option>
                      {doc.cast[name] &&
                        !items.some((v) => v.id === doc.cast[name]) && (
                          <option value={doc.cast[name]}>
                            Missing profile
                          </option>
                        )}
                      {items.map((v) => (
                        <option key={v.id} value={v.id}>
                          {label(v)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <a href="#Voice Lab">Open Voice Lab →</a>
                <details open={notes.length > 0}>
                  <summary>Voice check · {notes.length}</summary>
                  {notes.map((n) => (
                    <p key={n}>{n}</p>
                  ))}
                </details>
              </fieldset>
            </div>
            <div>
              <fieldset disabled={locked}>
                <legend>
                  Scene {index + 1} · {current.cues.length - pending.length}/
                  {current.cues.length} ready
                </legend>
                <div className="row">
                  <input
                    className="grow"
                    aria-label="Scene title"
                    maxLength={100}
                    value={current.title}
                    onChange={(e) => update({ title: e.target.value })}
                  />
                  {order(index, true)}
                  {doc.scenes.length > 1 &&
                    deletion(current.id, "Delete scene", () =>
                      change(
                        {
                          ...doc,
                          scenes: doc.scenes.filter((s) => s.id !== current.id),
                        },
                        Math.max(0, index - 1),
                      ),
                    )}
                </div>
                <div className="row">
                  <button
                    className="primary"
                    disabled={!pending.length || pending.some(missing)}
                    onClick={() => void generate(pending)}
                  >
                    Generate pending · {pending.length}
                  </button>
                  <button
                    disabled={!ready}
                    onClick={() => void preview(current.cues)}
                  >
                    <Play />
                    Preview scene
                  </button>
                  <select
                    aria-label="Scene format"
                    value={mp3 ? "mp3" : "wav"}
                    onChange={(e) => format(e.target.value === "mp3")}
                  >
                    <option value="wav">WAV</option>
                    <option value="mp3">MP3</option>
                  </select>
                  <button disabled={!ready} onClick={() => exportFile(false)}>
                    <Download />
                    Export scene
                  </button>
                </div>
                {pending.some(missing) && (
                  <p>
                    Connect{" "}
                    {pending.some((c) => !c.sfx && missing(c))
                      ? "Drama-3 "
                      : ""}
                    {pending.some((c) => c.sfx && missing(c)) ? "MOSS " : ""}in{" "}
                    <a href="#Models">Models</a> or link library takes.
                  </p>
                )}
                <audio
                  controls
                  hidden={!playing}
                  ref={player}
                  aria-label="Dialogue preview"
                />
                {!current.cues.length ? (
                  <div className="scene-empty">
                    <Clapperboard />
                    <h2>Start a scene</h2>
                    <p>
                      Add dialogue and sound cues below, or paste a screenplay
                      to detect speakers automatically.
                    </p>
                  </div>
                ) : (
                  <p>
                    Gap runs before the clip. Negative values overlap. An
                    overlay plays without moving the next cue.
                  </p>
                )}
                <datalist id="cast-list">
                  {cast.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
                {current.cues.map((c, i) => {
                  const done = available(c);
                  const options = c.sfx
                    ? effects.map((t) => [t.id, t.settings.prompt] as const)
                    : speech.map((t) => [t.id, t.recipe.source] as const);
                  return (
                    <article key={c.id}>
                      <div className="row">
                        <strong className="grow">
                          {i + 1} · {c.sfx ? "Sound effect" : "Dialogue"}
                        </strong>
                        <span>
                          {done
                            ? `Ready · #${c.take}`
                            : c.take
                              ? "Needs update"
                              : "Pending"}
                        </span>
                        {order(i)}
                        {deletion(c.id, `Delete cue ${i + 1}`, () =>
                          update({
                            cues: current.cues.filter((row) => row.id !== c.id),
                          }),
                        )}
                      </div>
                      {!c.sfx && (
                        <div className="row">
                          <label className="grow">
                            Character
                            <input
                              list="cast-list"
                              value={c.speaker}
                              maxLength={80}
                              onChange={(e) =>
                                patch(c, { speaker: e.target.value })
                              }
                            />
                          </label>
                          <label>
                            Emotion
                            <select
                              value={c.emotion}
                              onChange={(e) =>
                                patch(c, { emotion: e.target.value })
                              }
                            >
                              <option value="">Voice default</option>
                              {[
                                ...new Set(
                                  [...styles, c.emotion].filter(Boolean),
                                ),
                              ].map((s) => (
                                <option key={s}>{s}</option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {c.emotion && !styles.slice(0, 5).includes(c.emotion) && (
                        <p>
                          Delivery: {direction(c.emotion).style} ·{" "}
                          {direction(c.emotion).speed}× profile speed.
                        </p>
                      )}
                      <label>
                        {c.sfx ? "Sound prompt" : "Spoken line"}
                        <textarea
                          rows={2}
                          dir="auto"
                          maxLength={c.sfx ? 1000 : 5000}
                          value={c.text}
                          onChange={(e) => patch(c, { text: e.target.value })}
                        />
                      </label>
                      <div className="row">
                        {(
                          [
                            ["gap", "Gap (ms)", -30000, 30000],
                            ["gain", "Gain (dB)", -60, 12],
                            ["seconds", "SFX length (s)", 1, 30],
                          ] as const
                        ).map(([k, title, min, max]) =>
                          k === "seconds" && !c.sfx ? null : (
                            <label key={k}>
                              {title}
                              <input
                                type="number"
                                min={min}
                                max={max}
                                value={c[k]}
                                onChange={(e) =>
                                  patch(c, { [k]: Math.round(+e.target.value) })
                                }
                              />
                            </label>
                          ),
                        )}
                        <label>
                          <input
                            type="checkbox"
                            checked={c.overlay}
                            onChange={(e) =>
                              patch(c, { overlay: e.target.checked })
                            }
                          />{" "}
                          Overlay
                        </label>
                      </div>
                      <div className="row">
                        <select
                          className="grow"
                          aria-label={`Library take for cue ${i + 1}`}
                          value={done ? c.take : 0}
                          onChange={(e) =>
                            patch(c, {
                              take: +e.target.value,
                              stamp: signature(c, doc.cast),
                            })
                          }
                        >
                          <option value={0}>
                            Link {c.sfx ? "SFX" : "speech"} take…
                          </option>
                          {options.map(([id, text]) => (
                            <option key={id} value={id}>
                              #{id} · {text.slice(0, 65)}
                            </option>
                          ))}
                        </select>
                        <button
                          disabled={!done}
                          aria-label={`Play cue ${i + 1}`}
                          onClick={() => void preview([c])}
                        >
                          <Play />
                        </button>
                        <button
                          disabled={
                            missing(c) ||
                            !c.text.trim() ||
                            (!c.sfx && !c.speaker.trim())
                          }
                          onClick={() => void generate([c])}
                        >
                          {c.take ? "Regenerate" : "Generate"}
                        </button>
                      </div>
                      {done &&
                        options.find(([id]) => id === c.take)?.[1] !==
                          c.text && (
                          <p>
                            Linked take differs from this script. Review before
                            export.
                          </p>
                        )}
                    </article>
                  );
                })}
                <div className="row">
                  {[false, true].map((sfx) => (
                    <button
                      key={String(sfx)}
                      disabled={current.cues.length >= 128}
                      onClick={() =>
                        update({ cues: [...current.cues, cue(sfx)] })
                      }
                    >
                      <Plus />
                      {sfx ? "Add sound cue" : "Add dialogue"}
                    </button>
                  ))}
                </div>
              </fieldset>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
