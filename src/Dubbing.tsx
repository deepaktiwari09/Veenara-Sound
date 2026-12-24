import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { useStudio, pause, pickFolder } from "./native";
import { useQueue } from "./queue";
import { useVoices, label, settings } from "./voices";
import {
  draft,
  segments,
  history,
  narrate,
  cancelSpeech,
  type Recording,
} from "./narration";
import { characterSeed } from "./screenplay";
import "./dubbing.css";

type Line = {
  start: number;
  end: number;
  speaker: string;
  source: string;
  text: string;
  voice: number | null;
  take: number | null;
  attempt: number;
};
type Version = {
  target: string;
  lines: Line[];
  background: string;
  level: number;
};
export type Entry = {
  id: number;
  name: string;
  separated: boolean;
  document: {
    duration: number;
    language: string;
    original: Line[];
    versions: Version[];
  };
};
const targets = "en hi es fr de it pt ja ko ru ar".split(" ");
const names = new Intl.DisplayNames(["en"], { type: "language" });
const options = targets.map((code) => (
  <option key={code} value={code}>
    {names.of(code)}
  </option>
));
function divide(text: string) {
  const chars = Array.from(text.trim());
  const mid = Math.ceil(chars.length / 2);
  const space = chars.findIndex((s, i) => i >= mid && /\s/.test(s));
  const at = space < 0 ? mid : space;
  return [chars.slice(0, at).join("").trim(), chars.slice(at).join("").trim()];
}
export function Dubbing({ active }: { active: boolean }) {
  const { data, busy, run } = useStudio();
  const queued = useQueue((s) => s.jobs.length);
  const { items, refresh } = useVoices();
  const [projects, list] = useState<[number, string][]>([]);
  const [entry, set] = useState<Entry>();
  const [language, lang] = useState("auto"),
    [speakers, detect] = useState(false);
  const [target, select] = useState("hi"),
    [page, go] = useState(0);
  const [dirty, mark] = useState(false),
    [deleting, confirm] = useState(false);
  const [takes, library] = useState<Recording[]>([]);
  const [status, say] = useState(""),
    [kind, format] = useState("video");
  const [media, show] = useState(""),
    [time, seek] = useState(0);
  const player = useRef<HTMLVideoElement>(null),
    cancel = useRef(false);
  const doc = entry?.document,
    versions = doc?.versions ?? [];
  const v = versions.find((row) => row.target === target);
  const lines = v?.lines ?? [];
  const ready = (c: Line) => takes.some((t) => t.id === c.take);
  const pending = lines.filter((c) => !ready(c));
  const caption = lines.find((c) => c.start <= time && time < c.end);
  const reload = async () => list(await invoke<[number, string][]>("dub_list"));
  const recordings = async () => library(await history());
  useEffect(() => {
    const off = listen<string>("dub-progress", (e) => say(e.payload));
    return () => {
      void off.then((f) => f());
    };
  }, []);
  useEffect(() => {
    if (active)
      void Promise.all([reload(), recordings(), refresh()]).catch((e) =>
        say(String(e)),
      );
    else player.current?.pause();
  }, [active]);
  useEffect(
    () => () => {
      if (media) URL.revokeObjectURL(media);
    },
    [media],
  );
  function switchTo(e?: Entry) {
    set(e);
    mark(false);
    confirm(false);
    go(0);
    show("");
    select(
      e?.document.versions[0]?.target ??
        (e?.document.language === "hi" ? "en" : "hi"),
    );
  }
  function change(next: Version) {
    const all = v
      ? versions.map((row) => (row === v ? next : row))
      : [...versions, next];
    set({ ...entry!, document: { ...doc!, versions: all } });
    mark(true);
    show("");
    confirm(false);
    return all;
  }
  function edit(c: Line, patch: Partial<Line>) {
    change({
      ...v!,
      lines: lines.map((row) => (row === c ? { ...c, ...patch } : row)),
    });
  }
  async function save(all = versions) {
    await invoke("dub_save", { id: entry!.id, versions: all });
    mark(false);
  }
  async function job(name: string, fn: () => Promise<void>) {
    cancel.current = false;
    player.current?.pause();
    say(name + "…");
    const ok = await run(async () => {
      if (dirty) await save();
      await fn();
    }, `Dubbing · ${name}`);
    if (!ok) say(cancel.current ? "Stopped." : "Check the error above.");
  }
  function setup(external: boolean) {
    void job("Setup", async () => {
      const folder = external ? await pickFolder() : null;
      if (external && !folder) return say("");
      await invoke("setup_translation", { folder });
      say("Translation ready.");
    });
  }
  function importVideo() {
    void job("Import", async () => {
      const path = await open({
        filters: [
          { name: "Video", extensions: ["mp4", "mov", "mkv", "webm", "avi"] },
        ],
      });
      if (!path) return say("");
      const e = await invoke<Entry>("dub_import", { path, language, speakers });
      switchTo(e);
      await reload();
      say("Transcript ready. Choose a target language and create a version.");
    });
  }
  function translate(rows: Line[]) {
    void job("Translate", async () => {
      const result = await invoke<string[]>("translate_dialogue", {
        lines: rows.map((c) => c.source),
        target,
      });
      const next = lines.map((c) => {
        const i = rows.indexOf(c);
        return i < 0 ? c : { ...c, text: result[i], take: null };
      });
      await save(change({ ...v!, lines: next }));
      say("Translation saved. Review before generating speech.");
    });
  }
  function generate(rows: Line[]) {
    void job("Speech", async () => {
      const next = [...lines];
      for (const [i, c] of rows.entries()) {
        if (cancel.current) break;
        say(`Generating ${i + 1} / ${rows.length}…`);
        const voice = items.find((a) => a.id === c.voice);
        if (c.voice && !voice) throw Error("Reassign the missing voice.");
        const input = {
          ...draft,
          ...settings(voice),
          language:
            target === "hi" ? "Hindi" : target === "en" ? "English" : "Auto",
          source: c.text,
        };
        const seed =
          ((voice?.profile.seed ?? characterSeed(c.speaker)) + c.attempt) %
          2147483647;
        const take = await narrate({ ...input, lines: segments(input, seed) });
        next[lines.indexOf(c)] = { ...c, take, attempt: c.attempt + 1 };
        await save(change({ ...v!, lines: [...next] }));
        await recordings();
      }
      say("Finished takes saved.");
    });
  }
  function preview(kind: string, index?: number) {
    void job("Preview", async () => {
      show("");
      const bytes = await invoke<ArrayBuffer>("dub_preview", {
        id: entry!.id,
        target,
        kind,
        index: index ?? null,
      });
      const video = kind === "preview" || kind === "reference";
      const url = URL.createObjectURL(
        new Blob([bytes], { type: video ? "video/mp4" : "audio/wav" }),
      );
      seek(kind === "cue" ? -1 : 0);
      show(url);
      say(
        kind === "preview"
          ? "Dub preview"
          : kind === "reference"
            ? "Original video"
            : kind === "cue"
              ? "Duration-matched take"
              : "Background only",
      );
    });
  }
  function split(c: Line) {
    const mid = Math.floor((c.start + c.end) / 2);
    const source = divide(c.source),
      text = divide(c.text);
    change({
      ...v!,
      lines: lines.flatMap((row) =>
        row !== c
          ? [row]
          : [0, 1].map((i) => ({
              ...c,
              start: i ? mid : c.start,
              end: i ? c.end : mid,
              source: source[i],
              text: text[i],
              take: null,
              attempt: 0,
            })),
      ),
    });
  }
  const missing = lines.filter((c) => !c.text.trim());
  const complete = !pending.length && !!v;
  return (
    <div className="dub">
      <div className="row">
        <span role="status">{status}</span>
        {busy.startsWith("Dubbing") && (
          <button
            onClick={() => {
              cancel.current = true;
              void (busy.endsWith("Setup") ? pause() : cancelSpeech());
            }}
          >
            Cancel
          </button>
        )}
      </div>
      <fieldset disabled={!!busy || !!queued}>
        <details className="box" open={!data?.translation_root}>
          <summary>
            Local models · HY-MT1.5{" "}
            {data?.translation_root ? "connected" : "setup"}
          </summary>
          <p>
            Use <a href="#Transcription">Whisper and optional Nemotron</a> for
            import, <a href="#Audio Tools">HTDemucs</a> for separation and{" "}
            <a href="#Models">Drama-3</a> for speech. Translation runs on CPU.
            You can also type translations and link recordings.
          </p>
          <div className="row">
            <button onClick={() => setup(false)}>
              Download &amp; verify · 1.16 GB
            </button>
            <button onClick={() => setup(true)}>
              Connect translation folder
            </button>
          </div>
          <p>
            External folder: HY-MT1.5-1.8B-Q4_K_M.gguf and
            llama-b13689-bin-win-cpu-x64.zip
          </p>
        </details>
        <section className="box">
          <h2>
            {entry ? "Source video" : "Start a dub or open a saved project"}
          </h2>
          <div className="row">
            <select
              aria-label="Dubbing project"
              value={entry?.id ?? 0}
              onChange={(e) => {
                const id = +e.target.value;
                void job("Open", async () => {
                  switchTo(
                    id ? await invoke<Entry>("dub_open", { id }) : undefined,
                  );
                  say("");
                });
              }}
            >
              <option value={0}>Open project…</option>
              {projects.map(([id, name]) => (
                <option key={id} value={id}>
                  {name} · #{id}
                </option>
              ))}
            </select>
            <select
              aria-label="Source language"
              value={language}
              onChange={(e) => lang(e.target.value)}
            >
              <option value="auto">Detect source language</option>
              {options}
            </select>
            <label>
              <input
                type="checkbox"
                checked={speakers}
                disabled={!data?.asr_runtime}
                onChange={(e) => detect(e.target.checked)}
              />{" "}
              Detect speakers
            </label>
            <button
              className="primary"
              onClick={importVideo}
              disabled={!data?.asr_root}
            >
              Import &amp; transcribe
            </button>
          </div>
          {!entry && (
            <p>
              Import up to five minutes of video. Keep the original in place for
              previews and video export.{" "}
              {!data?.asr_root && (
                <a href="#Transcription">Set up Whisper first.</a>
              )}
            </p>
          )}
          {entry && doc && (
            <>
              <p>
                {entry.name} · {doc.language} ·{" "}
                {(doc.duration / 1000).toFixed(3)} s · {doc.original.length}{" "}
                source cues
              </p>
              <div className="row">
                <button onClick={() => preview("reference")}>
                  Original video
                </button>
                {entry.separated ? (
                  <button onClick={() => preview("background")}>
                    Listen to background
                  </button>
                ) : (
                  <button
                    disabled={!data?.tools_runtime}
                    onClick={() =>
                      void job("Separate", async () => {
                        await invoke("dub_separate", { id: entry.id });
                        set({ ...entry, separated: true });
                        say("Background ready. Select it in the mix.");
                      })
                    }
                  >
                    Separate background
                  </button>
                )}
                <button onClick={() => confirm(!deleting)}>
                  {deleting ? "Keep project" : "Delete project"}
                </button>
                {deleting && (
                  <button
                    onClick={() =>
                      void run(async () => {
                        await invoke("dub_delete", { id: entry.id });
                        switchTo();
                        await reload();
                        say("Project deleted.");
                      }, "Dubbing · Delete")
                    }
                  >
                    Delete all versions &amp; extracted audio
                  </button>
                )}
              </div>
            </>
          )}
        </section>
        {entry && doc && (
          <>
            <section className="box">
              <div className="row">
                <h2>Language versions</h2>
                <select
                  aria-label="Target language"
                  value={target}
                  onChange={(e) => {
                    select(e.target.value);
                    go(0);
                    show("");
                    say("");
                  }}
                >
                  {targets.map((code) => (
                    <option key={code} value={code}>
                      {names.of(code)}
                      {versions.some((row) => row.target === code)
                        ? " · saved version"
                        : ""}
                    </option>
                  ))}
                </select>
                {!v && (
                  <button
                    className="primary"
                    onClick={() =>
                      void job("Create", async () => {
                        await save(
                          change({
                            target,
                            lines: doc.original.map((c) => ({
                              ...c,
                              text: doc.language === target ? c.source : "",
                            })),
                            background: entry.separated ? "separated" : "off",
                            level: -6,
                          }),
                        );
                        say("Version created.");
                      })
                    }
                  >
                    Create version
                  </button>
                )}
                <button
                  disabled={!dirty}
                  onClick={() => void job("Save", async () => say("Saved."))}
                >
                  {dirty ? "Save changes" : "Saved"}
                </button>
              </div>
              {v && (
                <>
                  <div className="row">
                    <button
                      disabled={!missing.length || !data?.translation_root}
                      onClick={() => translate(missing.slice(0, 256))}
                    >
                      Translate missing ({Math.min(256, missing.length)})
                    </button>
                    <button
                      disabled={
                        !pending.length ||
                        pending.some((c) => !c.text.trim()) ||
                        !data?.drama
                      }
                      onClick={() => generate(pending)}
                    >
                      Generate missing ({pending.length})
                    </button>
                    <button
                      disabled={!complete}
                      onClick={() => preview("preview")}
                    >
                      Preview dub
                    </button>
                  </div>
                  <div className="row">
                    <select
                      aria-label="Background"
                      value={v.background}
                      onChange={(e) =>
                        change({ ...v, background: e.target.value })
                      }
                    >
                      <option value="off">Voice only</option>
                      <option value="separated" disabled={!entry.separated}>
                        Separated background
                      </option>
                      <option value="original">Original incl. speech</option>
                    </select>
                    {v.background !== "off" && (
                      <label>
                        Background {v.level} dB{" "}
                        <input
                          type="range"
                          min="-60"
                          max="6"
                          value={v.level}
                          onChange={(e) =>
                            change({ ...v, level: +e.target.value })
                          }
                        />
                      </label>
                    )}
                  </div>
                </>
              )}
              <div className="row">
                <select
                  aria-label="Export format"
                  value={kind}
                  onChange={(e) => format(e.target.value)}
                >
                  <option value="video">Dubbed MP4 + subtitles</option>
                  <option value="tracks">Speaker WAV tracks</option>
                  <option value="mix">Mixed WAV</option>
                  <option value="subtitles">Translated SRT</option>
                  <option value="original">Original WAV</option>
                  <option value="background">Background WAV</option>
                </select>
                <button
                  disabled={
                    kind === "background"
                      ? !entry.separated
                      : kind === "original"
                        ? false
                        : kind === "subtitles"
                          ? !v || !!missing.length
                          : !complete || (kind === "video" && !!missing.length)
                  }
                  onClick={() =>
                    void job("Export", async () => {
                      const files = await invoke<string[]>("dub_export", {
                        id: entry.id,
                        target,
                        kind,
                      });
                      say(
                        files.length
                          ? `Saved ${files.join(", ")}`
                          : "Export canceled.",
                      );
                    })
                  }
                >
                  Export to folder
                </button>
              </div>
              {media && (
                <>
                  <video
                    controls
                    ref={player}
                    src={media}
                    onTimeUpdate={(e) => {
                      if (time >= 0) seek(e.currentTarget.currentTime * 1000);
                    }}
                  />
                  <p className="dub-caption" dir="auto">
                    {caption && `${caption.speaker}: ${caption.text}`}
                  </p>
                </>
              )}
            </section>
            {v && (
              <>
                <div className="row">
                  <h2>
                    Dialogue · {lines.length - pending.length}/{lines.length}{" "}
                    linked
                  </h2>
                  <button disabled={!page} onClick={() => go(page - 1)}>
                    Previous
                  </button>
                  <span>
                    {page + 1} / {Math.ceil(lines.length / 10)}
                  </span>
                  <button
                    disabled={(page + 1) * 10 >= lines.length}
                    onClick={() => go(page + 1)}
                  >
                    Next
                  </button>
                </div>
                <small>
                  Times in milliseconds. Save before closing. Text or voice
                  changes unlink the take. Review pronunciation, especially
                  outside English and Hindi.
                </small>
                {lines.slice(page * 10, page * 10 + 10).map((c, n) => {
                  const index = page * 10 + n;
                  const take = takes.find((t) => t.id === c.take);
                  return (
                    <section key={`${target}-${index}`} className="box">
                      <div className="row">
                        <strong>#{index + 1}</strong>
                        {(["start", "end"] as const).map((key) => (
                          <label key={key}>
                            {key}{" "}
                            <input
                              type="number"
                              min="0"
                              max={doc.duration}
                              value={c[key]}
                              onChange={(e) =>
                                edit(c, {
                                  [key]: Math.min(
                                    doc.duration,
                                    Math.max(0, Math.round(+e.target.value)),
                                  ),
                                })
                              }
                            />
                          </label>
                        ))}
                        <input
                          aria-label="Speaker"
                          maxLength={80}
                          value={c.speaker}
                          onChange={(e) => edit(c, { speaker: e.target.value })}
                        />
                        <button
                          disabled={
                            c.end - c.start < 100 || lines.length >= 1000
                          }
                          onClick={() => split(c)}
                        >
                          Split
                        </button>
                      </div>
                      <div className="dub-text">
                        <label>
                          Source
                          <textarea
                            dir="auto"
                            maxLength={2000}
                            value={c.source}
                            onChange={(e) =>
                              edit(c, { source: e.target.value })
                            }
                          />
                        </label>
                        <label>
                          {names.of(target)}
                          <textarea
                            dir="auto"
                            maxLength={2000}
                            value={c.text}
                            onChange={(e) =>
                              edit(c, { text: e.target.value, take: null })
                            }
                          />
                        </label>
                      </div>
                      <div className="row">
                        <button
                          disabled={!data?.translation_root || !c.source.trim()}
                          onClick={() => translate([c])}
                        >
                          {c.text ? "Retranslate" : "Translate"}
                        </button>
                        <select
                          aria-label="Voice"
                          value={c.voice ?? 0}
                          onChange={(e) =>
                            edit(c, {
                              voice: +e.target.value || null,
                              take: null,
                              attempt: 0,
                            })
                          }
                        >
                          <option value={0}>Default · speaker seed</option>
                          {items.map((a) => (
                            <option key={a.id} value={a.id}>
                              {label(a)}
                            </option>
                          ))}
                        </select>
                        <button
                          onClick={() =>
                            change({
                              ...v,
                              lines: lines.map((row) =>
                                row.speaker.trim() === c.speaker.trim() &&
                                row.voice !== c.voice
                                  ? {
                                      ...row,
                                      voice: c.voice,
                                      take: null,
                                      attempt: 0,
                                    }
                                  : row,
                              ),
                            })
                          }
                        >
                          Apply voice to speaker
                        </button>
                      </div>
                      <div className="row">
                        <select
                          aria-label="Speech take"
                          value={take?.id ?? 0}
                          onChange={(e) =>
                            edit(c, { take: +e.target.value || null })
                          }
                        >
                          <option value={0}>Link speech take…</option>
                          {takes.map((t) => (
                            <option key={t.id} value={t.id}>
                              #{t.id} · {t.recipe.source.slice(0, 70)}
                            </option>
                          ))}
                        </select>
                        <button
                          disabled={!c.text.trim() || !data?.drama}
                          onClick={() => generate([c])}
                        >
                          {take ? "Regenerate" : "Generate"}
                        </button>
                        <button
                          disabled={!take}
                          onClick={() => preview("cue", index)}
                        >
                          Play fitted
                        </button>
                      </div>
                      {take && take.recipe.source !== c.text && (
                        <small>
                          Linked recording text differs from this translation.
                        </small>
                      )}
                    </section>
                  );
                })}
              </>
            )}
          </>
        )}
      </fieldset>
    </div>
  );
}
