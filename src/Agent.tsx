import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStudio, pause } from "./native";
import { useQueue } from "./queue";
import { cancelSpeech } from "./narration";
import {
  action,
  executeJob,
  type Job,
  type AgentState,
  type Tool,
} from "./agentJobs";
import "./agent.css";
import { openCode } from "./interchange";

const pretty = (v: unknown) => JSON.stringify(v, null, 2);
const example = {
  title: "Station platform",
  screenplay:
    "MAYA: Is this the last train?\n[SFX: A short station bell]\nDEV: We still have time.",
  cast: {},
  stems: true,
};
function template(t: Tool) {
  if (t.name === "audio.create_workflow")
    return pretty({
      title: example.title,
      template: "full",
      screenplay: example.screenplay,
      cast: {},
    });
  if (t.name === "audio.generate_dialogue") return pretty(example);
  return pretty(
    Object.fromEntries(
      t.inputSchema.required.map((key) => [
        key,
        (
          { integer: 1, boolean: false, object: {}, array: [] } as Record<
            string,
            unknown
          >
        )[t.inputSchema.properties[key].type] ?? "",
      ]),
    ),
  );
}
const endpoints = {
  ollama: "http://127.0.0.1:11434/api/chat",
  openai: "http://127.0.0.1:1234/v1/chat/completions",
  mcp: "http://127.0.0.1:8000/mcp",
};
function Connections({
  tools,
  stage,
}: {
  tools: Tool[];
  stage: (name: string, args: string) => void;
}) {
  const [adapter, choose] = useState<keyof typeof endpoints>("ollama");
  const [endpoint, url] = useState(endpoints.ollama),
    [model, modelName] = useState("");
  const [input, edit] = useState(""),
    [output, reply] = useState("");
  const [remote, discover] = useState<Tool[]>([]),
    [name, select] = useState("");
  const [busy, lock] = useState(false);
  const mcp = adapter === "mcp";
  async function send(list = false) {
    lock(true);
    reply("");
    try {
      const payload = mcp
        ? list
          ? {}
          : { name, arguments: JSON.parse(input) }
        : {
            model,
            prompt: `Return only a single JSON object {"method":"audio....","args":{}} matching one of these tools: ${JSON.stringify(tools)}\nRequest: ${input}`,
          };
      const result = await invoke<string | { tools: Tool[] }>("agent_connect", {
        endpoint,
        kind: mcp ? (list ? "tools/list" : "tools/call") : adapter,
        payload,
      });
      if (list) {
        if (typeof result === "string" || !Array.isArray(result.tools))
          throw Error("No tools returned.");
        discover(result.tools);
        select(result.tools[0]?.name ?? "");
        edit("{}");
      }
      reply(typeof result === "string" ? result : pretty(result));
    } catch (e) {
      reply(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <details className="box">
      <summary>Local LLM &amp; external MCP client</summary>
      <p>
        Send only the text below and the tool catalog to a local model. Review
        its proposal before queueing. External MCP calls run directly on the
        selected server.
      </p>
      <fieldset disabled={busy}>
        <div className="row">
          <label htmlFor="adapter">Adapter</label>
          <select
            id="adapter"
            value={adapter}
            onChange={(e) => {
              const k = e.target.value as keyof typeof endpoints;
              choose(k);
              url(endpoints[k]);
              reply("");
              discover([]);
              select("");
              edit("");
            }}
          >
            <option value="ollama">Ollama</option>
            <option value="openai">OpenAI-compatible</option>
            <option value="mcp">MCP · HTTP JSON</option>
          </select>
          <label htmlFor="endpoint">Endpoint</label>
          <input
            id="endpoint"
            value={endpoint}
            onChange={(e) => {
              url(e.target.value);
              discover([]);
              select("");
              reply("");
            }}
          />
        </div>
        {mcp ? (
          <div className="row">
            <button onClick={() => void send(true)}>Discover tools</button>
            {!!remote.length && (
              <>
                <label htmlFor="remote">Remote tool</label>
                <select
                  id="remote"
                  value={name}
                  onChange={(e) => select(e.target.value)}
                >
                  {remote.map((t) => (
                    <option key={t.name}>{t.name}</option>
                  ))}
                </select>
              </>
            )}
          </div>
        ) : (
          <div className="row">
            <label htmlFor="agent-model">Model ID</label>
            <input
              id="agent-model"
              value={model}
              onChange={(e) => modelName(e.target.value)}
            />
          </div>
        )}
        <label htmlFor="agent-prompt">
          {mcp ? "Tool arguments (JSON)" : "Instruction"}
        </label>
        <textarea
          id="agent-prompt"
          rows={3}
          value={input}
          onChange={(e) => edit(e.target.value)}
        />
        <button
          disabled={!input.trim() || !(mcp ? name : model.trim())}
          onClick={() => void send()}
        >
          {mcp ? "Call external tool" : "Draft proposal"}
        </button>
        {output && <pre>{output}</pre>}
        {!mcp && output && (
          <button
            onClick={() => {
              try {
                const p = JSON.parse(output);
                if (!tools.some((t) => t.name === p.method) || !p.args)
                  throw Error("Expected a known method and args.");
                stage(p.method, pretty(p.args));
              } catch (e) {
                reply(String(e));
              }
            }}
          >
            Load for review
          </button>
        )}
      </fieldset>
    </details>
  );
}
export function Agent({ active }: { active: boolean }) {
  const [automatic, allow] = useState<number | null>(null);
  const [microphone, allowMic] = useState(false);
  const [view, switchView] = useState("Review & activity");
  const [state, set] = useState<AgentState>();
  const [method, select] = useState("audio.generate_dialogue"),
    [args, edit] = useState(pretty(example));
  const [message, say] = useState("");
  const { run, busy, data } = useStudio();
  const queued = useQueue((s) => s.jobs.length);
  const current = useRef(0);
  useEffect(() => {
    const reset = () => {
      allow(null);
      allowMic(false);
    };
    window.addEventListener("studio-access-disabled", reset);
    return () => window.removeEventListener("studio-access-disabled", reset);
  }, []);
  useEffect(() => {
    if (!state?.enabled) {
      allow(null);
      allowMic(false);
    }
  }, [state?.enabled]);
  useEffect(() => {
    if (automatic === null || busy || queued || !data) return;
    let disposed = false;
    const timer = setInterval(async () => {
      try {
        const id = await action<number | null>(
          "next_mcp",
          automatic,
          microphone,
        );
        if (!disposed && id && !useQueue.getState().jobs.length)
          await approve(id);
      } catch (e) {
        if (!disposed) {
          allow(null);
          say(String(e));
        }
      }
    }, 600);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [automatic, microphone, busy, queued, data]);
  const refresh = async () => set(await invoke<AgentState>("agent_state"));
  useEffect(() => {
    if (!active) return;
    const load = () => void refresh().catch((e) => say(String(e)));
    load();
    const timer = setInterval(load, 1800);
    return () => clearInterval(timer);
  }, [active]);
  async function change(name: string, id = 0, value: unknown = null) {
    try {
      await action(name, id, value);
      if (name === "submit") switchView("Review & activity");
      say(name === "submit" ? "Request queued for review." : "");
      await refresh();
    } catch (e) {
      say(String(e));
    }
  }
  async function approve(id: number) {
    if (current.current) return;
    await run(async () => {
      const job = await action<Job>("approve", id);
      current.current = id;
      const controller = new AbortController();
      const watch = setInterval(async () => {
        try {
          const canceling = await action<boolean>("canceling", id);
          if (current.current !== id) return;
          if (!controller.signal.aborted && canceling) {
            controller.abort();
            if (
              job.method === "audio.install_model" ||
              job.method.startsWith("audio.setup_")
            )
              await pause();
            else await cancelSpeech();
          }
        } catch (e) {
          say(String(e));
        }
      }, 500);
      try {
        if (active) await refresh();
        const result = await executeJob(job, controller.signal);
        await action("done", id, result);
        say(`Job #${id} finished.`);
      } catch (e) {
        await action("failed", id, String(e));
        say(String(e));
      } finally {
        clearInterval(watch);
        current.current = 0;
        if (active) await refresh();
      }
    }, `Agent · Job #${id}`);
  }
  const tools =
    state?.tools.filter(
      (t) =>
        ![
          "audio.list_jobs",
          "audio.get_job_status",
          "audio.cancel_job",
        ].includes(t.name),
    ) ?? [];
  const tool = tools.find((t) => t.name === method);
  const pending = state?.jobs.filter((j) => j.status === "pending").length ?? 0;
  return (
    <div className="agent">
      <div role="status">{message}</div>
      {state && (
        <>
          <div className="views" role="group" aria-label="Agent sections">
            {["Review & activity", "New request", "Connections"].map((name) => (
              <button
                key={name}
                aria-pressed={view === name}
                onClick={() => switchView(name)}
              >
                {name}
                {name === "Review & activity" && pending > 0
                  ? ` · ${pending} pending`
                  : ""}
              </button>
            ))}
          </div>
          <section className="box" hidden={view !== "Connections"}>
            <div className="row">
              <h2>Local agent access</h2>
              <span>
                {state.tools.length} tools · {pending} pending
              </span>
            </div>
            <input
              id="agent-enable"
              type="checkbox"
              checked={state.enabled}
              onChange={(e) => void change("enable", 0, e.target.checked)}
            />{" "}
            <label htmlFor="agent-enable">
              Allow local MCP, JSON-RPC and REST clients
            </label>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                minHeight: 44,
              }}
            >
              <input
                type="checkbox"
                disabled={!state.enabled}
                checked={automatic !== null}
                onChange={(e) => {
                  allowMic(false);
                  if (!e.target.checked) allow(null);
                  else
                    void action<number>("watermark")
                      .then(allow)
                      .catch((e) => say(String(e)));
                }}
              />
              Automatically run new MCP jobs until Studio closes
            </label>
            {automatic !== null && (
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  minHeight: 44,
                }}
              >
                <input
                  type="checkbox"
                  checked={microphone}
                  onChange={(e) => allowMic(e.target.checked)}
                />
                Include microphone recordings
              </label>
            )}
            <p>
              Automatic mode trusts all local MCP clients with files, model
              runtimes, settings, connectors and deletions. REST and direct
              JSON-RPC still require review. Clients share external job results
              and cancellation access. WAVs go to {data?.workspace}\Agent
              exports.
            </p>
            <details>
              <summary>OpenCode configuration</summary>
              <pre>{pretty(openCode(state.exe))}</pre>
            </details>
          </section>
          <section className="box" hidden={view !== "New request"}>
            <h2>Prepare a request</h2>
            <label htmlFor="agent-tool">Studio tool</label>{" "}
            <select
              id="agent-tool"
              value={method}
              onChange={(e) => {
                select(e.target.value);
                edit(template(tools.find((t) => t.name === e.target.value)!));
              }}
            >
              {tools.map((t) => (
                <option key={t.name}>{t.name}</option>
              ))}
            </select>
            <p id="agent-help">{tool?.description}</p>
            <label htmlFor="agent-args">Arguments (JSON)</label>
            <textarea
              rows={7}
              id="agent-args"
              spellCheck={false}
              aria-describedby="agent-help"
              value={args}
              onChange={(e) => edit(e.target.value)}
            />
            <div className="row">
              <button
                className="primary"
                onClick={() => {
                  try {
                    void change("submit", 0, {
                      method,
                      args: JSON.parse(args),
                    });
                  } catch (e) {
                    say(String(e));
                  }
                }}
              >
                Queue for review
              </button>
              <details>
                <summary>Input schema</summary>
                <pre>{pretty(tool?.inputSchema)}</pre>
              </details>
            </div>
          </section>
          <div hidden={view !== "Connections"}>
            <Connections
              tools={tools}
              stage={(m, a) => {
                select(m);
                edit(a);
                switchView("New request");
                requestAnimationFrame(() =>
                  document.getElementById("agent-args")?.focus(),
                );
              }}
            />
          </div>
          <h2 hidden={view !== "Review & activity"}>Review &amp; activity</h2>
          {view === "Review & activity" && !state.jobs.length && (
            <div className="empty">
              <p>New requests appear here for your approval.</p>
              <button onClick={() => switchView("New request")}>
                Prepare a request
              </button>
            </div>
          )}
          <ol hidden={view !== "Review & activity"}>
            {state.jobs.map((j) => {
              const pending = j.status === "pending",
                running = ["running", "canceling"].includes(j.status);
              return (
                <li className="box" key={j.id}>
                  <h3>
                    #{j.id} · {j.method} · {j.status}
                  </h3>
                  <small>
                    {j.mcp ? "MCP" : j.external ? "Local client" : "Studio"} ·{" "}
                    {new Date(j.updated * 1000).toLocaleString()}
                  </small>
                  {running && (
                    <progress
                      aria-label={`Job ${j.id}`}
                      value={j.progress}
                      max={100}
                    />
                  )}
                  {pending ? (
                    <pre>{pretty(j.args)}</pre>
                  ) : (
                    <details>
                      <summary>Request &amp; result</summary>
                      <pre>{pretty(j.args)}</pre>
                      <pre>{pretty(j.result)}</pre>
                    </details>
                  )}
                  <div className="row">
                    {pending && (
                      <button
                        className="primary"
                        disabled={
                          !!busy || !!queued || (j.external && !state.enabled)
                        }
                        onClick={() => void approve(j.id)}
                      >
                        Approve #{j.id}
                      </button>
                    )}
                    {(pending || j.status === "running") && (
                      <button onClick={() => void change("cancel", j.id)}>
                        {pending ? "Reject" : "Cancel"} #{j.id}
                      </button>
                    )}
                    {running && !busy && (
                      <button
                        onClick={() =>
                          void change(
                            "failed",
                            j.id,
                            "Interrupted before completion",
                          )
                        }
                      >
                        Mark interrupted #{j.id}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}
