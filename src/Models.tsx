import { useEffect, useState } from "react";
import { Boxes, Download, FolderOpen, Mic, AudioLines } from "lucide-react";
import {
  useStudio,
  setupMoss,
  preference,
  pause,
  pickFolder,
  pickModel,
  disconnect,
} from "./native";

export function Models() {
  const { data, busy, progress, run } = useStudio();
  const [query, setQuery] = useState("");
  const [installed, setInstalled] = useState(false);
  const [editing, edit] = useState<"moss" | "drama" | null>(null);
  const [path, setPath] = useState("");
  useEffect(() => {
    setPath((editing && data?.[editing]) || "");
  }, [editing, data]);
  if (!data) return null;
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
      info: "Speech · Existing GGUF file · Path registration only",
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
        Connect files already on this PC or install a supported package. Models
        are stored separately from Studio.
      </p>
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
      </div>
      {busy && (
        <section className="box">
          <div className="row">
            {busy}
            {busy === "Downloading MOSS" && (
              <button onClick={() => void run(pause)}>Pause</button>
            )}
          </div>
          <progress aria-label={busy} max={1} value={progress || undefined} />
        </section>
      )}
      {!results.length && <p>No models match these filters.</p>}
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
                : "Unverified GGUF"}{" "}
              · {data[id]}
            </p>
          )}
          <div className="row">
            {id === "moss" && !data.moss && (
              <button
                disabled={!!busy}
                className="primary"
                onClick={() =>
                  void run(() => setupMoss(null), "Downloading MOSS")
                }
              >
                <Download />
                Download &amp; setup
              </button>
            )}
            <button
              disabled={!!busy}
              onClick={() => edit(editing === id ? null : id)}
            >
              <FolderOpen />
              {editing === id
                ? "Cancel"
                : data[id]
                  ? "Change path"
                  : "Use existing model"}
            </button>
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
                        : preference("drama", path.trim()),
                    "Checking files",
                  )
                )
                  edit(null);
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
                <button disabled={!!busy} className="primary">
                  Connect
                </button>
              </div>
            </form>
          )}
        </section>
      ))}
      <p>
        Disconnecting keeps your files. MOSS setup resumes partial downloads and
        verifies SHA-256 before installation. Generation arrives in later
        releases.
      </p>
    </>
  );
}
