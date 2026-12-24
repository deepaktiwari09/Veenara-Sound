import test from "node:test";
import assert from "node:assert/strict";
import {
  captions,
  clip,
  crossfade,
  end,
  fade,
  split,
  trim,
  valueAt,
  wav,
} from "../src/timeline.ts";

test("splitting inside a fade preserves source offsets and the gain envelope", () => {
  const source = fade(clip("voice", "take", "Line", 700, 4000), 500, 1000);
  for (const at of [850, 1900, 4200]) {
    const [left, right] = split(source, at);
    assert.equal(end(left), right.start);
    assert.equal(end(right), end(source));
    assert.equal(right.offset, at - source.start);
    for (let ms = source.start; ms < end(source); ms += 5) {
      const part = ms < at ? left : right;
      const before = valueAt(source.env, ms - source.start, 1);
      const after = valueAt(part.env, ms - part.start, 1);
      assert.ok(Math.abs(after - before) < 1e-6);
    }
  }
});

test("trim can recover the source; overlapping linear fades sum to unity", () => {
  const a = clip("sfx", "door", "Door", 500, 3000);
  const cut = trim(a, 650, 1900, 3000);
  assert.equal(cut.offset, 150);
  assert.deepEqual(trim(cut, 0, 8000, 3000), a);
  const [l, r] = crossfade(cut, clip("sfx", "other", "Other", 2000, 800), 250);
  assert.equal(end(l) - r.start, 250);
  for (let t = r.start; t <= end(l); t += 10) {
    const gain =
      valueAt(l.env, t - l.start, 1) + valueAt(r.env, t - r.start, 1);
    assert.ok(Math.abs(gain - 1) < 1e-6);
  }
});

test("SRT and WebVTT share millisecond timing and reject invalid intervals", () => {
  const a = captions("1\r\n00:00:00,400 --> 00:00:01,500\r\nHello\r\nWorld");
  const b = captions(
    "WEBVTT\n\n00:00.400 --> 00:01.500 align:start\nHello\nWorld",
  );
  assert.equal(a[0].text, "Hello\nWorld");
  assert.equal(a[0].start, 400);
  assert.equal(b[0].end, 1500);
  assert.throws(() => captions("00:02.000 --> 00:01.500\nInvalid"));
});

test("WAV export reduces both channels together on overload", () => {
  const { bytes, peak } = wav({
    length: 2,
    getChannelData: (i) => (i ? [1, 0] : [-2, 0.5]),
  });
  const data = new DataView(bytes.buffer);
  assert.equal(peak, 2);
  assert.equal(data.getUint32(24, true), 48000);
  assert.equal(data.getUint32(40, true), 8);
  assert.deepEqual(
    [44, 46, 48, 50].map((i) => data.getInt16(i, true)),
    [-32767, 16384, 8192, 0],
  );
});
