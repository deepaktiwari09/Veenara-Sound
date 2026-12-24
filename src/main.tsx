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
  Search,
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
const groups: Record<string, Page[]> = {
  Workspace: ["Home", "Projects"],
  Create: [
    "Speech Studio",
    "Voice Lab",
    "Voice Changer",
    "Sound Effects",
    "Dialogue Studio",
  ],
  Edit: ["Audio Editor", "Audio Tools", "Transcription", "Dubbing Studio"],
  Produce: ["Production Suite", "Workflow Studio", "Agent", "Integration Hub"],
  System: ["Models", "Hardware", "Settings"],
};
const descriptions: Record<Page, string> = {
  Home: "Select a task or continue a project.",
  Projects: "Keep scripts, notes and audio files together in your workspace.",
  "Speech Studio":
    "Turn text into a voiceover. Choose a voice, then generate and compare takes.",
  "Voice Lab":
    "Build a voice from a preset or clone one from a reference recording.",
  "Voice Changer":
    "Record or import a performance, then change its voice, pitch or background noise.",
  "Sound Effects":
    "Describe a sound, set its duration and generate variations.",
  "Dialogue Studio":
    "Import a screenplay, assign voices to the cast and mix each scene.",
  "Audio Editor":
    "Layer audio on a timeline, edit clips and export a mix or individual stems.",
  "Audio Tools":
    "Clean up noise, separate vocals, trim clips or convert a batch of files.",
  Transcription: "Turn audio or video into editable text and subtitles.",
  "Dubbing Studio":
    "Translate a video, match voices to speakers and export a dubbed version.",
  "Production Suite":
    "Build an audiobook, podcast, short or other production from a template.",
  "Workflow Studio":
    "Connect steps into a reusable workflow and run a batch of screenplays.",
  Agent: "Prepare requests, approve queued jobs and review results.",
  "Integration Hub":
    "Exchange timelines with Resolve and Blender, import CSV or connect OpenCode and ComfyUI.",
  Models: "Download local AI models or connect files you already have.",
  Hardware:
    "Check graphics, memory and available disk space before installing a model.",
  Settings: "Change your theme, workspace folder and model storage.",
};
const pages = Object.values(groups).flat();
function Finder() {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, search] = useState("");
  const results = pages.filter((p) =>
    query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .every((word) => `${p} ${descriptions[p]}`.toLowerCase().includes(word)),
  );
  function show() {
    search("");
    dialog.current?.showModal();
    input.current?.focus();
  }
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.ctrlKey &&
        e.key.toLowerCase() === "k" &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault();
        show();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  return (
    <>
      <button
        className="finder-button"
        onClick={show}
        aria-keyshortcuts="Control+k"
      >
        <Search />
        Find a tool <kbd>Ctrl K</kbd>
      </button>
      <dialog className="finder" ref={dialog} aria-labelledby="find-label">
        <div className="row">
          <label id="find-label" htmlFor="find-tool">
            Find a tool
          </label>
          <button
            aria-label="Close tool finder"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </div>
        <input
          ref={input}
          id="find-tool"
          type="search"
          placeholder="Try subtitles, voiceover or noise…"
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              results.length &&
              !e.nativeEvent.isComposing
            ) {
              dialog.current?.close();
              location.hash = results[0];
            }
          }}
        />
        <ul key={query}>
          {results.map((p) => {
            const Icon = routes[p];
            return (
              <li key={p}>
                <a href={`#${p}`} onClick={() => dialog.current?.close()}>
                  <Icon />
                  <span>
                    {p}
                    <small>{descriptions[p]}</small>
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
        {!results.length && (
          <p role="status">No matching tools. Try a shorter search.</p>
        )}
      </dialog>
    </>
  );
}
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
  const [projectQuery, filterProjects] = useState("");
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
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest("main")?.scrollTo(0, 0);
    document
      .querySelector("nav [aria-current=page]")
      ?.scrollIntoView({ block: "nearest" });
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
  const shownProjects =
    route === "Home"
      ? projects.slice(0, 5)
      : projects.filter((p) =>
          p.name.toLowerCase().includes(projectQuery.trim().toLowerCase()),
        );
  const toggle = () =>
    void run(() => preference("theme", theme === "light" ? "dark" : "light"));
  const create = () => {
    setName("");
    useStudio.setState({ error: "" });
    modal.current?.showModal();
  };
  const openAudio = () => file.current?.click();
  const actions = [
    {
      label: "Generate speech",
      Icon: Mic,
      action: () => {
        location.hash = "Speech Studio";
      },
      art: "violet",
    },
    {
      label: "Create sound effects",
      Icon: AudioLines,
      action: () => {
        location.hash = "Sound Effects";
      },
      art: "peach",
    },
    {
      label: "Edit audio",
      Icon: PanelsTopLeft,
      action: () => {
        location.hash = "Audio Editor";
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
        {Object.entries(groups).map(([name, items]) => (
          <div key={name} className="nav-group">
            <span>{name}</span>
            {items.map((p) => {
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
          </div>
        ))}
        <div className="version">
          <span>v0.15.1</span>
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
          <Finder />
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
                ? "What would you like to create?"
                : route === "Projects" && active
                  ? active.name
                  : route}
            </h1>
            {route !== "Home" && !(route === "Projects" && active) && (
              <p className="route-hint">{descriptions[route]}</p>
            )}
            {!modal.current?.open && errorBanner}
            {route === "Home" && (
              <>
                <div className="row home-actions">
                  <button onClick={create}>
                    <Plus />
                    New project
                  </button>
                  <a href="#Models">
                    <Boxes />
                    {data.drama || data.moss
                      ? "Manage models"
                      : "Set up local models"}
                  </a>
                </div>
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
                <h2>More ways to work</h2>
                <div className="task-grid">
                  {(
                    [
                      "Transcription",
                      "Audio Tools",
                      "Voice Lab",
                      "Dialogue Studio",
                      "Dubbing Studio",
                      "Production Suite",
                    ] as Page[]
                  ).map((p) => {
                    const Icon = routes[p];
                    return (
                      <a key={p} href={`#${p}`}>
                        <Icon />
                        <span>
                          {p}
                          <small>{descriptions[p]}</small>
                        </span>
                      </a>
                    );
                  })}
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
                {route === "Projects" && projects.length > 0 && (
                  <div className="row">
                    <label htmlFor="project-search">Find project</label>
                    <input
                      type="search"
                      id="project-search"
                      value={projectQuery}
                      onChange={(e) => filterProjects(e.target.value)}
                    />
                    <small>
                      {shownProjects.length} of {projects.length}
                    </small>
                  </div>
                )}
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
                    {shownProjects.map((p) => (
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
                  <label>
                    <input
                      type="checkbox"
                      checked={compact}
                      onChange={() =>
                        void run(() => preference("compact", String(!compact)))
                      }
                    />{" "}
                    Compact sidebar
                  </label>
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
