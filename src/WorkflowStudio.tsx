import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { GripVertical } from "lucide-react";
import { useStudio } from "./native";
import { useVoices, label } from "./voices";
import { library, useQueue, type Take } from "./queue";
import { history, cancelSpeech, type Recording } from "./narration";
import { identity } from "./screenplay";
import {
  conditions,
  empty,
  kinds,
  nextStep,
  stages,
  step,
  template,
  validateFlow,
  type Checkpoint,
  type Flow,
  type Item,
  type Stage,
  type Step,
} from "./workflow";
import { executeFlow, inspect } from "./workflowRunner";
import "./workflow.css";

type Key = { id: number; revision: number };
const fresh = { id: 0, revision: 0 };
const blank = (): Item => ({ name: "New scene", script: "", takes: [] });
const copy = <T,>(x: T) => structuredClone(x);
function Board({
  flow,
  selected,
  choose,
  change,
  point,
}: {
  flow: Flow;
  selected: Stage;
  choose: (kind: Stage) => void;
  change: (nodes: Step[], layout?: boolean) => void;
  point?: Checkpoint;
}) {
  const drag = useRef({ x: 0, y: 0 });
  const [announce, say] = useState("");
  const [zoom, scale] = useState(1);
  const node = flow.nodes.find((n) => n.kind === selected)!;
  const update = (row: Step, patch: Partial<Step>, layout = false) =>
    change(
      flow.nodes.map((n) => (n === row ? { ...n, ...patch } : n)),
      layout,
    );
  function move(row: Step, x: number, y: number) {
    update(
      row,
      {
        x: Math.min(1420, Math.max(0, Math.round(x))),
        y: Math.min(480, Math.max(0, Math.round(y))),
      },
      true,
    );
  }
  const arrows: Record<string, [number, number]> = {
    ArrowUp: [0, -15],
    ArrowDown: [0, 15],
    ArrowLeft: [-15, 0],
    ArrowRight: [15, 0],
  };
  return (
    <>
      <div className="row">
        <label htmlFor="wf-add">Add node</label>
        <select
          id="wf-add"
          value=""
          onChange={(e) => {
            const k = e.target.value as Stage;
            change([...flow.nodes, step(k, [selected])]);
            choose(k);
          }}
        >
          <option disabled value="">
            Select stage…
          </option>
          {kinds
            .filter((k) => !flow.nodes.some((n) => n.kind === k))
            .map((k) => (
              <option key={k} value={k}>
                {stages[k]}
              </option>
            ))}
        </select>
        <label htmlFor="wf-zoom">Zoom</label>
        <select
          id="wf-zoom"
          value={zoom}
          onChange={(e) => scale(+e.target.value)}
        >
          {[0.65, 0.8, 1, 1.25].map((v) => (
            <option key={v} value={v}>
              {v * 100}%
            </option>
          ))}
        </select>
        <button
          onClick={() =>
            change(
              flow.nodes.map((n) => ({
                ...step(n.kind, n.after),
                when: n.when,
              })),
              true,
            )
          }
        >
          Reset layout
        </button>
        <details>
          <summary>How to edit</summary>Drag a grip or focus it and use arrow
          keys. Select a node to change its dependencies. Add nodes after the
          selection. Skipped branches count as settled.
        </details>
        <span role="status">{announce}</span>
      </div>
      <div className="wf-scroll">
        <div
          className="wf-board"
          style={{
            zoom,
            width: Math.max(...flow.nodes.map((n) => n.x)) + 198,
            height: Math.max(...flow.nodes.map((n) => n.y)) + 108,
          }}
        >
          <svg aria-hidden="true">
            <defs>
              <marker
                id="wf-arrow"
                markerWidth="6"
                markerHeight="6"
                refX="5"
                refY="3"
                orient="auto"
              >
                <path d="M0 0L6 3L0 6Z" fill="currentColor" />
              </marker>
            </defs>
            {flow.nodes.flatMap((n) =>
              n.after.map((k) => {
                const p = flow.nodes.find((row) => row.kind === k)!;
                const x = p.x + 174,
                  y = p.y + 40,
                  xx = n.x,
                  yy = n.y + 40;
                const control = Math.max(14, Math.abs(xx - x) / 2);
                return (
                  <path
                    key={k + n.kind}
                    d={`M${x},${y} C${x + control},${y} ${xx - control},${yy} ${xx},${yy}`}
                    stroke={selected === n.kind ? "#9871ea" : "currentColor"}
                    strokeWidth={2}
                    fill="none"
                    markerEnd="url(#wf-arrow)"
                  />
                );
              }),
            )}
          </svg>
          {flow.nodes.map((row) => {
            const k = row.kind;
            const status = point?.done.includes(k)
              ? "Done"
              : point?.skipped.includes(k)
                ? "Skipped"
                : conditions[row.when];
            return (
              <div
                key={k}
                className={`wf-node ${selected === k ? "picked" : ""}`}
                style={{ left: row.x, top: row.y }}
              >
                <button
                  className="wf-grip"
                  aria-label={`Move ${stages[k]} with arrow keys`}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || !e.isPrimary) return;
                    choose(k);
                    drag.current = {
                      x: e.clientX / zoom - row.x,
                      y: e.clientY / zoom - row.y,
                    };
                    e.currentTarget.setPointerCapture(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId))
                      move(
                        row,
                        e.clientX / zoom - drag.current.x,
                        e.clientY / zoom - drag.current.y,
                      );
                  }}
                  onLostPointerCapture={() => say(`${stages[k]} moved.`)}
                  onKeyDown={(e) => {
                    const d = arrows[e.key];
                    if (!d) return;
                    e.preventDefault();
                    choose(k);
                    move(row, row.x + d[0], row.y + d[1]);
                    say(`${stages[k]} moved ${e.key.slice(5).toLowerCase()}.`);
                  }}
                >
                  <GripVertical />
                </button>
                <button aria-pressed={selected === k} onClick={() => choose(k)}>
                  {stages[k]}
                  <small>{status}</small>
                </button>
              </div>
            );
          })}
        </div>
      </div>
      <div className="box">
        <div className="row">
          <h2>{stages[selected]}</h2>
          {selected !== "input" && (
            <>
              <label htmlFor="wf-when">Run</label>
              <select
                id="wf-when"
                value={node.when}
                onChange={(e) =>
                  update(node, { when: e.target.value as Step["when"] })
                }
              >
                {Object.entries(conditions).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <button
                onClick={() => {
                  change(
                    flow.nodes
                      .filter((n) => n !== node)
                      .map((n) => ({
                        ...n,
                        after: [
                          ...new Set(
                            n.after.flatMap((k) =>
                              k === selected ? node.after : [k],
                            ),
                          ),
                        ],
                      })),
                  );
                  choose("input");
                }}
              >
                Remove node
              </button>
            </>
          )}
          {Object.entries(arrows).map(([key, [dx, dy]]) => (
            <button
              key={key}
              aria-label={`Move ${key.slice(5)}`}
              onClick={() => {
                move(node, node.x + dx, node.y + dy);
                say(`${stages[selected]} moved ${key.slice(5)}.`);
              }}
            >
              {key.slice(5)}
            </button>
          ))}
        </div>
        {selected !== "input" && (
          <div className="row">
            <strong>Wait for</strong>
            {flow.nodes
              .filter((n) => n !== node)
              .map((n) => (
                <label key={n.kind}>
                  <input
                    type="checkbox"
                    checked={node.after.includes(n.kind)}
                    onChange={(e) =>
                      update(node, {
                        after: e.target.checked
                          ? [...node.after, n.kind]
                          : node.after.filter((k) => k !== n.kind),
                      })
                    }
                  />{" "}
                  {stages[n.kind]}
                </label>
              ))}
          </div>
        )}
      </div>
    </>
  );
}
export function WorkflowStudio({ active }: { active: boolean }) {
  const [view, switchView] = useState("Inputs & voices");
  const { busy, run, data } = useStudio();
  const queued = useQueue((s) => s.jobs.length);
  const { items: voices, refresh } = useVoices();
  const [flow, set] = useState(() => template());
  const [key, identify] = useState(fresh);
  const [saved, list] = useState<[number, string][]>([]);
  const [points, checkpoint] = useState<Checkpoint[]>([]);
  const [selected, choose] = useState<Stage>("input");
  const [index, go] = useState(0);
  const [dirty, mark] = useState(false),
    [deleting, confirm] = useState(false);
  const [message, say] = useState("");
  const [speech, recordings] = useState<Recording[]>([]),
    [effects, sounds] = useState<Take[]>([]);
  const canceled = useRef(false);
  const json = useRef<HTMLInputElement>(null),
    text = useRef<HTMLInputElement>(null);
  const item = flow.items[index],
    point = points[index];
  const reload = async () =>
    list(await invoke<[number, string][]>("workflow_list"));
  const assets = async () => {
    recordings(await history());
    sounds(await library());
  };
  useEffect(() => {
    if (active)
      void Promise.all([reload(), refresh(), assets()]).catch((e) =>
        say(String(e)),
      );
  }, [active]);
  const running = busy === "Workflow · Running";
  function load(f: Flow, k: Key = fresh, cp: Checkpoint[] = []) {
    validateFlow(f);
    set({
      ...f,
      voices: Object.fromEntries(
        Object.entries(f.voices).map(([name, id]) => [identity(name), id]),
      ),
    });
    identify(k);
    checkpoint(cp);
    choose("input");
    go(0);
    confirm(false);
    mark(!k.id);
    say("");
  }
  function edit(patch: Partial<Flow>, reset: "all" | "item" | "none" = "all") {
    set({ ...flow, ...patch });
    mark(true);
    confirm(false);
    if (reset === "all") checkpoint([]);
    if (reset === "item")
      checkpoint(points.map((p, i) => (i === index ? empty() : p)));
  }
  const update = (patch: Partial<Item>) =>
    edit(
      {
        items: flow.items.map((row, i) =>
          i === index ? { ...row, ...patch } : row,
        ),
      },
      "item",
    );
  let problem = "",
    parsed: ReturnType<typeof inspect> | undefined,
    order: Step[] = [];
  try {
    parsed = inspect(item.script);
    order = validateFlow(flow);
  } catch (e) {
    problem = String(e);
  }
  const complete =
    points.length === flow.items.length &&
    points.every((p) => !nextStep(order, p));
  const count = points.reduce(
    (sum, p) => sum + p.done.length + p.skipped.length,
    0,
  );
  const total = flow.nodes.length * flow.items.length;
  async function persist(k: Key, cp: Checkpoint[]) {
    const result = await invoke<Key>("workflow_save", {
      id: k.id,
      revision: k.revision,
      definition: flow,
      checkpoint: cp,
    });
    identify(result);
    mark(false);
    checkpoint(copy(cp));
    return result;
  }
  function task(fn: () => Promise<void>) {
    void run(fn, "Workflow · Editing");
  }
  function save(copyAs = false) {
    task(async () => {
      validateFlow(flow);
      await persist(copyAs ? fresh : key, copyAs ? [] : points);
      await reload();
      say("Preset saved.");
    });
  }
  function start(single: boolean, restart = false) {
    canceled.current = false;
    void run(async () => {
      validateFlow(flow);
      for (const input of flow.items) inspect(input.script);
      const cp = flow.items.map((_, i) =>
        !restart && points[i] ? copy(points[i]) : empty(),
      );
      let k = await persist(key, cp);
      await reload();
      try {
        await executeFlow({
          flow,
          id: k.id,
          points: cp,
          single,
          canceled: () => canceled.current,
          persist: async () => {
            k = await persist(k, cp);
          },
          report: (i, text) => {
            go(i);
            say(text);
          },
        });
        say(
          cp.every((p) => !nextStep(order, p))
            ? "Batch complete."
            : "Step saved. Resume when ready.",
        );
      } catch (e) {
        say(String(e));
        if (!canceled.current) throw e;
      } finally {
        await assets();
      }
    }, "Workflow · Running");
  }
  function importFiles(files: File[], preset: boolean) {
    if (!files.length) return;
    task(async () => {
      if (files.length > 32 || files.some((f) => f.size > 1048576))
        throw Error("Choose up to 32 files, each at most 1 MiB.");
      if (preset) load(JSON.parse(await files[0].text()));
      else {
        const items = await Promise.all(
          files.map(async (f) => ({
            name: f.name.replace(/\.[^.]+$/, "").slice(0, 80),
            script: await f.text(),
            takes: [],
          })),
        );
        go(0);
        edit({ items });
      }
      say("Imported for review.");
    });
  }
  return (
    <div className="flows">
      <div className="row">
        <strong>
          {count} / {total} steps finished or skipped
        </strong>
        <progress aria-label="Workflow progress" max={total} value={count} />
        <span role="status">{message}</span>
        {running && (
          <button
            onClick={() => {
              canceled.current = true;
              void cancelSpeech().catch((e) => say(String(e)));
            }}
          >
            Stop
          </button>
        )}
      </div>
      <fieldset disabled={!!busy}>
        <div className="row">
          <label htmlFor="wf-preset">Preset</label>
          <select
            id="wf-preset"
            value={key.id}
            disabled={dirty}
            onChange={(e) => {
              const id = +e.target.value;
              task(async () => {
                const row = await invoke<
                  Key & { definition: Flow; checkpoint: Checkpoint[] | null }
                >("workflow_open", { id });
                load(
                  row.definition,
                  { id, revision: row.revision },
                  row.checkpoint ?? [],
                );
              });
            }}
          >
            <option value={0} disabled>
              Open saved…
            </option>
            {saved.map(([id, title]) => (
              <option key={id} value={id}>
                #{id} · {title}
              </option>
            ))}
          </select>
          <select
            aria-label="New from template"
            value=""
            disabled={dirty}
            onChange={(e) => load(template(e.target.value))}
          >
            <option value="" disabled>
              New from template…
            </option>
            <option value="full">Screenplay to mix &amp; stems</option>
            <option value="dialogue">Dialogue mix</option>
            <option value="effects">Effects reel</option>
          </select>
          <label htmlFor="wf-title">Name</label>
          <input
            id="wf-title"
            maxLength={80}
            value={flow.title}
            onChange={(e) => edit({ title: e.target.value }, "none")}
          />
          <button disabled={!!problem} onClick={() => save()}>
            Save preset
          </button>
          {key.id > 0 && (
            <button disabled={!!problem} onClick={() => save(true)}>
              Save copy
            </button>
          )}
          {dirty && (
            <button
              onClick={() =>
                task(async () => {
                  if (!key.id) {
                    load(template());
                    mark(false);
                    return;
                  }
                  const row = await invoke<
                    Key & { definition: Flow; checkpoint: Checkpoint[] | null }
                  >("workflow_open", { id: key.id });
                  load(
                    row.definition,
                    { id: row.id, revision: row.revision },
                    row.checkpoint ?? [],
                  );
                })
              }
            >
              Discard edits
            </button>
          )}
        </div>
        <div className="row">
          <input
            hidden
            type="file"
            ref={json}
            accept=".json"
            onChange={(e) => {
              importFiles(Array.from(e.target.files ?? []), true);
              e.target.value = "";
            }}
          />
          <button disabled={dirty} onClick={() => json.current?.click()}>
            Import JSON
          </button>
          <button
            disabled={!!problem}
            onClick={() =>
              task(async () => {
                const path = await invoke<string | null>("workflow_export", {
                  definition: flow,
                });
                if (path) say(`Saved ${path}`);
              })
            }
          >
            Export JSON
          </button>
          {key.id > 0 && (
            <button onClick={() => confirm(!deleting)}>
              {deleting ? "Keep preset" : "Delete preset"}
            </button>
          )}
          {deleting && (
            <button
              onClick={() =>
                task(async () => {
                  await invoke("workflow_delete", { ...key });
                  load(template());
                  mark(false);
                  await reload();
                })
              }
            >
              Delete preset &amp; checkpoints
            </button>
          )}
          <button
            disabled={!!queued || !!problem || complete}
            onClick={() => start(true)}
          >
            Run one step
          </button>
          <button
            className="primary"
            disabled={!!queued || !!problem || complete}
            onClick={() => start(false)}
          >
            {count || point?.error ? "Resume batch" : "Run batch"}
          </button>
          {count > 0 && (
            <button
              disabled={!!problem || !!queued}
              onClick={() => start(false, true)}
            >
              Run from start
            </button>
          )}
        </div>
        {problem && <p role="alert">{problem}</p>}
        {dirty && <p>Save or discard your changes to switch presets.</p>}
        <div className="views" role="group" aria-label="Workflow sections">
          {["Inputs & voices", "Node editor", "Run details"].map((name) => (
            <button
              key={name}
              aria-pressed={view === name}
              onClick={() => switchView(name)}
            >
              {name}
            </button>
          ))}
        </div>
        <div hidden={view !== "Node editor"}>
          <Board
            flow={flow}
            selected={selected}
            choose={choose}
            point={point}
            change={(nodes, layout) => edit({ nodes }, layout ? "none" : "all")}
          />
        </div>
        <section className="box" hidden={view !== "Inputs & voices"}>
          <h2>Batch inputs</h2>
          <div className="row">
            <select
              aria-label="Batch item"
              value={index}
              onChange={(e) => go(+e.target.value)}
            >
              {flow.items.map((input, i) => (
                <option key={i} value={i}>
                  {i + 1} · {input.name}{" "}
                  {points[i]?.error
                    ? "· stopped"
                    : points[i] && !nextStep(order, points[i])
                      ? "· done"
                      : ""}
                </option>
              ))}
            </select>
            <button
              disabled={flow.items.length >= 32}
              onClick={() => {
                go(flow.items.length);
                edit({ items: [...flow.items, blank()] }, "none");
              }}
            >
              Add input
            </button>
            <button
              disabled={flow.items.length === 1}
              onClick={() => {
                edit(
                  { items: flow.items.filter((_, i) => i !== index) },
                  "none",
                );
                checkpoint(points.filter((_, i) => i !== index));
                go(0);
              }}
            >
              Remove input
            </button>
            <input
              type="file"
              ref={text}
              hidden
              multiple
              accept=".txt,.md"
              onChange={(e) => {
                importFiles(Array.from(e.target.files ?? []), false);
                e.target.value = "";
              }}
            />
            <button onClick={() => text.current?.click()}>
              Replace batch from TXT / MD
            </button>
          </div>
          <div className="row">
            <label htmlFor="wf-name">Timeline title</label>
            <input
              id="wf-name"
              value={item.name}
              maxLength={80}
              onChange={(e) => update({ name: e.target.value })}
            />
          </div>
          <label htmlFor="wf-script">
            Screenplay · NAME: dialogue or [SFX: prompt]
          </label>
          <textarea
            id="wf-script"
            rows={5}
            maxLength={60000}
            value={item.script}
            onChange={(e) => update({ script: e.target.value, takes: [] })}
          />
          {parsed && (
            <details>
              <summary>
                Link existing takes · {item.takes.filter(Boolean).length} /{" "}
                {parsed.cues.length}
              </summary>
              {parsed.cues.map((c, i) => (
                <div key={i} className="row">
                  <label htmlFor={`wf-cue-${i}`}>
                    {i + 1}. {c.sfx ? "SFX" : c.speaker} · {c.text.slice(0, 36)}
                  </label>
                  <select
                    id={`wf-cue-${i}`}
                    value={item.takes[i] ?? 0}
                    onChange={(e) =>
                      update({
                        takes: parsed!.cues.map((_, j) =>
                          j === i ? +e.target.value : (item.takes[j] ?? 0),
                        ),
                      })
                    }
                  >
                    <option value={0}>Generate</option>
                    {(c.sfx ? effects : speech).map((t) => (
                      <option key={t.id} value={t.id}>
                        #{t.id} ·{" "}
                        {("recipe" in t
                          ? t.recipe.source
                          : t.settings.prompt
                        ).slice(0, 60)}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </details>
          )}
          <h2>Shared settings</h2>
          <div className="row">
            {parsed?.characters.map((name) => (
              <label key={name}>
                {name}{" "}
                <select
                  value={flow.voices[name] ?? 0}
                  onChange={(e) => {
                    const voices = { ...flow.voices };
                    if (+e.target.value) voices[name] = +e.target.value;
                    else delete voices[name];
                    edit({ voices });
                  }}
                >
                  <option value={0}>Speaker seed</option>
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {label(v)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div className="row">
            {(["seconds", "gap", "peak"] as const).map((k) => (
              <label key={k}>
                {
                  {
                    seconds: "SFX seconds",
                    gap: "Gap (ms)",
                    peak: "Peak (dBFS)",
                  }[k]
                }{" "}
                <input
                  type="number"
                  value={flow[k]}
                  onChange={(e) => edit({ [k]: +e.target.value })}
                />
              </label>
            ))}
          </div>
          <p>
            Editing an input resets its checkpoints. Graph or shared setting
            changes reset the batch. Layout and preset name changes preserve
            progress.
          </p>
        </section>
        <section className="box" hidden={view !== "Run details"}>
          <h2>Checkpoint · {item.name}</h2>
          <p>
            {point?.error ||
              (point && order.length
                ? nextStep(order, point)
                  ? `Next: ${stages[nextStep(order, point)!.kind]}`
                  : "Complete"
                : "Ready")}
          </p>
          {point && (
            <>
              <p>
                Characters: {point.characters.join(", ") || "—"} · Takes:{" "}
                {point.takes.map((t) => (t ? `#${t}` : "—")).join(", ")}
              </p>
              {point.project && (
                <p>
                  <a
                    href="#Audio Editor"
                    onClick={() =>
                      window.dispatchEvent(
                        new CustomEvent("open-chapter", {
                          detail: point.project,
                        }),
                      )
                    }
                  >
                    Open {item.name} in Audio Editor
                  </a>
                </p>
              )}
              {point.files.map((path) => (
                <p key={path}>{path}</p>
              ))}
            </>
          )}
          <small>Output: {data?.workspace}\Workflow exports</small>
        </section>
      </fieldset>
    </div>
  );
}
