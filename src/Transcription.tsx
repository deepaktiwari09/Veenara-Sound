import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { Download, FileAudio, Play, Save } from "lucide-react";
import { pause, pickFolder, useStudio } from "./native";
import { useQueue } from "./queue";
import "./transcription.css";

type Word = { text: string; start: number; end: number };
type Cue = Word & { speaker: string; words: Word[]; aligned: boolean };
type Doc = { path: string; duration: number; language: string; cues: Cue[] };
type Entry = { id: number; name: string; updated: number };
const languages =
  "en hi es fr de it pt ja zh yue ko ru ar bn ta te mr gu pa ur ml kn ne sv nl pl tr id vi th uk fa he el da fi no cs ro hu sw ca ms".split(
    " ",
  );
const names = new Intl.DisplayNames(["en"], { type: "language" });
const setup = "Transcription · Setup",
  asr = "Transcription · Listening",
  align = "Transcription · Aligning";
const seconds = (ms: number) => (ms / 1000).toFixed(3);
const changed = (cue: Cue, values: Partial<Word>): Cue => ({
  ...cue,
  ...values,
  words: [],
  aligned: false,
});

export function Transcription({ active }: { active: boolean }) {
  const { data, busy, run } = useStudio();
  const queued = useQueue((s) => s.jobs.length);
  const [manage, toggle] = useState(false);
  const [extras, include] = useState<boolean>();
  const [folder, choose] = useState("");
  const [speakers, detect] = useState(false);
  const [language, lang] = useState("auto");
  const [path, pick] = useState("");
  const [entries, list] = useState<Entry[]>([]);
  const [id, select] = useState(0);
  const [doc, set] = useState<Doc>();
  const [dirty, mark] = useState(false);
  const [status, say] = useState("");
  const [query, find] = useState("");
  const [replacement, replace] = useState("");
  const [speaker, target] = useState("");
  const [name, rename] = useState("");
  const [page, go] = useState(0);
  const [ext, format] = useState("srt");
  const [deleting, confirm] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const url = useRef("");
  const request = useRef(0);
  const advanced = extras ?? !!data?.asr_runtime;
  const runtime =
    folder || data?.asr_runtime || data?.tools_runtime || data?.drama_runtime;
  const locked = !!busy || !!queued;
  const canAlign =
    doc &&
    "zh en yue fr de it ja ko pt ru es".split(" ").includes(doc.language);
  const labels = [...new Set(doc?.cues.map((c) => c.speaker).filter(Boolean))];
  const matches =
    doc?.cues
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c.text.includes(query)) ?? [];
  const limit = 10;
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(matches.length / limit) - 1),
  );
  async function refresh() {
    list(await invoke<Entry[]>("transcript_list"));
  }
  function stop() {
    request.current++;
    audio.current?.pause();
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = "";
  }
  useEffect(() => {
    const off = listen<string>("asr-progress", (event) => say(event.payload));
    return () => {
      void off.then((f) => f());
    };
  }, []);
  useEffect(() => {
    if (active) void refresh().catch((e) => say(String(e)));
    return stop;
  }, [active]);
  async function install(external: boolean) {
    await run(async () => {
      const root = external ? await pickFolder() : null;
      if (external && !root) return;
      say("Checking packages…");
      await invoke("setup_asr", {
        folder: root,
        runtime: advanced ? runtime : null,
      });
      toggle(false);
      detect(advanced);
      say("Models verified.");
    }, setup);
  }
  async function load(key: number) {
    const next = await invoke<Doc>("transcript_open", { id: key });
    stop();
    select(key);
    set(next);
    find("");
    go(0);
    mark(false);
    target("");
    rename("");
    confirm(false);
    say("");
  }
  async function start() {
    say("Preparing audio…");
    await run(async () => {
      const key = await invoke<number>("transcribe", {
        path,
        language,
        speakers,
      });
      await load(key);
      await refresh();
    }, asr);
  }
  function edit(cues: Cue[]) {
    if (doc) {
      set({ ...doc, cues });
      mark(true);
      say("");
      confirm(false);
    }
  }
  function update(index: number, cue: Cue) {
    if (doc) edit(doc.cues.map((old, i) => (i === index ? cue : old)));
  }
  async function save() {
    if (!dirty) return;
    await invoke("transcript_save", { id, cues: doc?.cues });
    mark(false);
    say("Changes saved.");
    await refresh();
  }
  async function play(c: Cue) {
    if (!doc) return;
    stop();
    const token = request.current;
    try {
      const bytes = await invoke<ArrayBuffer>("tools_preview", {
        path: doc.path,
        start: c.start / 1000,
      });
      if (token !== request.current || !audio.current) return;
      const player = audio.current;
      player.src = url.current = URL.createObjectURL(
        new Blob([bytes], { type: "audio/wav" }),
      );
      player.ontimeupdate = () => {
        if (player.currentTime >= (c.end - c.start) / 1000) player.pause();
      };
      document.querySelector<HTMLAudioElement>("footer audio")?.pause();
      await player.play();
    } catch (e) {
      if (token === request.current) say(String(e));
    }
  }
  return (
    <div className="asr">
      <div className="row">
        <p>
          Local speech recognition ·{" "}
          {data?.asr_root ? "Whisper.cpp connected" : "Setup required"}
        </p>
        <button
          aria-expanded={manage || !data?.asr_root}
          onClick={() => toggle(!manage)}
          disabled={!data?.asr_root}
        >
          Manage models
        </button>
      </div>
      {(manage || !data?.asr_root) && (
        <section className="box">
          <h2>Whisper Large v3 Turbo</h2>
          <p>
            Download the multilingual model and Windows CPU runtime (582 MB) or
            connect a package folder.
          </p>
          <div className="row">
            <label>
              <input
                type="checkbox"
                checked={advanced}
                disabled={locked}
                onChange={(e) => include(e.target.checked)}
              />{" "}
              Include Nemotron speakers and Qwen3 alignment · +1.25 GB
            </label>
          </div>
          {advanced && (
            <div className="row">
              <p>{runtime || "Select audio.cpp 0.9.4 Windows Vulkan"}</p>
              <button
                disabled={locked}
                onClick={() =>
                  void run(async () => {
                    const dir = await pickFolder();
                    if (dir) choose(dir);
                  })
                }
              >
                Browse runtime
              </button>
            </div>
          )}
          <div className="row">
            <button
              className="primary"
              disabled={locked || (advanced && !runtime)}
              onClick={() => void install(false)}
            >
              Download / verify
            </button>
            <button
              disabled={locked || (advanced && !runtime)}
              onClick={() => void install(true)}
            >
              Connect package folder
            </button>
          </div>
        </section>
      )}
      <section className="box">
        <h2>New transcript</h2>
        <div className="row">
          <button
            className={!path ? "primary" : undefined}
            disabled={locked}
            onClick={() =>
              void run(async () => {
                const file = await open({
                  multiple: false,
                  filters: [
                    {
                      name: "Audio or video",
                      extensions:
                        "wav mp3 flac ogg m4a aac aiff mp4 mov webm mkv avi wma".split(
                          " ",
                        ),
                    },
                  ],
                });
                if (file) pick(file);
              })
            }
          >
            <FileAudio />
            Choose audio or video
          </button>
          <p title={path}>
            {path.split(/[\\/]/).pop() || "Audio or video · up to one hour"}
          </p>
        </div>
        <div className="row">
          <label>
            Language
            <select
              disabled={locked}
              value={language}
              onChange={(e) => lang(e.target.value)}
            >
              <option value="auto">Detect automatically</option>
              {languages.map((l) => (
                <option key={l} value={l}>
                  {names.of(l)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              disabled={locked || !data?.asr_runtime}
              checked={speakers}
              onChange={(e) => detect(e.target.checked)}
            />{" "}
            Identify speakers{!data?.asr_runtime ? " · needs Nemotron" : ""}
          </label>
          <button
            className="primary"
            disabled={locked || dirty || !path || !data?.asr_root}
            onClick={() => void start()}
          >
            Transcribe
          </button>
        </div>
      </section>
      <div className="row">
        <span role="status">{status}</span>
        {[asr, align, setup].includes(busy) && (
          <button
            onClick={() =>
              void run(() =>
                busy === setup ? pause() : invoke("cancel_generation"),
              )
            }
          >
            {busy === setup ? "Pause" : "Cancel"}
          </button>
        )}
      </div>
      {entries.length > 0 && (
        <div className="row">
          <label>
            Saved transcripts
            <select
              disabled={locked || dirty}
              value={id}
              onChange={(e) =>
                void run(() => load(+e.target.value), "Transcription · Opening")
              }
            >
              <option disabled value={0}>
                Open a transcript
              </option>
              {entries.map((t) => (
                <option key={t.id} value={t.id}>
                  #{t.id} · {t.name} ·{" "}
                  {new Date(t.updated * 1000).toLocaleString()}
                </option>
              ))}
            </select>
          </label>
          {doc && (
            <button
              disabled={locked || dirty}
              onClick={() => confirm(!deleting)}
            >
              {deleting ? "Keep transcript" : "Delete"}
            </button>
          )}
          {deleting && (
            <button
              disabled={locked}
              onClick={() =>
                void run(async () => {
                  await invoke("transcript_delete", { id });
                  stop();
                  set(undefined);
                  select(0);
                  confirm(false);
                  say("");
                  await refresh();
                }, "Transcription · Deleting")
              }
            >
              Confirm deletion
            </button>
          )}
        </div>
      )}
      {doc && (
        <fieldset className="box" disabled={locked}>
          <legend>
            {names.of(doc.language)} · {doc.cues.length} subtitles ·{" "}
            {seconds(doc.duration)} s
          </legend>
          <div className="row">
            <button
              className="primary"
              disabled={!dirty}
              onClick={() => void run(save, "Transcription · Saving")}
            >
              <Save />
              {dirty ? "Save changes" : "Saved"}
            </button>
            {dirty && (
              <button
                onClick={() =>
                  void run(() => load(id), "Transcription · Opening")
                }
              >
                Discard changes
              </button>
            )}
            <label>
              Format
              <select value={ext} onChange={(e) => format(e.target.value)}>
                {["srt", "vtt", "txt", "json"].map((f) => (
                  <option key={f} value={f}>
                    {f.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
            <button
              onClick={() =>
                void run(async () => {
                  await save();
                  const dest = await invoke<string | null>(
                    "transcript_export",
                    { id, ext },
                  );
                  if (dest) say(`Saved ${dest}`);
                }, "Transcription · Exporting")
              }
            >
              <Download />
              {dirty ? "Save & export" : "Export"}
            </button>
          </div>
          <search className="row">
            <label>
              Find
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  find(e.target.value);
                  go(0);
                }}
              />
            </label>
            <label>
              Replace with
              <input
                value={replacement}
                onChange={(e) => replace(e.target.value)}
              />
            </label>
            <button
              disabled={!query || !matches.length}
              onClick={() => {
                edit(
                  doc.cues.map((c) =>
                    c.text.includes(query)
                      ? changed(c, {
                          text: c.text.replaceAll(query, () => replacement),
                        })
                      : c,
                  ),
                );
                find("");
                go(0);
              }}
            >
              Replace all
            </button>
          </search>
          {labels.length > 0 && (
            <div className="row">
              <label>
                Speaker
                <select
                  value={speaker}
                  onChange={(e) => target(e.target.value)}
                >
                  <option value="">Choose speaker</option>
                  {labels.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              <label>
                New name
                <input
                  value={name}
                  maxLength={80}
                  onChange={(e) => rename(e.target.value)}
                />
              </label>
              <button
                disabled={!labels.includes(speaker) || !name.trim()}
                onClick={() => {
                  edit(
                    doc.cues.map((c) =>
                      c.speaker === speaker
                        ? { ...c, speaker: name.trim() }
                        : c,
                    ),
                  );
                  target("");
                  rename("");
                }}
              >
                Rename all
              </button>
            </div>
          )}
          <p>
            Times in seconds. Editing text or timing clears that cue’s word
            estimates.{" "}
            {!canAlign
              ? "Forced alignment is unavailable for this language."
              : !data?.asr_runtime
                ? "Connect Qwen3 to align edited cues."
                : ""}
          </p>
          <audio ref={audio} controls aria-label="Cue playback" />
          <div className="row">
            <strong>{matches.length} matching cues</strong>
            <button disabled={!current} onClick={() => go(current - 1)}>
              Previous
            </button>
            <span>
              {current + 1} / {Math.max(1, Math.ceil(matches.length / limit))}
            </span>
            <button
              disabled={(current + 1) * limit >= matches.length}
              onClick={() => go(current + 1)}
            >
              Next
            </button>
          </div>
          {matches
            .slice(current * limit, current * limit + limit)
            .map(({ c, i }) => (
              <article key={i}>
                <div className="row">
                  <button
                    aria-label={`Play cue ${i + 1}`}
                    onClick={() => void play(c)}
                  >
                    <Play />
                    {i + 1}
                  </button>
                  {(["start", "end"] as const).map((k) => (
                    <label key={k}>
                      {k === "start" ? "Start" : "End"}
                      <input
                        type="number"
                        min={0}
                        max={doc.duration / 1000}
                        step={0.001}
                        value={c[k] / 1000}
                        onChange={(e) =>
                          update(
                            i,
                            changed(c, {
                              [k]: Math.round(+e.target.value * 1000),
                            }),
                          )
                        }
                      />
                    </label>
                  ))}
                  <label>
                    Speaker
                    <input
                      maxLength={80}
                      value={c.speaker}
                      onChange={(e) =>
                        update(i, { ...c, speaker: e.target.value })
                      }
                    />
                  </label>
                  {canAlign && data?.asr_runtime && (
                    <button
                      onClick={() =>
                        void run(async () => {
                          say(`Aligning cue ${i + 1}…`);
                          const words = await invoke<Word[]>("align_cue", {
                            id,
                            cue: c,
                          });
                          update(i, { ...c, words, aligned: true });
                        }, align)
                      }
                    >
                      Align words
                    </button>
                  )}
                </div>
                <label htmlFor={`subtitle-${i}`}>Subtitle {i + 1}</label>
                <textarea
                  id={`subtitle-${i}`}
                  rows={2}
                  dir="auto"
                  lang={doc.language}
                  value={c.text}
                  maxLength={2000}
                  onChange={(e) =>
                    update(i, changed(c, { text: e.target.value }))
                  }
                />
                {c.words.length > 0 && (
                  <details>
                    <summary>
                      {c.words.length} {c.aligned ? "aligned" : "estimated"}{" "}
                      word timestamps
                    </summary>
                    <div className="row">
                      {c.words.map((w, j) => (
                        <span key={j}>
                          {w.text} · {seconds(w.start)}–{seconds(w.end)}
                        </span>
                      ))}
                    </div>
                  </details>
                )}
              </article>
            ))}
        </fieldset>
      )}
    </div>
  );
}
