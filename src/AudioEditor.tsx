import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { exclusive } from "./engineQueue";
import { useStudio } from "./native";
import {
  Play,
  Pause,
  SkipBack,
  Undo2,
  Redo2,
  Scissors,
  Copy,
  Trash2,
  Plus,
  Flag,
  Download,
  Magnet,
  Camera,
  Film,
} from "lucide-react";
import { history, speechPreview } from "./narration";
import { library, preview } from "./queue";
import { TimelineBoard } from "./TimelineBoard";
import {
  timeline,
  track,
  clip,
  uid,
  clamp,
  clock,
  end,
  trim,
  fade,
  fades,
  point,
  valueAt,
  split,
  crossfade,
  captions,
  duration,
  maxTime,
  rate,
  bounce,
  schedule,
  wav,
  type Timeline,
  type Track,
  type Clip,
  type Sources,
  type Caption,
} from "./timeline";
import "./editor.css";

type Entries = [string, string][];
const list = (project?: string) =>
  invoke<Entries>("timeline_list", { project: project ?? null });
const media = (project: string, id: string) =>
  invoke<ArrayBuffer>("timeline_media", { project, id });
const store = (project: string, id: string, bytes: Uint8Array) =>
  invoke<void>("timeline_put", bytes, {
    headers: { "x-project": project, "x-asset": id },
  });
const decode = async (bytes: ArrayBuffer) => {
  const ctx = new OfflineAudioContext(2, 1, rate);
  const b = await ctx.decodeAudioData(bytes.slice(0));
  if (b.duration > 300 || b.duration < 0.001)
    throw Error("Select an audio file up to five minutes long.");
  return b;
};
function NumberField({
  title,
  value,
  min,
  max,
  set,
}: {
  title: string;
  value: number;
  min: number;
  max: number;
  set: (v: number) => void;
}) {
  const [text, show] = useState(String(value));
  useEffect(() => show(String(value)), [value]);
  return (
    <label>
      {title}
      <input
        type="number"
        value={text}
        min={min}
        max={max}
        onChange={(e) => show(e.target.value)}
        onBlur={() => {
          const n = text ? clamp(Math.round(+text), min, max) : value;
          show(String(n));
          if (n !== value) set(n);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </label>
  );
}
export function AudioEditor({ active }: { active: boolean }) {
  const [doc, set] = useState(timeline);
  useEffect(() => {
    const reload = (event: Event) => {
      if ((event as CustomEvent<string>).detail === doc.id)
        void task(() => open(doc.id));
    };
    window.addEventListener("agent-timeline", reload);
    const openChapter = (event: Event) =>
      void task(() => open((event as CustomEvent<string>).detail));
    window.addEventListener("open-chapter", openChapter);
    return () => {
      window.removeEventListener("agent-timeline", reload);
      window.removeEventListener("open-chapter", openChapter);
    };
  }, [doc.id]);
  const [projects, projectList] = useState<Entries>([]);
  const [versions, versionList] = useState<Entries>([]);
  const [assets, assetList] = useState<Entries>([]);
  const [past, back] = useState<Timeline[]>([]),
    [future, forward] = useState<Timeline[]>([]);
  const [trId, lane] = useState(doc.tracks[0].id),
    [id, pick] = useState("");
  const [ms, time] = useState(0),
    [zoom, scale] = useState(48),
    [magnet, snapping] = useState(true);
  const [running, playing] = useState(false),
    [busy, lock] = useState(false);
  const [status, say] = useState(""),
    [error, fail] = useState(""),
    [saving, saved] = useState("New mix");
  const [remove, confirm] = useState(false),
    [snapshot, nameVersion] = useState("");
  const [url, showVideo] = useState(""),
    [tab, inspect] = useState("Clip");
  const [overlap, setOverlap] = useState(250),
    [marker, setMarker] = useState("");
  const [automation, mode] = useState<"levels" | "pans">("levels");
  const [selection, subtitle] = useState("");
  const buffers = useRef<Sources>(new Map());
  const video = useRef<HTMLVideoElement>(null),
    audio = useRef<HTMLInputElement>(null),
    movie = useRef<HTMLInputElement>(null),
    subs = useRef<HTMLInputElement>(null);
  const transport = useRef<{ ctx: AudioContext; frame: number } | null>(null);
  const serial = useRef(Promise.resolve()),
    unsaved = useRef<Timeline | null>(null),
    generation = useRef(0);
  const tr = doc.tracks.find((t) => t.id === trId) ?? doc.tracks[0];
  const c = doc.clips.find((c) => c.id === id);
  const next =
    c &&
    doc.clips
      .filter((o) => o.track === c.track && o.id !== id && o.start >= c.start)
      .sort((a, b) => a.start - b.start)[0];
  const cap = doc.captions.find((s) => s.id === selection);
  const length = duration(doc);
  const currentText = doc.captions
    .filter((s) => s.start <= ms && s.end > ms)
    .map((s) => s.text)
    .join("\n");
  const sourceLength = c
    ? Math.round((buffers.current.get(c.asset)?.duration || 0) * 1000)
    : 0;
  const [fi, fo] = c ? fades(c) : [0, 0];
  const known = projects.some(([key]) => key === doc.id);
  const agentBusy = useStudio((s) => /^(Agent|Production)/.test(s.busy));
  const disabled = busy || !active || agentBusy;
  const updating = useRef(false);
  function pause() {
    const t = transport.current;
    if (t) {
      cancelAnimationFrame(t.frame);
      void t.ctx.close();
      transport.current = null;
    }
    video.current?.pause();
    playing(false);
  }
  function seek(v: number) {
    pause();
    time(clamp(Math.round(v), 0, maxTime));
  }
  useEffect(() => {
    if (!running && video.current && url) video.current.currentTime = ms / 1000;
  }, [ms, running, url]);
  function play() {
    if (running) {
      pause();
      return;
    }
    if (!length) return;
    const start = ms >= length ? 0 : ms;
    const ctx = new AudioContext({ sampleRate: rate });
    const t = { ctx, frame: 0 };
    transport.current = t;
    try {
      const when = ctx.currentTime + 0.055;
      schedule(ctx, doc, buffers.current, start, when);
      document.querySelector<HTMLAudioElement>("footer audio")?.pause();
      void ctx.resume().catch((e) => {
        if (t === transport.current) {
          pause();
          fail(String(e));
        }
      });
      if (video.current && start < (doc.video?.duration ?? 0)) {
        video.current.currentTime = start / 1000;
        void video.current.play().catch(() => {
          if (t === transport.current) fail("Video playback unavailable.");
        });
      }
      playing(true);
      const tick = () => {
        if (t !== transport.current) return;
        const now = Math.min(
          length,
          start + Math.max(0, Math.round((ctx.currentTime - when) * 1000)),
        );
        time(now);
        const v = video.current;
        if (
          v &&
          now < (doc.video?.duration ?? 0) &&
          !v.seeking &&
          Math.abs(v.currentTime - now / 1000) > 0.12
        )
          v.currentTime = now / 1000;
        if (now >= length) pause();
        else t.frame = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) {
      pause();
      fail(String(e));
    }
  }
  useEffect(() => {
    if (!active) {
      pause();
      return;
    }
    void list()
      .then(projectList)
      .catch((e) => fail(String(e)));
    void Promise.all([history(), library()])
      .then(([a, b]) =>
        assetList([
          ...a.map(
            (t) =>
              [
                `speech:${t.id}`,
                `Speech #${t.id} · ${t.recipe.source.slice(0, 54)}`,
              ] as [string, string],
          ),
          ...b.map(
            (t) =>
              [
                `effect:${t.id}`,
                `SFX #${t.id} · ${t.settings.prompt.slice(0, 54)}`,
              ] as [string, string],
          ),
        ]),
      )
      .catch((e) => fail(String(e)));
    return pause;
  }, [active]);
  useEffect(() => {
    showVideo("");
    if (!doc.video) return;
    let gone = false,
      src = "";
    const ref = doc.video;
    void media(doc.id, ref.asset)
      .then((bytes) => {
        if (gone) return;
        src = URL.createObjectURL(new Blob([bytes], { type: ref.type }));
        showVideo(src);
      })
      .catch((e) => fail(String(e)));
    return () => {
      gone = true;
      if (src) URL.revokeObjectURL(src);
    };
  }, [doc.id, doc.video?.asset]);
  async function task(action: () => Promise<void>) {
    if (updating.current) return;
    updating.current = true;
    lock(true);
    fail("");
    say("");
    pause();
    try {
      await action();
    } catch (e) {
      fail(String(e));
    } finally {
      lock(false);
      updating.current = false;
    }
  }
  // Serialize saves so a delayed response can never overwrite a newer edit.
  function persist(document: Timeline, revision: string | null = null) {
    saved("Saving…");
    unsaved.current = document;
    const n = ++generation.current;
    const p = serial.current.then(() =>
      invoke<void>("timeline_save", { document, revision }),
    );
    serial.current = p.catch(() => {});
    void p
      .then(() => {
        if (n !== generation.current) return;
        unsaved.current = null;
        saved("Autosaved");
        projectList((rows) => [
          [document.id, document.title],
          ...rows.filter(([k]) => k !== document.id),
        ]);
      })
      .catch((e) => {
        if (n === generation.current) {
          saved("Save failed");
          fail(String(e));
        }
      });
    return p;
  }
  function commit(next: Timeline) {
    pause();
    set(next);
    confirm(false);
    fail("");
    say("");
    void persist(next);
  }
  function edit(next: Timeline) {
    back([...past.slice(-49), doc]);
    forward([]);
    commit(next);
  }
  function undo(redo = false) {
    const list = redo ? future : past,
      other = redo ? past : future;
    if (!list.length) return;
    (redo ? back : forward)([...other, doc]);
    (redo ? forward : back)(list.slice(0, -1));
    const next = list.at(-1)!;
    commit(next);
    pick("");
    lane(next.tracks.find((t) => t.id === tr.id)?.id ?? next.tracks[0].id);
  }
  function choose(track: string, key: string) {
    lane(track);
    pick(key);
    inspect(key ? "Clip" : "Track");
  }
  function update(t: Track) {
    edit({
      ...doc,
      tracks: doc.tracks.map((row) => (row.id === t.id ? t : row)),
    });
  }
  function patch(...changes: Clip[]) {
    edit({
      ...doc,
      clips: doc.clips.map(
        (row) => changes.find((change) => change.id === row.id) ?? row,
      ),
    });
  }
  async function open(project?: string, revision?: number) {
    await serial.current;
    if (unsaved.current) await persist(unsaved.current);
    const t = project
      ? await invoke<Timeline>("timeline_open", {
          id: project,
          revision: revision ?? null,
        })
      : timeline();
    const sources: Sources = revision ? new Map(buffers.current) : new Map();
    for (const key of new Set(t.clips.map((o) => o.asset))) {
      if (!sources.has(key))
        sources.set(key, await decode(await media(t.id, key)));
    }
    const versions = await list(t.id);
    buffers.current = sources;
    versionList(versions);
    if (revision) edit(t);
    else {
      set(t);
      back([]);
      forward([]);
      saved(project ? "Autosaved" : "New mix");
    }
    time(0);
    choose(t.tracks[0].id, "");
    subtitle("");
    confirm(false);
    nameVersion("");
  }
  async function put(bytes: Uint8Array) {
    await persist(doc);
    const key = uid();
    await store(doc.id, key, bytes);
    return key;
  }
  function add(item: Clip) {
    edit({ ...doc, clips: [...doc.clips, item] });
    choose(item.track, item.id);
  }
  async function addAudio(bytes: ArrayBuffer, name: string) {
    const buffer = await decode(bytes);
    const len = Math.round(buffer.duration * 1000);
    if (ms + len > maxTime)
      throw Error(
        "Move the playhead earlier. The timeline limit is 5 minutes.",
      );
    const key = await put(new Uint8Array(bytes));
    buffers.current.set(key, buffer);
    add(clip(tr.id, key, name, ms, len));
  }
  async function importFile(f: File, type: string) {
    if (f.size > 160 * 1024 * 1024) throw Error("Choose a file up to 160 MiB.");
    if (type === "subtitles") {
      if (f.size > 1_000_000) throw Error("Use a subtitle file under 1 MB.");
      const rows = captions(await f.text());
      edit({ ...doc, captions: rows });
      subtitle(rows[0].id);
      inspect("Subtitles");
      return;
    }
    if (type === "video") {
      const el = document.createElement("video"),
        src = URL.createObjectURL(f);
      try {
        const duration = await new Promise<number>((resolve, reject) => {
          el.onloadedmetadata = () => resolve(Math.round(el.duration * 1000));
          el.onerror = () =>
            reject(Error("Choose an MP4 or WebM supported by WebView2."));
          el.preload = "metadata";
          el.src = src;
        });
        if (!(duration > 0 && duration <= maxTime))
          throw Error("Choose a reference video up to five minutes.");
        const asset = await put(new Uint8Array(await f.arrayBuffer()));
        edit({
          ...doc,
          video: { asset, duration, type: f.type, name: f.name },
        });
      } finally {
        URL.revokeObjectURL(src);
      }
    } else await addAudio(await f.arrayBuffer(), f.name);
  }
  async function merge() {
    if (!c || !next) return;
    const start = c.start;
    const temp = {
      ...doc,
      tracks: [{ ...track("Merge"), id: c.track }],
      video: null,
      captions: [],
      clips: [c, next].map((o) => ({ ...o, start: o.start - start })),
    };
    const result = await bounce(temp, buffers.current);
    const { bytes, peak } = wav(result);
    if (peak > 1)
      throw Error("Reduce clip gain before merging to avoid clipping.");
    const key = await put(bytes);
    buffers.current.set(key, await decode(bytes.buffer));
    const joined = clip(
      c.track,
      key,
      `${c.name} + ${next.name}`,
      start,
      duration(temp),
    );
    edit({
      ...doc,
      clips: [...doc.clips.filter((o) => o !== c && o !== next), joined],
    });
    pick(joined.id);
  }
  function exportWav(stem: boolean) {
    void task(() =>
      exclusive("Audio mix", async () => {
        say("Rendering stereo WAV…");
        const { bytes, peak } = wav(
          await bounce(doc, buffers.current, stem ? tr.id : undefined),
        );
        const path = await invoke<string | null>("timeline_export", bytes, {
          headers: {
            "x-track": stem ? String(doc.tracks.indexOf(tr) + 1) : "",
          },
        });
        say(
          path
            ? `Saved ${path}${peak > 1 ? ` · attenuated ${(20 * Math.log10(peak)).toFixed(1)} dB to avoid clipping` : ""}`
            : "",
        );
      }),
    );
  }
  const steps = tr[automation],
    base = automation === "levels" ? tr.volume : tr.pan;
  function updateCaption(row: Caption) {
    edit({
      ...doc,
      captions: doc.captions.map((o) => (o.id === row.id ? row : o)),
    });
  }
  function mark() {
    const row = {
      id: uid(),
      at: ms,
      name: marker.trim() || `Marker ${doc.markers.length + 1}`,
    };
    edit({
      ...doc,
      markers: [...doc.markers, row].sort((a, b) => a.at - b.at),
    });
    setMarker("");
    inspect("Markers");
  }
  return (
    <div className="editor">
      <fieldset disabled={disabled}>
        <legend>Session</legend>
        <div className="row">
          <select
            aria-label="Open timeline"
            value={known ? doc.id : ""}
            onChange={(e) => void task(() => open(e.target.value))}
          >
            <option value="" disabled>
              Open timeline
            </option>
            {projects.map(([key, title]) => (
              <option key={key} value={key}>
                {title || "Untitled"}
              </option>
            ))}
          </select>
          <button onClick={() => void task(() => open())}>
            <Plus />
            New timeline
          </button>
          <input
            aria-label="Timeline title"
            className="grow"
            value={doc.title}
            maxLength={100}
            onChange={(e) => edit({ ...doc, title: e.target.value })}
          />
          <span role="status">{busy ? "Working…" : saving}</span>
          <button
            aria-label="Undo"
            title="Undo"
            disabled={!past.length}
            onClick={() => undo()}
          >
            <Undo2 />
          </button>
          <button
            aria-label="Redo"
            title="Redo"
            disabled={!future.length}
            onClick={() => undo(true)}
          >
            <Redo2 />
          </button>
          <button onClick={() => inspect("Snapshots")}>
            <Camera />
            Snapshots
          </button>
          <button
            className="primary"
            disabled={!doc.clips.length}
            onClick={() => exportWav(false)}
          >
            <Download />
            Export mix
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {status && <p role="status">{status}</p>}
        <div className="row ed-import">
          {(
            [
              ["audio", audio, "audio/*,.wav,.flac,.ogg,.mp3,.m4a"],
              ["video", movie, "video/mp4,video/webm"],
              ["subtitles", subs, ".srt,.vtt"],
            ] as const
          ).map(([type, ref, accept]) => (
            <input
              hidden
              type="file"
              key={type}
              ref={ref}
              accept={accept}
              aria-label={`Choose ${type}`}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void task(() => importFile(f, type));
              }}
            />
          ))}
          <button
            className={!doc.clips.length ? "primary" : undefined}
            onClick={() => audio.current?.click()}
          >
            <Plus />
            Import audio
          </button>
          <select
            aria-label="Insert library take"
            value=""
            onChange={(e) => {
              const key = e.target.value,
                [kind, n] = key.split(":");
              void task(async () =>
                addAudio(
                  kind === "speech"
                    ? await speechPreview(+n)
                    : await preview(+n, {
                        fade_in: 0,
                        fade_out: 0,
                        crossfade: 0,
                      }),
                  assets.find(([k]) => k === key)![1],
                ),
              );
            }}
          >
            <option disabled value="">
              Library take…
            </option>
            {assets.map(([k, n]) => (
              <option value={k} key={k}>
                {n}
              </option>
            ))}
          </select>
          <button onClick={() => movie.current?.click()}>
            <Film />
            Reference
          </button>
          <button onClick={() => subs.current?.click()}>SRT / VTT</button>
          <button
            disabled={doc.tracks.length >= 16}
            onClick={() => {
              const t = track(`Track ${doc.tracks.length + 1}`);
              edit({ ...doc, tracks: [...doc.tracks, t] });
              choose(t.id, "");
            }}
          >
            + Track
          </button>
          <span>Insert at playhead → {tr.name}</span>
        </div>
        {(doc.video || doc.captions.length > 0) && (
          <div className="ed-monitor">
            {doc.video && (
              <>
                <video
                  muted
                  playsInline
                  ref={video}
                  src={url || undefined}
                  onLoadedMetadata={(e) =>
                    (e.currentTarget.currentTime = ms / 1000)
                  }
                />
                <button onClick={() => edit({ ...doc, video: null })}>
                  Remove reference
                </button>
              </>
            )}
            <div dir="auto">{currentText || " "}</div>
          </div>
        )}
        <div className="row ed-transport">
          <button aria-label="Go to start" onClick={() => seek(0)}>
            <SkipBack />
          </button>
          <button
            className="primary"
            aria-label={running ? "Pause timeline" : "Play timeline"}
            disabled={!length}
            onClick={play}
          >
            {running ? <Pause /> : <Play />}
          </button>
          <output>
            {clock(ms)} / {clock(length)}
          </output>
          <input
            className="grow"
            aria-label="Seek timeline"
            type="range"
            min="0"
            max={Math.max(10000, length, ms)}
            value={ms}
            onChange={(e) => seek(+e.target.value)}
          />
          <button title="Add marker" aria-label="Add marker" onClick={mark}>
            <Flag />
          </button>
          <button
            title="Snap to 100 ms grid, markers and edges"
            aria-pressed={magnet}
            onClick={() => snapping(!magnet)}
          >
            <Magnet />
            Snap
          </button>
          <label>
            Zoom
            <input
              type="range"
              min="5"
              max="200"
              value={zoom}
              onChange={(e) => scale(+e.target.value)}
            />
          </label>
        </div>
        <TimelineBoard
          doc={doc}
          buffers={buffers.current}
          ms={ms}
          zoom={zoom}
          magnet={magnet}
          playing={running}
          selected={id}
          track={tr.id}
          seek={seek}
          choose={choose}
          edit={edit}
          changeTrack={update}
          caption={(s) => {
            subtitle(s);
            inspect("Subtitles");
          }}
          pause={pause}
        />
        <div className="row ed-tabs">
          {[
            "Clip",
            "Track",
            "Automation",
            "Markers",
            "Subtitles",
            "Snapshots",
          ].map((n) => (
            <button key={n} aria-pressed={tab === n} onClick={() => inspect(n)}>
              {n}
            </button>
          ))}
          {doc.clips.length > 0 && (
            <select
              aria-label="Select clip"
              value={c?.id ?? ""}
              onChange={(e) => {
                const o = doc.clips.find((item) => item.id === e.target.value)!;
                choose(o.track, o.id);
                seek(o.start);
              }}
            >
              <option value="" disabled>
                Select clip…
              </option>
              {doc.tracks.flatMap((t) =>
                doc.clips
                  .filter((o) => o.track === t.id)
                  .sort((a, b) => a.start - b.start)
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {t.name} · {clock(o.start)} · {o.name}
                    </option>
                  )),
              )}
            </select>
          )}
        </div>
        <section className="ed-inspector">
          {tab === "Clip" &&
            (!c ? (
              <p>
                Select a lane and insert audio, then drag a clip to move it.
                Drag its edges to trim or the top handles to fade. Alt-drag
                empty space to pan.
              </p>
            ) : (
              <>
                <div className="row">
                  <strong className="grow">{c.name}</strong>
                  <button
                    disabled={ms <= c.start || ms >= end(c)}
                    onClick={() => {
                      const [a, b] = split(c, ms);
                      edit({
                        ...doc,
                        clips: doc.clips.flatMap((o) =>
                          o === c ? [a, b] : [o],
                        ),
                      });
                      pick(b.id);
                    }}
                  >
                    <Scissors />
                    Split
                  </button>
                  <button
                    disabled={end(c) + c.length > maxTime}
                    onClick={() => add({ ...c, id: uid(), start: end(c) })}
                  >
                    <Copy />
                    Duplicate
                  </button>
                  <button disabled={!next} onClick={() => void task(merge)}>
                    Merge next
                  </button>
                  <button
                    aria-label="Remove clip"
                    onClick={() => {
                      edit({ ...doc, clips: doc.clips.filter((o) => o !== c) });
                      pick("");
                    }}
                  >
                    <Trash2 />
                  </button>
                </div>
                <div className="row" key={c.id}>
                  <NumberField
                    title="Start ms"
                    min={0}
                    max={maxTime - c.length}
                    value={c.start}
                    set={(start) => patch({ ...c, start })}
                  />
                  <NumberField
                    title="Source in ms"
                    min={0}
                    max={c.offset + c.length - 1}
                    value={c.offset}
                    set={(v) =>
                      patch(
                        trim(c, c.start + v - c.offset, end(c), sourceLength),
                      )
                    }
                  />
                  <NumberField
                    title="Length ms"
                    min={1}
                    max={Math.min(sourceLength - c.offset, maxTime - c.start)}
                    value={c.length}
                    set={(v) =>
                      patch(trim(c, c.start, c.start + v, sourceLength))
                    }
                  />
                  <NumberField
                    title="Gain %"
                    min={0}
                    max={200}
                    value={c.gain}
                    set={(gain) => patch({ ...c, gain })}
                  />
                  <NumberField
                    title="Fade in ms"
                    min={0}
                    max={c.length - fo}
                    value={fi}
                    set={(v) => patch(fade(c, v, fo))}
                  />
                  <NumberField
                    title="Fade out ms"
                    min={0}
                    max={c.length - fi}
                    value={fo}
                    set={(v) => patch(fade(c, fi, v))}
                  />
                  <NumberField
                    title="Overlap ms"
                    min={1}
                    max={30000}
                    value={overlap}
                    set={setOverlap}
                  />
                  <button
                    disabled={!next}
                    onClick={() => {
                      try {
                        if (next) patch(...crossfade(c, next, overlap));
                      } catch (e) {
                        fail(String(e));
                      }
                    }}
                  >
                    Crossfade next
                  </button>
                </div>
              </>
            ))}
          {tab === "Track" && (
            <div className="row">
              <label>
                Track name
                <input
                  maxLength={60}
                  value={tr.name}
                  onChange={(e) => update({ ...tr, name: e.target.value })}
                />
              </label>
              <NumberField
                title="Volume %"
                value={tr.volume}
                min={0}
                max={200}
                set={(volume) => update({ ...tr, volume })}
              />
              <NumberField
                title="Pan ±100"
                value={tr.pan}
                min={-100}
                max={100}
                set={(pan) => update({ ...tr, pan })}
              />
              <button
                disabled={!doc.clips.some((o) => o.track === tr.id)}
                onClick={() => exportWav(true)}
              >
                <Download />
                Export stem
              </button>
              <button
                disabled={
                  doc.tracks.length === 1 ||
                  doc.clips.some((o) => o.track === tr.id)
                }
                onClick={() => {
                  const tracks = doc.tracks.filter((t) => t !== tr);
                  edit({ ...doc, tracks });
                  choose(tracks[0].id, "");
                }}
              >
                Remove empty track
              </button>
            </div>
          )}
          {tab === "Automation" && (
            <>
              <div className="row">
                <strong>{tr.name}</strong>
                <select
                  aria-label="Automation type"
                  value={automation}
                  onChange={(e) => mode(e.target.value as typeof automation)}
                >
                  <option value="levels">Volume %</option>
                  <option value="pans">Pan ±100</option>
                </select>
                <button
                  onClick={() =>
                    update({
                      ...tr,
                      [automation]: point(
                        steps,
                        ms,
                        Math.round(valueAt(steps, ms, base)),
                      ),
                    })
                  }
                >
                  Add point at {clock(ms)}
                </button>
                <span>
                  Linear ramps from track settings · teal volume / amber pan
                </span>
              </div>
              {steps.map((p) => (
                <div key={p.at} className="row">
                  <button onClick={() => seek(p.at)}>{clock(p.at)}</button>
                  <NumberField
                    title={automation === "levels" ? "Volume %" : "Pan"}
                    value={p.value}
                    min={automation === "levels" ? 0 : -100}
                    max={automation === "levels" ? 200 : 100}
                    set={(value) =>
                      update({ ...tr, [automation]: point(steps, p.at, value) })
                    }
                  />
                  <button
                    onClick={() =>
                      update({
                        ...tr,
                        [automation]: steps.filter((o) => o !== p),
                      })
                    }
                  >
                    Remove
                  </button>
                </div>
              ))}
            </>
          )}
          {tab === "Markers" && (
            <>
              <div className="row">
                <input
                  aria-label="Marker name"
                  placeholder="Marker name"
                  maxLength={80}
                  value={marker}
                  onChange={(e) => setMarker(e.target.value)}
                />
                <button onClick={mark}>Mark {clock(ms)}</button>
              </div>
              {doc.markers.map((m) => (
                <div className="row" key={m.id}>
                  <button onClick={() => seek(m.at)}>
                    {clock(m.at)} · {m.name}
                  </button>
                  <button
                    onClick={() =>
                      edit({
                        ...doc,
                        markers: doc.markers.filter((o) => o !== m),
                      })
                    }
                  >
                    Remove
                  </button>
                </div>
              ))}
            </>
          )}
          {tab === "Subtitles" && (
            <>
              <div className="row">
                <select
                  aria-label="Select subtitle"
                  value={cap?.id || ""}
                  onChange={(e) => {
                    subtitle(e.target.value);
                    seek(
                      doc.captions.find((o) => o.id === e.target.value)!.start,
                    );
                  }}
                >
                  <option disabled value="">
                    Select subtitle
                  </option>
                  {doc.captions.map((s) => (
                    <option value={s.id} key={s.id}>
                      {clock(s.start)} · {s.text.slice(0, 40)}
                    </option>
                  ))}
                </select>
                <button
                  disabled={ms >= maxTime}
                  onClick={() => {
                    const s = {
                      id: uid(),
                      start: ms,
                      end: Math.min(maxTime, ms + 2000),
                      text: "New subtitle",
                    };
                    edit({ ...doc, captions: [...doc.captions, s] });
                    subtitle(s.id);
                  }}
                >
                  Add subtitle
                </button>
                {cap && (
                  <>
                    <NumberField
                      title="Start ms"
                      value={cap.start}
                      min={0}
                      max={cap.end - 1}
                      set={(start) => updateCaption({ ...cap, start })}
                    />
                    <NumberField
                      title="End ms"
                      value={cap.end}
                      min={cap.start + 1}
                      max={maxTime}
                      set={(end) => updateCaption({ ...cap, end })}
                    />
                    <button
                      onClick={() =>
                        edit({
                          ...doc,
                          captions: doc.captions.filter((o) => o !== cap),
                        })
                      }
                    >
                      Remove
                    </button>
                  </>
                )}
              </div>
              {cap && (
                <textarea
                  aria-label="Subtitle text"
                  dir="auto"
                  value={cap.text}
                  onChange={(e) =>
                    updateCaption({ ...cap, text: e.target.value })
                  }
                />
              )}
            </>
          )}
          {tab === "Snapshots" && (
            <>
              <div className="row">
                <input
                  aria-label="Snapshot name"
                  maxLength={90}
                  value={snapshot}
                  onChange={(e) => nameVersion(e.target.value)}
                  placeholder="Snapshot name"
                />
                <button
                  onClick={() =>
                    void task(async () => {
                      await persist(
                        doc,
                        snapshot.trim() || new Date().toLocaleString(),
                      );
                      versionList(await list(doc.id));
                      nameVersion("");
                    })
                  }
                >
                  Save snapshot
                </button>
                <button disabled={!known} onClick={() => confirm(!remove)}>
                  {remove ? "Keep project" : "Delete project"}
                </button>
                {remove && (
                  <button
                    onClick={() =>
                      void task(async () => {
                        await serial.current;
                        await invoke("timeline_delete", { id: doc.id });
                        unsaved.current = null;
                        projectList(await list());
                        await open();
                      })
                    }
                  >
                    Delete timeline, media & snapshots
                  </button>
                )}
              </div>
              {versions.map(([key, title]) => (
                <div key={key} className="row">
                  <span>{title}</span>
                  <button onClick={() => void task(() => open(doc.id, +key))}>
                    Restore
                  </button>
                </div>
              ))}
            </>
          )}
        </section>
      </fieldset>
    </div>
  );
}
