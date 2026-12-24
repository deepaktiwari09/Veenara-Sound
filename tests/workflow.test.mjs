import test from "node:test";
import assert from "node:assert/strict";
import {
  template,
  fromAgent,
  validateFlow,
  enabled,
  nextStep,
  empty,
} from "../src/workflow.ts";

test("order follows edges, not node positions or JSON order", () => {
  const f = template();
  f.nodes.reverse();
  const ordered = validateFlow(f).map((n) => n.kind);
  for (const [a, b] of [
    ["input", "cast"],
    ["cast", "speech"],
    ["effects", "normalize"],
    ["speech", "normalize"],
    ["arrange", "mix"],
    ["arrange", "stems"],
  ])
    assert.ok(ordered.indexOf(a) < ordered.indexOf(b));
});
test("cycles, missing inputs and early exports are rejected before execution", () => {
  for (const [node, after, error] of [
    ["characters", ["cast"], /cycle/],
    ["speech", ["input"], /Assign voices/],
    ["mix", ["speech"], /Arrange timeline/],
    ["effects", ["missing"], /missing/],
  ]) {
    const f = template();
    f.nodes.find((n) => n.kind === node).after = after;
    assert.throws(() => validateFlow(f), error);
  }
});
test("resume settles skipped branches without repeating completed cues", () => {
  const f = template();
  const order = validateFlow(f);
  const cp = empty();
  for (const n of order) {
    if (n.kind === "normalize") break;
    if (enabled(n, 2, false)) cp.done.push(n.kind);
    else cp.skipped.push(n.kind);
  }
  assert.deepEqual(cp.skipped, ["effects"]);
  assert.equal(
    nextStep(order, JSON.parse(JSON.stringify(cp))).kind,
    "normalize",
  );
  assert.equal(enabled({ ...order[0], when: "multiple" }, 1, true), false);
});
test("agent drafts and imported graphs share validation and exclude unknown node types", () => {
  const f = fromAgent({ title: "Episode", template: "effects", takes: [4] });
  assert.equal(f.items[0].takes[0], 4);
  assert.equal(
    f.nodes.some((n) => n.kind === "speech"),
    false,
  );
  f.nodes.push({ kind: "shell", after: ["input"], x: 0, y: 0, when: "always" });
  assert.throws(
    () => fromAgent({ title: "Imported", definition: JSON.stringify(f) }),
    /Invalid/,
  );
});
