import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStudio } from "./native";
import { action, type AgentState } from "./agentJobs";
import { batch, handoff, restore } from "./hubJobs";
import {
  drivers,
  plugin,
  profile,
  openCode,
  type Plugin,
  type Driver,
} from "./interchange";
import "./agent.css";

type Session = { url: string; token: string } | null;
const server = (action: string) => invoke<Session>("hub_server", { action });
const pretty = (value: unknown) => JSON.stringify(value, null, 2);
export const storage = "studio.connectors.v1";
export function saved(): Plugin[] {
  try {
    return JSON.parse(localStorage.getItem(storage) ?? "[]").map(plugin);
  } catch {
    return [];
  }
}
type Task = (job: () => Promise<string>) => void;
function Connectors({ task }: { task: Task }) {
  const [plugins, list] = useState(saved);
  useEffect(() => {
    const sync = () => list(saved());
    window.addEventListener("studio-connectors", sync);
    return () => window.removeEventListener("studio-connectors", sync);
  }, []);
  const [p, set] = useState(() => profile("comfy"));
  const [reply, answer] = useState("");
  const [promptId, prompt] = useState("");
  const mcp = p.driver === "mcp",
    comfy = p.driver === "comfy";
  function load(next: Plugin) {
    set(next);
    answer("");
    prompt("");
  }
  function edit(values: Partial<Plugin>) {
    load({ ...p, ...values });
  }
  function save(rows: Plugin[]) {
    localStorage.setItem(storage, JSON.stringify(rows));
    list(rows);
  }
  function send(mode: "call" | "history" | "discover") {
    task(async () => {
      const cfg = plugin(p);
      if (!cfg.enabled) throw Error("Enable this connector first.");
      const kind =
        mode === "history"
          ? "comfy-history"
          : mode === "discover"
            ? "tools/list"
            : mcp
              ? "tools/call"
              : cfg.driver;
      const payload =
        mode === "history"
          ? promptId
          : mode === "discover"
            ? {}
            : mcp
              ? { name: cfg.model, arguments: JSON.parse(cfg.input) }
              : comfy
                ? JSON.parse(cfg.input)
                : { model: cfg.model, prompt: cfg.input };
      answer("");
      if (kind === "comfy") prompt("");
      const result = await invoke<unknown>("agent_connect", {
        kind,
        endpoint: cfg.endpoint,
        payload,
      });
      if (kind === "comfy") {
        const id = (result as { prompt_id?: string })?.prompt_id;
        if (!id) throw Error("ComfyUI did not return a prompt ID.");
        prompt(id);
      }
      answer(typeof result === "string" ? result : pretty(result));
      return kind === "comfy"
        ? "Queued in ComfyUI. Check history for outputs."
        : "Received connector response.";
    });
  }
  return (
    <section className="box">
      <h2>Connector plugins</h2>
      <p>
        Save a local MCP server, model adapter or ComfyUI workflow. Profiles
        include the input below. Requests run only when sent.
      </p>
      <div className="row">
        <label htmlFor="hub-saved">Saved profiles</label>
        <select
          id="hub-saved"
          value=""
          onChange={(e) => load(plugins[+e.target.value])}
        >
          <option value="" disabled>
            Load profile…
          </option>
          {plugins.map((row, i) => (
            <option key={row.name} value={i}>
              {row.name} · {drivers[row.driver][0]}
              {row.enabled ? "" : " · Off"}
            </option>
          ))}
        </select>
        <label htmlFor="hub-plugin">Import manifest</label>
        <input
          id="hub-plugin"
          type="file"
          accept=".json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f)
              task(async () => {
                if (f.size > 2_000_000) throw Error("Manifest exceeds 2 MB.");
                load({ ...plugin(JSON.parse(await f.text())), enabled: false });
                return "Loaded disabled. Review the endpoint and input before enabling.";
              });
          }}
        />
      </div>
      <div className="row">
        <label htmlFor="hub-driver">Adapter</label>
        <select
          id="hub-driver"
          value={p.driver}
          onChange={(e) => load(profile(e.target.value as Driver))}
        >
          {Object.entries(drivers).map(([id, [name]]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <label htmlFor="hub-name">Profile name</label>
        <input
          id="hub-name"
          maxLength={80}
          value={p.name}
          onChange={(e) => edit({ name: e.target.value })}
        />
        <input
          id="hub-enabled"
          type="checkbox"
          checked={p.enabled}
          onChange={(e) => edit({ enabled: e.target.checked })}
        />
        <label htmlFor="hub-enabled">Enabled</label>
      </div>
      <div className="row">
        <label htmlFor="hub-url">Endpoint</label>
        <input
          id="hub-url"
          value={p.endpoint}
          onChange={(e) => edit({ endpoint: e.target.value })}
        />
        {mcp && (
          <button disabled={!p.enabled} onClick={() => send("discover")}>
            List tools
          </button>
        )}
        {!comfy && (
          <>
            <label htmlFor="hub-model">{mcp ? "Tool" : "Model"}</label>
            <input
              id="hub-model"
              value={p.model}
              onChange={(e) => edit({ model: e.target.value })}
            />
          </>
        )}
      </div>
      <label htmlFor="hub-input">
        {comfy
          ? "ComfyUI workflow · API JSON"
          : mcp
            ? "Tool arguments · JSON"
            : "Prompt"}
      </label>
      <textarea
        id="hub-input"
        rows={4}
        value={p.input}
        onChange={(e) => edit({ input: e.target.value })}
      />
      <div className="row">
        <button
          className="primary"
          disabled={
            !p.enabled || !p.input.trim() || (!comfy && !p.model.trim())
          }
          onClick={() => send("call")}
        >
          {comfy ? "Queue in ComfyUI" : mcp ? "Call tool" : "Send prompt"}
        </button>
        {promptId && (
          <button disabled={!p.enabled} onClick={() => send("history")}>
            Check history
          </button>
        )}
        <button
          onClick={() =>
            task(async () => {
              const next = plugin(p);
              save([...plugins.filter((x) => x.name !== next.name), next]);
              set(next);
              return "Profile saved locally.";
            })
          }
        >
          {plugins.some((x) => x.name === p.name.trim())
            ? "Update profile"
            : "Save profile"}
        </button>
        {plugins.some((x) => x.name === p.name) && (
          <button
            onClick={() =>
              task(async () => {
                save(plugins.filter((x) => x.name !== p.name));
                load(profile(p.driver));
                return "Profile removed.";
              })
            }
          >
            Remove profile
          </button>
        )}
      </div>
      <details>
        <summary>Plugin manifest · copy JSON</summary>
        <pre>{pretty(p)}</pre>
      </details>
      {reply && (
        <>
          <h3>Response</h3>
          <pre>{reply}</pre>
        </>
      )}
    </section>
  );
}

export function IntegrationHub({ active }: { active: boolean }) {
  const [view, switchView] = useState("Timeline exchange");
  const { run, busy } = useStudio();
  const [state, agent] = useState<AgentState>();
  const [session, store] = useState<Session>(null);
  const [projects, list] = useState<[string, string][]>([]);
  const [id, select] = useState("");
  const [fps, rate] = useState(24);
  const [kind, choose] = useState("full");
  const [status, say] = useState("");
  const [progress, advance] = useState<number | null>(null);
  const cancel = useRef(false);
  const reload = async () => {
    const [a, s, rows] = await Promise.all([
      invoke<AgentState>("agent_state"),
      server("status"),
      invoke<[string, string][]>("timeline_list", { project: null }),
    ]);
    agent(a);
    store(s);
    list(rows);
    select((old) =>
      rows.some(([key]) => key === old) ? old : (rows[0]?.[0] ?? ""),
    );
  };
  useEffect(() => {
    if (active) void reload().catch((e) => say(String(e)));
    const sync = () =>
      void server("status")
        .then(store)
        .catch((e) => say(String(e)));
    window.addEventListener("studio-rest", sync);
    return () => window.removeEventListener("studio-rest", sync);
  }, [active]);
  const task: Task = (job) => {
    void run(async () => {
      say("");
      try {
        say(await job());
      } catch (e) {
        say(String(e));
      }
    }, "Integration · Working");
  };
  function render() {
    task(async () => {
      cancel.current = false;
      advance(0);
      try {
        return await handoff(
          id,
          fps,
          () => {
            if (cancel.current) throw Error("Export stopped.");
          },
          advance,
        );
      } finally {
        advance(null);
      }
    });
  }
  return (
    <div className="agent hub">
      <div className="views" role="group" aria-label="Integration tools">
        {[
          "Timeline exchange",
          "CSV batches",
          "OpenCode & REST",
          "Connectors",
        ].map((name) => (
          <button
            key={name}
            aria-pressed={view === name}
            onClick={() => switchView(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <div role="status">{status}</div>
      {progress !== null && (
        <div className="row">
          <progress aria-label="Exporting stems" value={progress} max={1} />
          <button
            onClick={() => {
              cancel.current = true;
            }}
          >
            Stop export
          </button>
        </div>
      )}
      <fieldset disabled={!!busy}>
        <section className="box" hidden={view !== "Timeline exchange"}>
          <h2>Timeline exchange</h2>
          {!projects.length && (
            <p className="setup-note">
              No saved timelines.{" "}
              <a href="#Audio Editor">Add audio in Audio Editor</a> or import a
              package below.
            </p>
          )}
          <p>
            Send aligned WAV stems to DaVinci Resolve or Blender. The package
            also includes the editable Studio timeline and copies of its
            original media.
          </p>
          <div className="row">
            <label htmlFor="hub-project">Audio Editor timeline</label>
            <select
              id="hub-project"
              value={id}
              onChange={(e) => select(e.target.value)}
            >
              {!projects.length && <option value="">No saved timelines</option>}
              {projects.map(([key, title]) => (
                <option key={key} value={key}>
                  {title} · {key.slice(0, 6)}
                </option>
              ))}
            </select>
            <label htmlFor="hub-fps">Resolve fps</label>
            <select
              id="hub-fps"
              value={fps}
              onChange={(e) => rate(+e.target.value)}
            >
              {[24, 25, 30, 50, 60].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
            <button disabled={!id} className="primary" onClick={render}>
              Export package
            </button>
            <button
              disabled={!id}
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent("open-chapter", { detail: id }),
                );
                location.hash = "Audio Editor";
              }}
            >
              Open in Audio Editor
            </button>
          </div>
          <details>
            <summary>How to use the package</summary>
            <p>
              Resolve: import Resolve.fcpxml as a timeline. Relink the WAV files
              if moved. Blender: run Blender.py in the Text Editor to add
              sequencer channels at the scene start and import markers.
            </p>
          </details>
          <div className="row">
            <label htmlFor="hub-import">Import Studio project</label>
            <input
              id="hub-import"
              type="file"
              multiple
              accept=".json,.media"
              aria-describedby="hub-project-help"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length)
                  task(async () => {
                    const doc = await restore(files);
                    await reload();
                    select(doc.id);
                    return `Imported ${doc.title} as a new timeline.`;
                  });
              }}
            />
          </div>
          <small id="hub-project-help">
            Select project.json and all .media files together. Import creates a
            separate copy.
          </small>
        </section>
        <section className="box" hidden={view !== "CSV batches"}>
          <h2>CSV batch import</h2>
          <details>
            <summary>Show example CSV</summary>
            <pre>
              {'name,script,takes\n"Morning","ARIA: Good morning!\\n[SFX: Birds calling]",0 0'.replace(
                "\\n",
                "\n",
              )}
            </pre>
          </details>
          <p id="hub-csv-help">
            UTF-8 columns: name,script,takes. The last column is optional.
            Separate IDs with spaces; 0 requests a new take. Review up to 32
            inputs in <a href="#Workflow Studio">Workflow Studio</a>.
          </p>
          <div className="row">
            <label htmlFor="hub-kind">Workflow</label>
            <select
              id="hub-kind"
              value={kind}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="full">Mix and stems</option>
              <option value="dialogue">Dialogue</option>
              <option value="effects">Effects</option>
            </select>
            <label htmlFor="hub-csv">Import CSV</label>
            <input
              id="hub-csv"
              type="file"
              accept=".csv"
              aria-describedby="hub-csv-help"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) task(() => batch(file, kind));
              }}
            />
          </div>
        </section>
        {state && (
          <section className="box" hidden={view !== "OpenCode & REST"}>
            <h2>Local clients · {state.tools.length} tools</h2>
            <p>
              Review new jobs in <a href="#Agent">Agent</a>. Local clients share
              external job results and cancellation access.
            </p>
            <div className="row">
              <input
                id="hub-access"
                type="checkbox"
                checked={state.enabled}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  task(async () => {
                    await action("enable", 0, enabled);
                    await reload();
                    return enabled
                      ? "Local clients enabled."
                      : "Local clients disabled. REST stopped.";
                  });
                }}
              />
              <label htmlFor="hub-access">
                Allow MCP, JSON-RPC and REST clients
              </label>
              <button
                disabled={!state.enabled}
                onClick={() =>
                  task(async () => {
                    store(await server(session ? "stop" : "start"));
                    return session
                      ? "REST stopped."
                      : "REST listening on loopback.";
                  })
                }
              >
                {session ? "Stop REST" : "Start REST"}
              </button>
            </div>
            {session && (
              <>
                <p>{session.url}</p>
                <details>
                  <summary>Session bearer token</summary>
                  <pre>{session.token}</pre>
                </details>
                <p>
                  GET /tools · GET /jobs · POST /jobs · GET or DELETE
                  /jobs/&#123;id&#125;
                </p>
              </>
            )}
            <details open>
              <summary>OpenCode · opencode.json</summary>
              <p>
                Merge the studio entry into mcp.servers in your project’s
                opencode.json. Run <code>opencode mcp list</code> from that
                folder. If the service just started, run the command again after
                initialization.
              </p>
              <pre>{pretty(openCode(state.exe))}</pre>
              <button
                onClick={() =>
                  task(async () => {
                    await navigator.clipboard.writeText(
                      pretty(openCode(state.exe)),
                    );
                    return "OpenCode configuration copied.";
                  })
                }
              >
                Copy configuration
              </button>
            </details>
          </section>
        )}
        <div hidden={view !== "Connectors"}>
          <Connectors task={task} />
        </div>
      </fieldset>
    </div>
  );
}
