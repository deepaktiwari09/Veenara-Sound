import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AudioLines,
  ArrowUpRight,
  Boxes,
  ChevronRight,
  Cpu,
  FileAudio,
  Folder,
  FolderOpen,
  Home,
  Moon,
  Mic,
  Users,
  AudioWaveform,
  SlidersHorizontal,
  Captions,
  Clapperboard,
  PanelsTopLeft,
  Languages,
  Bot,
  Workflow,
  LibraryBig,
  Cable,
  PanelLeft,
  Plus,
  Settings,
  Sun,
  X,
} from "lucide-react";
import {
  useStudio,
  hardware,
  preference,
  pickFolder,
  saveProject,
  type Hardware,
} from "./native";
import { Models } from "./Models";
import { Speech } from "./Speech";
import { VoiceLab } from "./VoiceLab";
import { Changer } from "./Changer";
import { AudioTools } from "./AudioTools";
import { Transcription } from "./Transcription";
import { Dialogue } from "./Dialogue";
import { AudioEditor } from "./AudioEditor";
import { Dubbing } from "./Dubbing";
import { Agent } from "./Agent";
import { WorkflowStudio } from "./WorkflowStudio";
import { ProductionSuite } from "./ProductionSuite";
import { IntegrationHub } from "./IntegrationHub";
import { Effects } from "./Effects";
import { useQueue } from "./queue";
import "./style.css";

const routes = {
  Home,
  "Speech Studio": Mic,
  "Voice Lab": Users,
  "Voice Changer": AudioWaveform,
  "Audio Tools": SlidersHorizontal,
  Transcription: Captions,
  "Dialogue Studio": Clapperboard,
  "Audio Editor": PanelsTopLeft,
  "Dubbing Studio": Languages,
  Agent: Bot,
  "Workflow Studio": Workflow,
  "Production Suite": LibraryBig,
  "Integration Hub": Cable,
  "Sound Effects": AudioLines,
  Projects: Folder,
  Models: Boxes,
  Hardware: Cpu,
  Settings,
};
type Page = keyof typeof routes;
function page(): Page {
  const name = location.hash.slice(1).replaceAll("%20", " ");
  return Object.hasOwn(routes, name) ? (name as Page) : "Home";
}
function Machine() {
  const [pc, set] = useState<Hardware>();
  const [error, fail] = useState("");
  useEffect(() => {
    hardware()
      .then(set)
      .catch((e) => fail(String(e)));
  }, []);
  const gb = (n: number) => `${(n / 2 ** 30).toFixed(1)} GiB`;
  if (!pc) return <p role="status">{error || "Reading system information…"}</p>;
  return (
    <>
      <p>
        Current Windows system. Device names alone do not confirm runtime
        compatibility.
      </p>
      <dl className="box">
        {Object.entries({
          Processor: pc.cpu,
          "CPU features": pc.capabilities.join(", "),
          Graphics: pc.gpu,
          "Vulkan loader": pc.drivers.includes("vulkan-1.dll")
            ? "Detected"
            : "Not detected",
          "CUDA driver": pc.drivers.includes("nvcuda.dll")
            ? "Detected"
            : "Not detected",
          "ROCm / HIP":
            pc.drivers.filter((d) => d.startsWith("amdhip")).join(", ") ||
            "Not detected in System32",
          "MOSS profile": !pc.drivers.includes("vulkan-1.dll")
            ? "Install a Vulkan-capable driver before testing. No validated CPU fallback."
            : pc.free < 12 * 2 ** 30
              ? "Free 12 GiB RAM before running the test."
              : "BF16 weights · Vulkan · Run a test in Models to confirm compatibility.",
          Memory: `${gb(pc.free)} available of ${gb(pc.ram)}`,
          "Model drive":
            pc.disk === null ? "Unavailable" : `${gb(pc.disk)} free`,
          FFmpeg: pc.ffmpeg ? "Found on PATH" : "Not found on PATH",
        }).map(([k, v]) => (
          <div className="row" key={k}>
            <dt>{k}</dt>
            <dd>{v || "Unknown"}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function Workspace() {
  const { data, run } = useStudio();
  return (
    <section className="box">
      <h2>Project workspace</h2>
      <p>{data?.workspace}</p>
      <button
        onClick={() =>
          void run(async () => {
            const p = await pickFolder();
            if (p) await preference("workspace", p);
          })
        }
      >
        <FolderOpen />
        Choose folder
      </button>
      <p>
        Changing folders switches project lists. Existing files stay in place.
      </p>
    </section>
  );
}

function App() {
  const queued = useQueue((s) => s.jobs.length);
  const { data, error, busy, run } = useStudio();
  const [route, setRoute] = useState(page);
  const [name, setName] = useState("");
  const [current, select] = useState("");
  const [notes, setNotes] = useState("");
  const [track, setTrack] = useState<File>();
  const [url, setUrl] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const active = data?.projects.find((p) => p.name === current);
  const dirty = route === "Projects" && active && active.notes !== notes;
  useEffect(() => {
    void run();
    const unlisten = listen<number>("moss-progress", (e) =>
      useStudio.setState({ progress: e.payload }),
    );
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [run]);
  useEffect(() => {
    const change = () => {
      if (dirty && !window.confirm("Discard unsaved project notes?")) {
        history.replaceState(null, "", `#${route}`);
        return;
      }
      if (page() !== "Projects") select("");
      setRoute(page());
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, [dirty, route]);
  useEffect(() => {
    document.title = `${route} | Audio Agent Studio`;
    heading.current?.focus();
  }, [route, current]);
  useEffect(() => {
    if (!track) return;
    const src = URL.createObjectURL(track);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [track]);
  if (!data)
    return (
      <main>
        <p role="status">{error || "Opening Audio Agent Studio…"}</p>
        {error && <button onClick={() => void run()}>Retry</button>}
      </main>
    );
  const { theme, compact, workspace, projects } = data;
  const toggle = () =>
    void run(() => preference("theme", theme === "light" ? "dark" : "light"));
  const create = () => {
    setName("");
    useStudio.setState({ error: "" });
    modal.current?.showModal();
  };
  const openAudio = () => file.current?.click();
  const actions = [
    { label: "New project", Icon: Plus, action: create, art: "violet" },
    {
      label: "Sound Effects",
      Icon: AudioLines,
      action: () => {
        location.hash = "Sound Effects";
      },
      art: "peach",
    },
    {
      label: "Set up models",
      Icon: Boxes,
      action: () => {
        location.hash = "Models";
      },
      art: "blue",
    },
  ];
  const errorBanner = error && (
    <div className="error row" role="alert">
      {error}
      <button
        aria-label="Dismiss"
        onClick={() => useStudio.setState({ error: "" })}
      >
        <X />
      </button>
    </div>
  );
  return (
    <div className={`shell ${compact ? "compact" : ""}`} data-theme={theme}>
      <a
        href="#content"
        className="skip"
        onClick={(e) => {
          e.preventDefault();
          heading.current?.focus();
        }}
      >
        Skip to content
      </a>
      <nav aria-label="Studio">
        <div className="brand">
          <AudioLines />
          <span>Audio Agent Studio</span>
        </div>
        {(Object.keys(routes) as Page[]).map((p) => {
          const Icon = routes[p];
          return (
            <a
              key={p}
              aria-label={p}
              title={p}
              href={`#${p}`}
              aria-current={route === p ? "page" : undefined}
              onClick={(e) => {
                if (route === p && current) {
                  e.preventDefault();
                  if (!dirty || window.confirm("Discard unsaved notes?"))
                    select("");
                }
              }}
            >
              <Icon aria-hidden="true" />
              <span>{p}</span>
            </a>
          );
        })}
        <div className="version">
          <span>v0.15.0</span>
        </div>
      </nav>
      <div className="body">
        <header className="row">
          <button
            aria-label="Toggle sidebar"
            aria-expanded={!compact}
            onClick={() =>
              void run(() => preference("compact", String(!compact)))
            }
          >
            <PanelLeft />
          </button>
          <span>Local workspace</span>
          <ChevronRight />
          {route}
          {busy && (
            <a
              href={
                busy.startsWith("Narrating")
                  ? "#Speech Studio"
                  : busy.startsWith("Voice Changer")
                    ? "#Voice Changer"
                    : busy.startsWith("Audio Tools")
                      ? "#Audio Tools"
                      : busy.startsWith("Transcription")
                        ? "#Transcription"
                        : busy.startsWith("Dialogue")
                          ? "#Dialogue Studio"
                          : busy.startsWith("Dubbing")
                            ? "#Dubbing Studio"
                            : busy.startsWith("Agent")
                              ? "#Agent"
                              : busy.startsWith("Workflow")
                                ? "#Workflow Studio"
                                : busy.startsWith("Production")
                                  ? "#Production Suite"
                                  : busy.startsWith("Integration")
                                    ? "#Integration Hub"
                                    : "#Models"
              }
            >
              {busy}
            </a>
          )}
          {queued > 0 && <a href="#Sound Effects">{queued} in queue</a>}
          <button aria-label="Switch theme" onClick={toggle}>
            {theme === "dark" ? <Sun /> : <Moon />}
          </button>
        </header>
        <main>
          <div
            className={
              route === "Audio Editor" ||
              route === "Workflow Studio" ||
              route === "Production Suite"
                ? "content editor-page"
                : route === "Sound Effects" ||
                    route === "Audio Tools" ||
                    route === "Transcription" ||
                    route === "Dialogue Studio" ||
                    route === "Dubbing Studio"
                  ? "content effectsPage"
                  : "content"
            }
          >
            <h1 ref={heading} tabIndex={-1}>
              {route === "Home"
                ? "Welcome to Audio Agent Studio"
                : route === "Projects" && active
                  ? active.name
                  : route}
            </h1>
            {!modal.current?.open && errorBanner}
            {route === "Home" && (
              <>
                <p>
                  Create a project, generate a sound effect, or connect a local
                  model.
                </p>
                <div className="cards">
                  {actions.map(({ label, Icon, action, art }, i) => (
                    <button key={art} onClick={action}>
                      <div className={art}>
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 300 110"
                          preserveAspectRatio="none"
                        >
                          {Array.from({ length: 32 }, (_, k) => (
                            <path
                              key={k}
                              d={`M-10 ${90 - k} C80 ${-60 + i * 55 + k * 3} 145 ${210 - i * 85 - k * 5} 310 ${12 + k * 2}`}
                            />
                          ))}
                        </svg>
                      </div>
                      <span className="row">
                        <Icon />
                        {label}
                        <ArrowUpRight />
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
            {(route === "Home" || (route === "Projects" && !active)) && (
              <>
                <div className="row section">
                  <h2>
                    {route === "Home" ? "Recent projects" : "All projects"}
                  </h2>
                  {route === "Home" ? (
                    <a href="#Projects">View all →</a>
                  ) : (
                    <button className="primary" onClick={create}>
                      <Plus />
                      New project
                    </button>
                  )}
                </div>
                {!projects.length ? (
                  <div className="empty">
                    <Folder />
                    <h2>No projects yet</h2>
                    <p>
                      Create your first project to keep notes and audio files
                      together.
                    </p>
                    <button onClick={create}>
                      <Plus />
                      New project
                    </button>
                  </div>
                ) : (
                  <ul>
                    {projects
                      .slice(0, route === "Home" ? 5 : undefined)
                      .map((p) => (
                        <li key={p.name}>
                          <button
                            className="project"
                            onClick={() => {
                              location.hash = "Projects";
                              select(p.name);
                              setNotes(p.notes);
                            }}
                          >
                            <Folder />
                            {p.name}
                            <small>
                              {new Date(p.updated * 1000).toLocaleString()}
                            </small>
                            <ChevronRight />
                          </button>
                        </li>
                      ))}
                  </ul>
                )}
              </>
            )}
            {route === "Projects" && active && (
              <>
                <p>
                  {workspace}\{active.name}
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(() => saveProject(workspace, active.name, notes));
                  }}
                >
                  <label htmlFor="notes">Project notes</label>
                  <textarea
                    id="notes"
                    rows={10}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                  <div className="row">
                    <button
                      className="primary"
                      disabled={notes === active.notes}
                    >
                      Save notes
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          notes === active.notes ||
                          window.confirm("Discard unsaved notes?")
                        )
                          select("");
                      }}
                    >
                      Back to projects
                    </button>
                  </div>
                </form>
              </>
            )}
            {route === "Sound Effects" && <Effects />}
            {route === "Voice Lab" && <VoiceLab />}
            {route === "Voice Changer" && <Changer />}
            <div hidden={route !== "Audio Tools"}>
              <AudioTools active={route === "Audio Tools"} />
            </div>
            <div hidden={route !== "Transcription"}>
              <Transcription active={route === "Transcription"} />
            </div>
            <div hidden={route !== "Dialogue Studio"}>
              <Dialogue active={route === "Dialogue Studio"} />
            </div>
            <div hidden={route !== "Audio Editor"}>
              <AudioEditor active={route === "Audio Editor"} />
            </div>
            <div hidden={route !== "Dubbing Studio"}>
              <Dubbing active={route === "Dubbing Studio"} />
            </div>
            <div hidden={route !== "Agent"}>
              <Agent active={route === "Agent"} />
            </div>
            <div hidden={route !== "Workflow Studio"}>
              <WorkflowStudio active={route === "Workflow Studio"} />
            </div>
            <div hidden={route !== "Production Suite"}>
              <ProductionSuite active={route === "Production Suite"} />
            </div>
            <div hidden={route !== "Integration Hub"}>
              <IntegrationHub active={route === "Integration Hub"} />
            </div>
            <div hidden={route !== "Speech Studio"}>
              <Speech active={route === "Speech Studio"} />
            </div>
            {route === "Models" && <Models />}
            {route === "Hardware" && <Machine />}
            {route === "Settings" && (
              <>
                <section className="box row">
                  <h2>Appearance</h2>
                  <button onClick={toggle}>
                    Use {theme === "light" ? "dark" : "light"} theme
                  </button>
                </section>
                <Workspace />
                <section className="box row">
                  <h2>Local AI models</h2>
                  <a href="#Models">Manage models →</a>
                </section>
              </>
            )}
          </div>
        </main>
        <footer className="row">
          <input
            ref={file}
            type="file"
            accept="audio/*"
            hidden
            onChange={(e) => {
              if (e.target.files?.[0]) setTrack(e.target.files[0]);
              e.target.value = "";
            }}
          />
          <button aria-label="Choose audio file" onClick={openAudio}>
            <FileAudio />
          </button>
          <span>{track?.name || "No audio selected"}</span>
          {url ? (
            <audio
              aria-label="Audio preview"
              controls
              src={url}
              onError={() =>
                useStudio.setState({
                  error: "Unable to play this file. Try WAV or MP3.",
                })
              }
            />
          ) : (
            <button onClick={openAudio}>Open audio</button>
          )}
        </footer>
      </div>
      <dialog
        ref={modal}
        aria-labelledby="new-title"
        onClose={() => useStudio.setState({ error: "" })}
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (await run(() => saveProject(workspace, name.trim(), null))) {
              modal.current?.close();
              location.hash = "Projects";
            }
          }}
        >
          <h2 id="new-title">New project</h2>
          <label htmlFor="name">Project name</label>
          <input
            id="name"
            autoFocus
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <p>{workspace}</p>
          {errorBanner}
          <div className="row">
            <button type="button" onClick={() => modal.current?.close()}>
              Cancel
            </button>
            <button className="primary" disabled={!name.trim()}>
              Create project
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
