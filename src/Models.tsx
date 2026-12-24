import { useEffect, useState, useRef } from "react";
import { Boxes, Download, FolderOpen, Mic, AudioLines } from "lucide-react";
import {
  useStudio,
  setupMoss,
  connectDrama,
  pause,
  pickFolder,
  pickModel,
  disconnect,
  discover,
  manage,
  setStorage,
  type Candidate,
} from "./native";

const roadmap = [
  ["Voice design", "Voice creation", "0.5"],
  ["Local LLM", "Agent workflows", "0.12"],
];
const size = (n: number) => `${(n / 1e9).toFixed(2)} GB`;

export function Models() {
  const { data, busy, progress, run } = useStudio();
  const [query, setQuery] = useState("");
  const [installed, setInstalled] = useState(false);
  const [editing, edit] = useState<"moss" | "drama" | null>(null);
  const [path, setPath] = useState("");
  const [runtime, setRuntime] = useState(data?.drama_runtime || "");
  const [found, setFound] = useState<Candidate[]>([]);
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<"test" | "remove">("test");
  const prompt = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (busy) setNotice("");
  }, [busy]);
  if (!data) return null;
  const { storage } = data;
  const showTranslation =
    (!installed || !!data.translation_root) &&
    "hy-mt1.5 translation dubbing llama.cpp".includes(
      query.trim().toLowerCase(),
    );
  const showAsr =
    (!installed || !!data.asr_root) &&
    "whisper.cpp transcription nemotron speaker diarization detection qwen3 forced alignment".includes(
      query.trim().toLowerCase(),
    );
  const showTools =
    (!installed || !!data.tools_runtime) &&
    "deepfilternet2 htdemucs noise removal source separation audio tools".includes(
      query.trim().toLowerCase(),
    );
  const showSeed =
    (!installed || !!data.seed_model) &&
    "seed-vc voice conversion q8_0".includes(query.trim().toLowerCase());
  const planned = installed
    ? []
    : roadmap.filter((row) =>
        row.join(" ").toLowerCase().includes(query.trim().toLowerCase()),
      );
  async function action(kind: Parameters<typeof manage>[0]) {
    let message = "";
    const ok = await run(async () => {
      message = await manage(kind);
    }, { test: "Testing MOSS on this PC", verify: "Verifying files and runtime", remove: "Removing managed files", updates: "Checking Hugging Face and GitHub" }[kind]);
    if (ok) setNotice(message);
  }
  const ask = (kind: "test" | "remove") => {
    setConfirm(kind);
    prompt.current?.showModal();
  };
  const setup = async () => {
    if (await run(() => setupMoss(null), "Downloading MOSS"))
      setNotice("MOSS installed and connected. Runtime startup check passed.");
  };
  const catalog = [
    {
      id: "moss",
      name: "MOSS-SoundEffect v2",
      Icon: AudioLines,
      info: "Sound effects · 7.05 GB weights · Vulkan · Apache 2.0",
    },
    {
      id: "drama",
      name: "Drama-3",
      Icon: Mic,
      info: "Speech · V2 Q2_K experts / Q8 backbone · 17.05 GB · audio.cpp 0.9.4 Vulkan",
    },
  ] as const;
  const results = catalog.filter(
    (m) =>
      (!installed || data[m.id]) &&
      `${m.name} ${m.info}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <p>
        <a href="#Hardware">Check hardware →</a>
      </p>
      <div className="views" role="group" aria-label="Choose a task">
        {Object.entries({
          "All models": "",
          Speech: "drama",
          "Sound effects": "moss",
          "Voice conversion": "seed-vc",
          Cleanup: "deepfilter",
          Transcription: "whisper",
          Dubbing: "hy-mt",
        }).map(([label, value]) => (
          <button
            key={label}
            aria-pressed={query === value}
            onClick={() => {
              setQuery(value);
              setInstalled(false);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="row filters">
        <input
          type="search"
          aria-label="Search models"
          placeholder="Search models"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label>
          <input
            type="checkbox"
            checked={installed}
            onChange={(e) => setInstalled(e.target.checked)}
          />{" "}
          Connected only
        </label>
        <button
          disabled={!!busy}
          onClick={async () => {
            const folder = await pickFolder().catch((e) => {
              useStudio.setState({ error: String(e) });
              return null;
            });
            if (!folder) return;
            setFound([]);
            let items: Candidate[] = [];
            if (
              await run(async () => {
                items = await discover(folder);
              }, "Scanning three folder levels")
            ) {
              setFound(items);
              setNotice(
                items.length
                  ? `Found ${items.length} possible installation(s). Review a path before connecting.`
                  : "No matching models within three folder levels.",
              );
            }
          }}
        >
          <FolderOpen />
          Scan folder
        </button>
      </div>
      <p role="status">{notice}</p>
      {found.map((item) => (
        <button
          className="candidate"
          key={item.path}
          onClick={() => {
            edit(item.model);
            setPath(item.path);
            setQuery("");
            setInstalled(false);
            setFound([]);
          }}
        >
          {item.model === "moss" ? "MOSS" : "Drama-3"} · {item.path}
        </button>
      ))}
      {busy && (
        <section className="box">
          <div className="row">
            {busy} {progress > 0 && `${(progress * 100).toFixed(1)}%`}
            {busy === "Downloading MOSS" && progress < 1 && (
              <button onClick={() => void run(pause)}>Pause</button>
            )}
          </div>
          <progress aria-label={busy} max={1} value={progress || undefined} />
        </section>
      )}
      {showSeed && (
        <section className="box">
          <h2>Change voices · Seed-VC</h2>
          <p>Voice conversion · 3.12 GB · audio.cpp 0.9.4</p>
          <p>{data.seed_model || "Not connected"}</p>
          <a href="#Voice Changer">Set up in Voice Changer →</a>
        </section>
      )}
      {showTools && (
        <section className="box">
          <h2>Clean audio & separate stems · DeepFilterNet2 + HTDemucs</h2>
          <p>
            Speech cleanup and four-stem separation · 71.3 MB ·{" "}
            {data.tools_runtime ? "Connected" : "Not connected"}
          </p>
          <a href="#Audio Tools">Manage in Audio Tools →</a>
        </section>
      )}
      {showAsr && (
        <section className="box">
          <h2>Transcribe audio · Whisper Large v3 Turbo</h2>
          <p>
            {data.asr_root ? "Connected" : "Not connected"} · 582 MB including
            CPU runtime
          </p>
          <p>
            Nemotron speakers + Qwen3 alignment ·{" "}
            {data.asr_runtime ? "Connected" : "Optional · 1.25 GB"}
          </p>
          <a href="#Transcription">Manage in Transcription →</a>
        </section>
      )}
      {showTranslation && (
        <section className="box">
          <h2>Translate dialogue · HY-MT1.5</h2>
          <p>
            {data.translation_root ? "Connected" : "Not connected"} ·
            Translation · 1.16 GB including llama.cpp CPU
          </p>
          <a href="#Dubbing Studio">Manage in Dubbing Studio →</a>
        </section>
      )}
      {!results.length &&
        !showTranslation &&
        !planned.length &&
        !showSeed &&
        !showTools &&
        !showAsr && <p>No models match these filters.</p>}
      {results.map(({ id, name, Icon, info }) => (
        <section key={id} className="box">
          <div className="row">
            <div className="symbol">
              <Icon />
            </div>
            <div>
              <h2>{name}</h2>
              <p>{info}</p>
            </div>
          </div>
          {data[id] && (
            <p className="path">
              <Boxes size={15} />{" "}
              {id === "moss"
                ? data.managed
                  ? "Managed"
                  : "External weights"
                : data.drama_runtime
                  ? "Connected · Drama-3"
                  : "Reconnect with runtime"}{" "}
              · {data[id]}
            </p>
          )}
          <div className="row">
            {id === "moss" && (!data.moss || data.managed) && (
              <button disabled={!!busy} className="primary" onClick={setup}>
                <Download />
                {data.managed
                  ? "Repair"
                  : storage.complete
                    ? "Reconnect managed package"
                    : storage.owned
                      ? "Resume setup"
                      : "Download & setup"}
              </button>
            )}
            <button
              disabled={!!busy}
              onClick={() => {
                edit(editing === id ? null : id);
                setPath(data[id] || "");
              }}
            >
              <FolderOpen />
              {editing === id
                ? "Cancel"
                : data[id]
                  ? "Change path"
                  : "Use existing model"}
            </button>
            {id === "moss" && data.moss && (
              <>
                <button disabled={!!busy} onClick={() => void action("verify")}>
                  Verify
                </button>
                <button disabled={!!busy} onClick={() => ask("test")}>
                  Test generation
                </button>
              </>
            )}
            {data[id] && (
              <button
                disabled={!!busy}
                onClick={() => void run(() => disconnect(id), "Disconnecting")}
              >
                Disconnect
              </button>
            )}
          </div>
          {editing === id && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (
                  await run(
                    () =>
                      id === "moss"
                        ? setupMoss(path.trim())
                        : connectDrama(path.trim(), runtime.trim()),
                    "Checking files",
                  )
                ) {
                  edit(null);
                  setNotice(
                    id === "moss"
                      ? "Connected. Both MOSS weight digests match."
                      : "Verified Drama-3 and audio.cpp. Open Speech Studio to narrate.",
                  );
                }
              }}
            >
              <label htmlFor="model-path">
                {id === "moss"
                  ? "Installation folder or directory with both MOSS v2 GGUF files"
                  : "Drama-3 GGUF file"}
              </label>
              <div className="row">
                <input
                  id="model-path"
                  required
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() =>
                    void run(async () => {
                      const p = await (id === "moss"
                        ? pickFolder()
                        : pickModel());
                      if (p) setPath(p);
                    })
                  }
                >
                  Browse
                </button>
              </div>
              {id === "drama" && (
                <>
                  <label htmlFor="drama-runtime">
                    Vulkan runtime folder containing audiocpp_cli.exe
                  </label>
                  <div className="row">
                    <input
                      id="drama-runtime"
                      required
                      value={runtime}
                      onChange={(e) => setRuntime(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void run(async () => {
                          const selected = await pickFolder();
                          if (selected) setRuntime(selected);
                        })
                      }
                    >
                      Browse runtime
                    </button>
                  </div>
                  <p>
                    Fish Audio Community License · FFmpeg required · 20 GiB
                    available RAM
                  </p>
                </>
              )}
              <button disabled={!!busy} className="primary">
                Connect
              </button>
            </form>
          )}
          {id === "drama" && data.drama_runtime && (
            <p>
              {data.drama_runtime} ·{" "}
              <a href="#Speech Studio">Open Speech Studio →</a>
            </p>
          )}
          {id === "moss" && (
            <div className="storage">
              <p>OpenMOSS 0.3.0 · BF16 · Vulkan for Windows x64</p>
              <button disabled={!!busy} onClick={() => void action("updates")}>
                Check for updates
              </button>
              <p>
                Managed storage · {size(storage.bytes)} used{" "}
                {storage.free !== null && `· ${size(storage.free)} free`}
              </p>
              <p className="path">{storage.root}</p>
              <div className="row">
                {!storage.owned ? (
                  <button
                    disabled={!!busy}
                    onClick={() =>
                      void run(async () => {
                        const p = await pickFolder();
                        if (p) await setStorage(p);
                      })
                    }
                  >
                    Change storage
                  </button>
                ) : (
                  <button disabled={!!busy} onClick={() => ask("remove")}>
                    {storage.complete
                      ? "Uninstall managed package"
                      : "Remove partial download"}
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      ))}
      <p>
        Disconnecting keeps your files. MOSS setup resumes partial downloads and
        verifies SHA-256 before installation. External files are never repaired
        or removed.
      </p>
      {planned.length > 0 && (
        <section className="box">
          <h2>Planned adapters</h2>
          <p>Targets only. Downloads open after license and hardware checks.</p>
          {planned.map(([title, purpose, version]) => (
            <div className="row planned" key={title}>
              <strong>{title}</strong>
              <span>{purpose}</span>
              <small>v{version}</small>
            </div>
          ))}
        </section>
      )}
      <dialog ref={prompt} aria-labelledby="confirm-action">
        <h2 id="confirm-action">
          {confirm === "test"
            ? "Generate a test sound?"
            : "Remove Studio-managed MOSS files?"}
        </h2>
        <p>
          {confirm === "test"
            ? "Runs a three-second doorbell test using your GPU. A WAV will be saved in local app data. Allow several minutes."
            : `Deletes ${size(storage.bytes)} of model files from ${storage.root}. This cannot be undone.`}
        </p>
        <div className="row">
          <button onClick={() => prompt.current?.close()}>Cancel</button>
          <button
            className="primary"
            onClick={() => {
              prompt.current?.close();
              void action(confirm);
            }}
          >
            {confirm === "test" ? "Run test" : "Remove files"}
          </button>
        </div>
      </dialog>
    </>
  );
}
