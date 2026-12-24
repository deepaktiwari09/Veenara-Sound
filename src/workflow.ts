export const stages = {
  input: "Import screenplay",
  characters: "Extract characters",
  cast: "Assign voices",
  speech: "Generate dialogue",
  effects: "Generate SFX",
  normalize: "Normalize peaks",
  arrange: "Arrange timeline",
  mix: "Export mix",
  stems: "Export stems",
};
export type Stage = keyof typeof stages;
export const conditions = {
  always: "Always",
  speech: "If dialogue exists",
  effects: "If SFX exist",
  multiple: "If multiple speakers",
};
export type Step = {
  kind: Stage;
  after: Stage[];
  when: keyof typeof conditions;
  x: number;
  y: number;
};
export type Item = { name: string; script: string; takes: number[] };
export type Flow = {
  version: 1;
  title: string;
  nodes: Step[];
  items: Item[];
  voices: Record<string, number>;
  seconds: number;
  gap: number;
  peak: number;
};
export type Checkpoint = {
  done: Stage[];
  skipped: Stage[];
  takes: number[];
  gains: number[];
  project?: string;
  files: string[];
  characters: string[];
  assigned: Record<string, number>;
  exported?: number;
  error?: string;
};
export const empty = (): Checkpoint => ({
  done: [],
  skipped: [],
  takes: [],
  gains: [],
  files: [],
  characters: [],
  assigned: {},
});
export const kinds = Object.keys(stages) as Stage[];
const positions: Record<Stage, [number, number]> = {
  input: [20, 104],
  characters: [220, 24],
  cast: [420, 24],
  speech: [620, 24],
  effects: [420, 184],
  normalize: [825, 104],
  arrange: [1025, 104],
  mix: [1225, 24],
  stems: [1225, 184],
};
export function step(kind: Stage, after: Stage[] = []): Step {
  const [x, y] = positions[kind];
  return {
    kind,
    after,
    when:
      kind === "effects" ? "effects" : kind === "speech" ? "speech" : "always",
    x,
    y,
  };
}
export function template(name = "full"): Flow {
  if (!["full", "effects", "dialogue"].includes(name))
    throw Error("Choose full, dialogue or effects.");
  const nodes = [step("input")];
  const branches: Stage[] = [];
  if (name !== "effects") {
    nodes.push(
      step("characters", ["input"]),
      step("cast", ["characters"]),
      step("speech", ["cast"]),
    );
    branches.push("speech");
  }
  if (name !== "dialogue") {
    nodes.push(step("effects", ["input"]));
    branches.push("effects");
  }
  nodes.push(
    step("normalize", branches),
    step("arrange", ["normalize"]),
    step("mix", ["arrange"]),
  );
  if (name === "full") nodes.push(step("stems", ["arrange"]));
  const script = [
    name !== "effects" ? "MAYA: Are we late?" : "",
    name !== "dialogue" ? "[SFX: A short station bell]" : "",
    name !== "effects" ? "DEV: Just in time." : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    version: 1,
    title:
      name === "full"
        ? "Screenplay to mix & stems"
        : name === "effects"
          ? "Effects reel"
          : "Dialogue mix",
    nodes,
    items: [{ name: "Station", script, takes: [] }],
    voices: {},
    seconds: 3,
    gap: 150,
    peak: -3,
  };
}
const int = (x: number, min: number, max: number) =>
  Number.isSafeInteger(x) && x >= min && x <= max;
const text = (v: unknown, n: number) =>
  typeof v === "string" && !!v.trim() && v.length <= n;
export function validateFlow(f: Flow): Step[] {
  if (
    f?.version !== 1 ||
    !text(f.title, 80) ||
    !Array.isArray(f.nodes) ||
    !Array.isArray(f.items) ||
    !int(f.items.length, 1, 32) ||
    !int(f.nodes.length, 1, kinds.length)
  )
    throw Error("Use a named v1 workflow with 1–32 inputs.");
  if (
    !int(f.seconds, 1, 30) ||
    !int(f.peak, -24, 0) ||
    !int(f.gap, 0, 5000) ||
    !f.voices ||
    typeof f.voices !== "object" ||
    Array.isArray(f.voices) ||
    !Object.values(f.voices).every((id) => int(id, 1, Number.MAX_SAFE_INTEGER))
  )
    throw Error("Invalid voice IDs, peak, gap or SFX length.");
  for (const item of f.items)
    if (
      !text(item?.name, 80) ||
      !text(item.script, 60000) ||
      !Array.isArray(item.takes) ||
      item.takes.length > 128 ||
      !item.takes.every((n) => int(n, 0, Number.MAX_SAFE_INTEGER))
    )
      throw Error("Check input names, screenplays and take IDs.");
  const nodes = new Map(f.nodes.map((n) => [n.kind, n]));
  if (nodes.size !== f.nodes.length || !nodes.has("input"))
    throw Error("Use one input and at most one of each node.");
  const ordered: Step[] = [],
    visiting = new Set<Stage>(),
    ancestors = new Map<Stage, Set<Stage>>();
  function visit(k: Stage): Set<Stage> {
    const n = nodes.get(k);
    if (
      !n ||
      !kinds.includes(k) ||
      !Array.isArray(n.after) ||
      new Set(n.after).size !== n.after.length ||
      typeof n.when !== "string" ||
      !Object.hasOwn(conditions, n.when) ||
      !int(n.x, 0, 1420) ||
      !int(n.y, 0, 480)
    )
      throw Error(`Invalid or missing node: ${k}`);
    if (visiting.has(k)) throw Error(`Dependency cycle at ${stages[k]}.`);
    if (ancestors.has(k)) return ancestors.get(k)!;
    visiting.add(k);
    const deps = new Set(n.after);
    for (const d of n.after) for (const a of visit(d)) deps.add(a);
    visiting.delete(k);
    const required: Partial<Record<Stage, Stage[]>> = {
      input: [],
      characters: ["input"],
      cast: ["characters"],
      speech: ["cast"],
      effects: ["input"],
      normalize: ["speech", "effects"].filter((s) =>
        nodes.has(s as Stage),
      ) as Stage[],
      arrange: (["speech", "effects", "normalize"] as Stage[]).filter((s) =>
        nodes.has(s),
      ),
      mix: ["arrange"],
      stems: ["arrange"],
    };
    for (const parent of required[k] ?? [])
      if (!deps.has(parent))
        throw Error(`${stages[k]} must depend on ${stages[parent]}.`);
    if (k === "input" && (n.after.length || n.when !== "always"))
      throw Error("Input must run first and unconditionally.");
    if (k !== "input" && !deps.has("input"))
      throw Error(`Connect ${stages[k]} to the input.`);
    ancestors.set(k, deps);
    ordered.push(n);
    return deps;
  }
  for (const k of nodes.keys()) visit(k);
  if (
    (nodes.has("normalize") || nodes.has("arrange")) &&
    !nodes.has("speech") &&
    !nodes.has("effects")
  )
    throw Error("Add dialogue or SFX before arranging audio.");
  return ordered;
}
export function enabled(n: Step, speakers: number, effects: boolean) {
  return (
    n.when === "always" ||
    (n.when === "effects" && effects) ||
    (n.when === "speech" && speakers > 0) ||
    (n.when === "multiple" && speakers > 1)
  );
}
export function nextStep(order: Step[], cp: Checkpoint) {
  return order.find(
    (n) => !cp.done.includes(n.kind) && !cp.skipped.includes(n.kind),
  );
}
export function fromAgent(a: {
  title: string;
  definition?: string;
  template?: string;
  screenplay?: string;
  cast?: Record<string, number>;
  takes?: number[];
}) {
  const f: Flow = a.definition
    ? JSON.parse(a.definition)
    : template(a.template);
  f.title = a.title;
  if (!a.definition) {
    f.voices = a.cast ?? {};
    f.items[0] = {
      name: a.title,
      script: a.screenplay ?? f.items[0].script,
      takes: a.takes ?? [],
    };
  }
  validateFlow(f);
  return f;
}
