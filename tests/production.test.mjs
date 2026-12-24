import test from "node:test";
import assert from "node:assert/strict";
import {
  assign,
  create,
  line,
  move,
  prose,
  validate,
} from "../src/production.ts";

test("Markdown prose preserves paragraph order, Unicode titles and soft wraps", () => {
  const parts = prose(
    "\uFEFF# Opening\r\nFirst line\r\ncontinued.\r\n\r\nSecond paragraph.\r\n## शाम\r\nअंत।",
    "audiobook",
    "book",
  );
  assert.deepEqual(
    parts.map((c) => c.name),
    ["Opening", "शाम"],
  );
  assert.deepEqual(
    parts[0].lines.map((l) => l.text),
    ["First line continued.", "Second paragraph."],
  );
  assert.equal(parts[1].lines[0].text, "अंत।");
  assert.throws(
    () => prose("# Part 1\n# Part 2\nHello", "audiobook", "test"),
    /heading/,
  );
});
test("changing a cast voice invalidates only that speaker's chapters, never effects", () => {
  const doc = create("animation");
  doc.chapters = prose("# First\nHi.\n# Second\nBye.", "animation", "scene");
  doc.chapters[0].lines.push(line("", "Door", true));
  doc.chapters[1].lines[0].speaker = "Actor B";
  for (const c of doc.chapters) {
    c.stale = false;
    for (const l of c.lines) l.take = 10;
  }
  const next = assign(doc, " actor a ", 7);
  assert.deepEqual(
    next.chapters.map((c) => c.stale),
    [true, false],
  );
  assert.deepEqual(
    next.chapters.flatMap((c) => c.lines.map((l) => l.take)),
    [0, 10, 10],
  );
  assert.equal(doc.chapters[0].lines[0].take, 10);
});
test("reorder retains timeline identity and does not wrap across boundaries", () => {
  const doc = create("audiobook");
  doc.chapters = prose("# Intro\nA\n# End\nB", "audiobook", "test");
  doc.chapters[1].timeline = "edited";
  const ordered = move(doc.chapters, 1, -1);
  assert.equal(ordered[0].timeline, "edited");
  assert.equal(move(ordered, 0, -1), ordered);
  assert.equal(doc.chapters[0].name, "Intro");
  assert.throws(() => validate({ ...doc, gap: -1 }), /gap/);
});
