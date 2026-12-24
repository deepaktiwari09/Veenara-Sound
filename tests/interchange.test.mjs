import test from "node:test";
import assert from "node:assert/strict";
import { timeline, clip, uid } from "../src/timeline.ts";
import { project, copyTimeline, plugin, profile } from "../src/interchange.ts";

function fixture() {
  const t = timeline();
  const source = uid();
  t.clips = [
    clip(t.tracks[0].id, source, "Opening", 0, 1000),
    clip(t.tracks[1].id, source, "Repeat", 1500, 1000),
  ];
  t.video = {
    name: "Picture",
    type: "video/mp4",
    duration: 3000,
    asset: uid(),
  };
  return { version: 1, timeline: t };
}
test("interchange remaps project and media IDs but preserves shared sources and timing", () => {
  const t = project(JSON.parse(JSON.stringify(fixture())));
  const { doc, assets } = copyTimeline(t);
  assert.notEqual(doc.id, t.id);
  assert.equal(assets.size, 2);
  assert.notEqual(doc.video.asset, t.video.asset);
  assert.notEqual(doc.clips[0].asset, t.clips[0].asset);
  assert.equal(doc.clips[0].asset, doc.clips[1].asset);
  assert.equal(doc.clips[1].start, 1500);
  assert.equal(doc.clips[1].track, doc.tracks[1].id);
});
test("rejects dangling tracks, duplicate IDs, invalid automation and overlong clips", () => {
  for (const change of [
    (t) => (t.clips[0].track = uid()),
    (t) => (t.tracks[1].id = t.tracks[0].id),
    (t) =>
      (t.tracks[0].levels = [
        { at: 50, value: 10 },
        { at: 25, value: 60 },
      ]),
    (t) => (t.clips[0].start = 299999),
    (t) => (t.clips[0].asset = "../bad"),
  ]) {
    const row = fixture();
    change(row.timeline);
    assert.throws(() => project(row));
  }
});
test("connector manifests are data-only and constrained to local services", () => {
  const p = profile("comfy");
  assert.deepEqual(plugin({ ...p, command: "arbitrary" }), p);
  for (const endpoint of [
    "https://example.com",
    "http://127.0.0.1@localhost",
    "http://user:pw@127.0.0.1",
    "http://127.0.0.1/?key=test",
  ])
    assert.throws(() => plugin({ ...p, endpoint }));
  assert.throws(() => plugin({ ...p, driver: "constructor" }));
});
