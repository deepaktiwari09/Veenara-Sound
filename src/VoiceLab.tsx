import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Mic, Plus, Upload, Users } from "lucide-react";
import { useStudio } from "./native";
import { useQueue } from "./queue";
import { draft, narrate, segments, speechPreview } from "./narration";
import {
  aliasVoice,
  analyze,
  blank,
  decode,
  delivery,
  encode,
  exportVoice,
  label,
  reference,
  removeVoice,
  saveVoice,
  settings,
  useVoices,
  wav,
  type Voice,
  type Profile,
} from "./voices";
import "./voices.css";

function Audio({ blob, name }: { blob: Blob; name: string }) {
  const [src, set] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return (
    <audio
      controls
      src={src || undefined}
      aria-label={name}
      onPlay={(e) =>
        document.querySelectorAll("audio").forEach((a) => {
          if (a !== e.currentTarget) a.pause();
        })
      }
    />
  );
}

export const micKey = "voiceLab.recordingDevice";
export function rememberDevice(value: string) {
  localStorage.setItem(micKey, value);
  window.dispatchEvent(new Event("studio-device"));
}

function useRecordingDevice() {
  const [id, choose] = useState(() => localStorage.getItem(micKey) ?? "");
  const [inputs, list] = useState<MediaDeviceInfo[]>([]);
  const [message, notify] = useState("");
  const revision = useRef(0);
  const scan = useCallback(async () => {
    const request = ++revision.current;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (request !== revision.current) return;
      const audio = devices.filter((d) => d.kind === "audioinput");
      list(audio.filter((d) => d.deviceId && d.deviceId !== "default"));
      notify(
        audio.some((d) => d.label)
          ? ""
          : "Allow microphone access to list named devices.",
      );
    } catch {
      if (request === revision.current)
        notify(
          "Could not list microphones. Check Windows microphone permissions.",
        );
    }
  }, []);
  useEffect(() => {
    void scan();
    const sync = () => choose(localStorage.getItem(micKey) ?? "");
    window.addEventListener("studio-device", sync);
    navigator.mediaDevices?.addEventListener("devicechange", scan);
    return () => {
      revision.current++;
      window.removeEventListener("studio-device", sync);
      navigator.mediaDevices?.removeEventListener("devicechange", scan);
    };
  }, [scan]);
  const missing = !!id && !inputs.some((d) => d.deviceId === id);
  function select(value: string) {
    choose(value);
    rememberDevice(value);
  }
  async function open(discover = false) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: !discover && id ? { deviceId: { exact: id } } : true,
      });
    } catch (e) {
      void scan();
      if (e instanceof DOMException && e.name === "NotAllowedError")
        throw Error(
          "Microphone access denied. Allow access in Windows and the app, then retry.",
        );
      throw Error(
        "Could not open the microphone. Check its connection or choose another recording device.",
      );
    }
  }
  async function refresh() {
    if (!inputs.some((d) => d.label)) {
      const stream = await open(true);
      try {
        await scan();
      } finally {
        stream.getTracks().forEach((t) => t.stop());
      }
    } else await scan();
  }
  return { id, inputs, select, missing, message, open, scan, refresh };
}

export function Recorder({
  disabled,
  recording,
  record,
  accept,
  fail,
  action,
}: {
  disabled: boolean;
  recording: boolean;
  record: (v: boolean) => void;
  accept: (pcm: Int16Array) => Promise<void>;
  fail: (v: string) => void;
  action: (job: () => Promise<void>) => Promise<void>;
}) {
  const device = useRecordingDevice();
  const recorder = useRef<MediaRecorder | null>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      recorder.current?.stream.getTracks().forEach((t) => t.stop());
    };
  }, []);
  async function mic() {
    const stream = await device.open();
    if (!alive.current) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    try {
      void device.scan();
      const r = new MediaRecorder(stream);
      recorder.current = r;
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => chunks.push(e.data);
      const timer = setTimeout(() => {
        if (r.state === "recording") r.stop();
      }, 30000);
      r.onstop = () => {
        clearTimeout(timer);
        stream.getTracks().forEach((t) => t.stop());
        if (!alive.current) return;
        record(false);
        void action(async () => {
          await accept(await decode(new Blob(chunks, { type: r.mimeType })));
        });
      };
      r.start();
      record(true);
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      throw e;
    }
  }
  return (
    <>
      <fieldset disabled={disabled || recording}>
        <legend>Record a performance</legend>
        <div className="row mic-row">
          <label htmlFor="voice-mic">
            Recording device
            <select
              id="voice-mic"
              name="microphone"
              value={device.id}
              aria-describedby="mic-status"
              onChange={(e) => {
                fail("");
                device.select(e.target.value);
              }}
            >
              <option value="">Windows default</option>
              {device.missing && (
                <option value={device.id}>Saved input unavailable</option>
              )}
              {device.inputs.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || `Microphone ${i + 1}`}
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => void action(device.refresh)}>
            {device.inputs.some((d) => d.label)
              ? "Refresh"
              : "Allow microphone access"}
          </button>
          <button
            type="button"
            disabled={device.missing}
            onClick={() => void action(mic)}
          >
            <Mic />
            Record · 30 s max
          </button>
        </div>
        <p role="status" id="mic-status">
          {recording
            ? `Recording · ${recorder.current?.stream.getAudioTracks()[0]?.label || "Microphone"}`
            : device.message ||
              (device.missing
                ? "Reconnect your saved microphone or select another input."
                : "")}
        </p>
      </fieldset>
      {recording && (
        <button type="button" onClick={() => recorder.current?.stop()}>
          Stop recording
        </button>
      )}
    </>
  );
}
function Editor({ done, copy }: { done: () => void; copy?: Voice }) {
  const [p, set] = useState(copy?.profile ?? blank);
  const [pcm, load] = useState<Int16Array>();
  const [start, from] = useState(0),
    [end, to] = useState(0);
  const [error, fail] = useState("");
  const [busy, lock] = useState(!!copy?.seconds);
  const [recording, record] = useState(false);
  const { refresh } = useVoices();
  function assign(samples: Int16Array) {
    load(samples);
    from(0);
    to(Math.min(20, samples.length / 44100));
  }
  useEffect(() => {
    if (copy?.seconds)
      void reference(copy.id)
        .then((b) => assign(new Int16Array(b, 44)))
        .catch((e) => fail(String(e)))
        .finally(() => lock(false));
  }, [copy]);
  const cut = useMemo(
    () => pcm?.slice(Math.round(start * 44100), Math.round(end * 44100)),
    [pcm, start, end],
  );
  const clip = useMemo(() => cut && wav(cut), [cut]);
  async function action(job: () => Promise<void>) {
    lock(true);
    fail("");
    try {
      await job();
    } catch (e) {
      fail(String(e));
    } finally {
      lock(false);
    }
  }
  async function upload(file: File) {
    if (file.name.toLowerCase().endsWith(".json")) {
      if (file.size > 2500000) throw Error("Voice package too large.");
      const pkg = JSON.parse(await file.text());
      if (
        pkg?.format !== "aas-voice-1" ||
        typeof pkg.audio !== "string" ||
        Object.entries(blank).some(
          ([k, v]) => typeof pkg.profile?.[k] !== typeof v,
        )
      )
        throw Error("Invalid Voice Lab package.");
      const raw = Uint8Array.from(atob(pkg.audio), (c) => c.charCodeAt(0));
      if (
        raw.length % 2 ||
        raw.length > 1764000 ||
        (raw.length && raw.length < 264600)
      )
        throw Error("Invalid reference length.");
      if (raw.length) assign(new Int16Array(raw.buffer));
      else load(undefined);
      set({ ...pkg.profile, authorization: "" });
    } else {
      assign(await decode(file));
      set({ ...p, authorization: "", transcript: "" });
    }
  }
  const text = (key: keyof Profile, name: string, max: number) => (
    <label>
      {name}
      <input
        value={p[key]}
        required={key === "name" || key === "authorization"}
        maxLength={max}
        onChange={(e) => set({ ...p, [key]: e.target.value })}
      />
    </label>
  );
  const select = (
    key: "language" | "style",
    name: string,
    options: string[],
  ) => (
    <label>
      {name}
      <select
        value={p[key]}
        onChange={(e) => set({ ...p, [key]: e.target.value })}
      >
        {options.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </select>
    </label>
  );
  return (
    <form
      className="audition"
      onSubmit={(e) => {
        e.preventDefault();
        void action(async () => {
          if (
            cut &&
            (!cut.length || cut.length < 132300 || cut.length > 882000)
          )
            throw Error("Select 3–20 seconds.");
          await saveVoice(p, cut ? encode(cut) : "");
          await refresh();
          done();
        });
      }}
    >
      <div className="row">
        <h2>{copy ? "Create a variation" : "New voice"}</h2>
        <button type="button" onClick={done}>
          Cancel
        </button>
      </div>
      <fieldset disabled={busy || recording}>
        <legend>Reference audio</legend>
        <div className="row">
          <label className="file">
            <Upload />
            Audio or voice package
            <input
              type="file"
              accept="audio/*,.json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void action(() => upload(f));
              }}
            />
          </label>
        </div>
      </fieldset>
      <Recorder
        disabled={busy}
        recording={recording}
        record={record}
        fail={fail}
        action={action}
        accept={async (samples) => {
          assign(samples);
          set((old) => ({ ...old, transcript: "", authorization: "" }));
        }}
      />
      <fieldset disabled={busy || recording}>
        {pcm && cut && clip && (
          <div className="sample">
            <div className="row">
              <strong>Clone reference · 3–20 s</strong>
              <button
                type="button"
                onClick={() => {
                  load(undefined);
                  set({ ...p, authorization: "", transcript: "" });
                }}
              >
                Remove audio
              </button>
            </div>
            <Audio blob={clip} name="Trimmed reference" />
            <div className="fx-pair">
              {[start, end].map((n, i) => (
                <label key={i}>
                  {i ? "End" : "Start"} (seconds)
                  <input
                    required
                    type="number"
                    min={0}
                    max={pcm.length / 44100}
                    step="any"
                    value={n}
                    onChange={(e) => (i ? to : from)(+e.target.value)}
                  />
                </label>
              ))}
            </div>
            <p>{cut.length ? analyze(cut) : "End must follow start."}</p>
            <label>
              Exact transcript of the selection
              <textarea
                required
                maxLength={600}
                value={p.transcript}
                onChange={(e) => set({ ...p, transcript: e.target.value })}
              />
            </label>
            {text(
              "authorization",
              "Authorization record · who granted permission and for what use?",
              300,
            )}
          </div>
        )}
        <div className="fx-pair">
          {text("name", "Character name", 80)}
          {text("folder", "Folder", 80)}
        </div>
        {text("tags", "Tags", 200)}
        {text("description", "Personality and delivery", 800)}
        <div className="row">
          <button
            type="button"
            disabled={!p.description.trim()}
            onClick={() => set({ ...p, ...delivery(p.description) })}
          >
            Apply description
          </button>
          <p>
            English cues like “calm, soft” or “fast, excited” adjust delivery
            only.
          </p>
        </div>
        <div className="fx-pair">
          {select("language", "Language", [
            "Auto",
            "English",
            "Hindi",
            "Hinglish",
          ])}
          {select("style", "Expression", [
            "neutral",
            "happy",
            "excited",
            "sad",
            "whispering",
          ])}
          {(["speed", "volume", "seed"] as const).map((k, i) => (
            <label key={k}>
              {["Speed ×", "Volume dB", "Seed"][i]}
              <input
                required
                type="number"
                min={[0.75, -18, 0][i]}
                max={[1.5, 6, 2147483646][i]}
                step={i ? 1 : 0.05}
                value={p[k]}
                onChange={(e) => set({ ...p, [k]: +e.target.value })}
              />
            </label>
          ))}
        </div>
        <button className="primary">
          {pcm ? "Save clone profile" : "Save delivery preset"}
        </button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

export function VoiceLab() {
  const { items, project, refresh } = useVoices();
  const { data, run, busy } = useStudio();
  const queued = useQueue((s) => s.jobs.length);
  const [editing, edit] = useState<Voice | null | undefined>();
  const [query, search] = useState(""),
    [folder, filter] = useState("");
  const [notice, say] = useState("");
  const [sample, write] = useState("The lights came on just before sunset.");
  const [clips, store] = useState<Record<number, Blob>>({});
  const [slots, assign] = useState<(number | null)[]>([null, null]);
  const [confirm, ask] = useState<number>();
  const [selected, select] = useState<number>();
  const [original, show] = useState<Blob>();
  const current = items.find((v) => v.id === selected) ?? items[0];
  useEffect(() => {
    void refresh(
      data?.projects.some((p) => p.name === project) ? project : "",
    ).catch((e) => say(String(e)));
  }, [data?.workspace]);
  useEffect(() => {
    let stale = false;
    show(undefined);
    ask(undefined);
    if (current?.seconds)
      void reference(current.id)
        .then((b) => {
          if (!stale) show(new Blob([b], { type: "audio/wav" }));
        })
        .catch((e) => say(String(e)));
    return () => {
      stale = true;
    };
  }, [current?.id]);
  async function preview(v: Voice) {
    await run(async () => {
      const input = { ...draft, ...settings(v), source: sample };
      const id = await narrate({
        ...input,
        lines: segments(input, v.profile.seed),
      });
      const blob = new Blob([await speechPreview(id)], { type: "audio/wav" });
      store((s) => ({ ...s, [v.id]: blob }));
      say(`Preview saved as Speech Studio take ${id}.`);
    }, "Narrating preview");
  }
  const visible = items.filter(
    (v) =>
      (!folder || v.profile.folder === folder) &&
      `${label(v)} ${v.profile.tags} ${v.profile.description}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  return (
    <div className="lab effects">
      <div className="row fx-sub">
        <span>Drama-3 · Local profiles</span>
        <a href="#Speech Studio">Speech Studio →</a>
      </div>
      {editing !== undefined ? (
        <Editor
          copy={editing ?? undefined}
          done={() => {
            edit(undefined);
            select(undefined);
            search("");
            filter("");
          }}
        />
      ) : (
        <>
          <div className="row">
            <h2>My Voices · {items.length}</h2>
            <button className="primary" onClick={() => edit(null)}>
              <Plus />
              Create or import voice
            </button>
          </div>
          <div className="fx-pair">
            <label>
              Find a voice
              <input
                type="search"
                value={query}
                placeholder="Character, tag or alias"
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <label>
              Folder
              <select value={folder} onChange={(e) => filter(e.target.value)}>
                <option value="">All folders</option>
                {[
                  ...new Set(
                    items.map((v) => v.profile.folder).filter(Boolean),
                  ),
                ].map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </label>
          </div>
          {items.length > 0 && !visible.length && (
            <div className="empty">
              <p>No matching voices.</p>
              <button
                onClick={() => {
                  search("");
                  filter("");
                }}
              >
                Clear search and folder
              </button>
            </div>
          )}
          {!items.length ? (
            <div className="empty">
              <Users /> Create a character with a delivery preset, or add a
              recording and transcript to clone a voice.
            </div>
          ) : (
            <>
              <div className="voiceGrid">
                <div className="voiceList">
                  {visible.map((v) => (
                    <button
                      key={v.id}
                      aria-pressed={current?.id === v.id}
                      onClick={() => select(v.id)}
                    >
                      <strong>{label(v)}</strong>
                      <small>
                        {v.seconds ? "Clone" : "Preset"} · {v.profile.language}{" "}
                        · {v.profile.style}
                      </small>
                    </button>
                  ))}
                  {!visible.length && <p>No matches.</p>}
                </div>
                {current && (
                  <section className="audition" key={current.id}>
                    <h2>{label(current)}</h2>
                    <p>{current.profile.description}</p>
                    <p>
                      {current.profile.folder && `${current.profile.folder} · `}
                      {current.profile.tags && `${current.profile.tags} · `}
                      {current.profile.speed}× · {current.profile.volume} dB ·
                      Seed {current.profile.seed}
                    </p>
                    {original && (
                      <>
                        <Audio blob={original} name="Reference" />
                        <details>
                          <summary>Transcript and authorization</summary>
                          <p>{current.profile.transcript}</p>
                          <p>
                            {current.profile.authorization} ·{" "}
                            {new Date(current.created * 1000).toLocaleString()}
                          </p>
                        </details>
                      </>
                    )}
                    <div className="row">
                      <button
                        className="primary"
                        onClick={() => {
                          useVoices.setState({ next: current.id });
                          location.hash = "Speech Studio";
                        }}
                      >
                        Use in speech
                      </button>
                      <button onClick={() => edit(current)}>
                        Duplicate & edit
                      </button>
                      <button
                        title="Includes reference, transcript and authorization"
                        onClick={() =>
                          void exportVoice(current.id)
                            .then((ok) =>
                              say(ok ? "Voice package exported." : ""),
                            )
                            .catch((e) => say(String(e)))
                        }
                      >
                        Export JSON
                      </button>
                      <button
                        disabled={!!busy}
                        onClick={() => {
                          if (confirm !== current.id) return ask(current.id);
                          void removeVoice(current.id)
                            .then(async () => {
                              await refresh();
                              assign(
                                slots.map((id) =>
                                  id === current.id ? null : id,
                                ),
                              );
                              store((s) => {
                                const next = { ...s };
                                delete next[current.id];
                                return next;
                              });
                            })
                            .catch((e) => say(String(e)));
                        }}
                      >
                        {confirm === current.id ? "Confirm deletion" : "Delete"}
                      </button>
                    </div>
                    <label>
                      Project aliases
                      <select
                        value={project}
                        onChange={(e) =>
                          void refresh(e.target.value).catch((err) =>
                            say(String(err)),
                          )
                        }
                      >
                        <option value="">Global names</option>
                        {data?.projects.map((p) => (
                          <option key={p.name}>{p.name}</option>
                        ))}
                      </select>
                    </label>
                    {project && (
                      <form
                        key={project}
                        className="row"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const alias = String(
                            new FormData(e.currentTarget).get("alias"),
                          );
                          void aliasVoice(current.id, project, alias)
                            .then(() => refresh())
                            .catch((err) => say(String(err)));
                        }}
                      >
                        <input
                          aria-label="Project alias"
                          placeholder="Alias (blank to clear)"
                          name="alias"
                          maxLength={80}
                          defaultValue={current.alias ?? ""}
                        />
                        <button>Save alias</button>
                      </form>
                    )}
                  </section>
                )}
              </div>
              <section className="audition">
                <h2>Compare voices</h2>
                <label>
                  Preview script
                  <input
                    maxLength={180}
                    value={sample}
                    onChange={(e) => {
                      write(e.target.value);
                      store({});
                    }}
                    disabled={!!busy}
                  />
                </label>
                <div className="fx-pair">
                  {slots.map((id, i) => {
                    const v = items.find((t) => t.id === id);
                    return (
                      <div key={i}>
                        <label>
                          Voice {i ? "B" : "A"}
                          <select
                            value={id ?? ""}
                            onChange={(e) =>
                              assign(
                                slots.map((n, j) =>
                                  i === j ? +e.target.value || null : n,
                                ),
                              )
                            }
                          >
                            <option value="">Choose profile</option>
                            {items.map((t) => (
                              <option value={t.id} key={t.id}>
                                {label(t)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          disabled={
                            !v ||
                            !!queued ||
                            !!busy ||
                            !sample.trim() ||
                            !data?.drama_runtime
                          }
                          onClick={() => v && void preview(v)}
                        >
                          Generate preview
                        </button>
                        {v && clips[v.id] && (
                          <Audio blob={clips[v.id]} name={label(v)} />
                        )}
                      </div>
                    );
                  })}
                </div>
                <p>
                  {data?.drama_runtime
                    ? "Previews are saved in Speech Studio."
                    : "Connect Drama-3 in Models to generate previews."}
                </p>
              </section>
            </>
          )}
          <p role="status">{notice}</p>
        </>
      )}
    </div>
  );
}
