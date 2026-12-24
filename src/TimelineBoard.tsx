import { memo, useEffect, useRef, useState, type PointerEvent } from "react";
import { Film, Captions, Flag } from "lucide-react";
import {
  clamp,
  clock,
  duration,
  end,
  fade,
  fades,
  maxTime,
  snap,
  trim,
  type Clip,
  type Timeline,
  type Sources,
  type Track,
} from "./timeline";

const labelWidth = 156;
const peaks = new WeakMap<AudioBuffer, Float32Array>();
function waveform(b: AudioBuffer) {
  let data = peaks.get(b);
  if (!data) {
    data = new Float32Array(Math.ceil(b.length / 128));
    for (let ch = 0; ch < b.numberOfChannels; ch++) {
      const samples = b.getChannelData(ch);
      for (let i = 0; i < samples.length; i++)
        data[i >> 7] = Math.max(data[i >> 7], Math.abs(samples[i]));
    }
    peaks.set(b, data);
  }
  return data;
}
const Wave = memo(function Wave({
  buffer,
  clip: c,
  width,
}: {
  buffer?: AudioBuffer;
  clip: Clip;
  width: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!buffer || !ref.current) return;
    const el = ref.current;
    el.width = clamp(Math.ceil(width * 1.5), 2, 8000);
    el.height = 62;
    const ctx = el.getContext("2d")!,
      data = waveform(buffer);
    const unit = buffer.sampleRate / 128000;
    ctx.fillStyle = "#ffffffb8";
    for (let x = 0; x < el.width; x += 2) {
      const left = Math.floor((c.offset + (x * c.length) / el.width) * unit);
      const right = Math.min(
        data.length,
        Math.ceil((c.offset + ((x + 2) * c.length) / el.width) * unit),
      );
      let y = 0;
      for (let j = left; j < right; j++) y = Math.max(y, data[j]);
      ctx.fillRect(x, 31 - y * 30, 1.7, Math.max(1, 60 * y));
    }
  }, [buffer, c.offset, c.length, width]);
  return <canvas ref={ref} aria-hidden="true" />;
});
type Props = {
  doc: Timeline;
  buffers: Sources;
  ms: number;
  zoom: number;
  magnet: boolean;
  playing: boolean;
  selected: string;
  track: string;
  seek: (at: number) => void;
  choose: (track: string, id: string) => void;
  edit: (t: Timeline) => void;
  changeTrack: (tr: Track) => void;
  caption: (id: string) => void;
  pause: () => void;
};
type Action = "move" | "in" | "out" | "fade in" | "fade out";
export function TimelineBoard({
  doc,
  buffers,
  ms,
  zoom,
  magnet,
  playing,
  selected,
  track,
  seek,
  choose,
  edit,
  changeTrack,
  caption,
  pause,
}: Props) {
  const scroll = useRef<HTMLDivElement>(null);
  const [ghost, drag] = useState<Clip>();
  const [panning, pan] = useState(false);
  const px = zoom / 1000;
  const width = Math.max(
    820,
    Math.ceil(
      Math.min(
        maxTime,
        Math.max(duration(doc), ...doc.markers.map((m) => m.at), ms) + 10000,
      ) * px,
    ),
  );
  const tick = zoom >= 95 ? 1 : zoom >= 42 ? 2 : zoom >= 16 ? 5 : 10;
  const at = (x: number) =>
    clamp(
      Math.round(
        (x -
          scroll.current!.getBoundingClientRect().left +
          scroll.current!.scrollLeft -
          labelWidth) /
          px,
      ),
      0,
      maxTime,
    );
  useEffect(() => {
    const el = scroll.current!;
    if (
      ms * px - el.scrollLeft > el.clientWidth - labelWidth - 16 ||
      ms * px < el.scrollLeft
    )
      el.scrollLeft =
        ms * px - (playing ? 35 : (el.clientWidth - labelWidth) / 2);
  }, [playing, ms, px]);
  function place(c: Clip) {
    edit({
      ...doc,
      clips: doc.clips.map((old) => (old.id === c.id ? c : old)),
    });
    choose(c.track, c.id);
  }
  function begin(e: PointerEvent<HTMLButtonElement>, c: Clip, action: Action) {
    if (e.button !== 0 || !e.isPrimary || e.altKey) return;
    pause();
    choose(c.track, c.id);
    const el = e.currentTarget,
      viewport = scroll.current!,
      x = e.clientX + viewport.scrollLeft;
    const targets = [
      ms,
      ...doc.markers.map((m) => m.at),
      ...doc.clips.filter((o) => o !== c).flatMap((o) => [o.start, end(o)]),
    ];
    const align = (t: number) =>
      magnet ? snap(t, targets, zoom) : Math.round(t);
    const [fi, fo] = fades(c);
    const length = Math.round((buffers.get(c.asset)?.duration || 0) * 1000);
    let next: Clip | undefined;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (ev) => {
      const box = viewport.getBoundingClientRect();
      if (ev.clientX > box.right - 18) viewport.scrollLeft += 15;
      if (ev.clientX < box.left + labelWidth) viewport.scrollLeft -= 15;
      const dx = (ev.clientX + viewport.scrollLeft - x) / px;
      if (
        !next &&
        Math.abs(dx * px) < 3 &&
        Math.abs(ev.clientY - e.clientY) < 4
      )
        return;
      if (action === "move") {
        const lane = document
          .elementFromPoint(ev.clientX, ev.clientY)
          ?.closest<HTMLElement>("[data-lane]")?.dataset.lane;
        const raw = c.start + dx;
        let start = align(raw);
        if (magnet) {
          const right = targets.find(
            (t) => Math.abs(t - raw - c.length) * px <= 6,
          );
          if (right !== undefined && !targets.includes(start))
            start = right - c.length;
        }
        next = {
          ...c,
          start: clamp(start, 0, maxTime - c.length),
          track: lane || c.track,
        };
      } else if (action === "in")
        next = trim(c, align(c.start + dx), end(c), length);
      else if (action === "out")
        next = trim(c, c.start, align(end(c) + dx), length);
      else
        next =
          action === "fade in"
            ? fade(c, Math.round(fi + dx), fo)
            : fade(c, fi, Math.round(fo - dx));
      drag(next);
    };
    const finish = () => {
      el.onpointermove = el.onpointerup = el.onlostpointercapture = null;
      drag(undefined);
    };
    el.onlostpointercapture = finish;
    el.onpointerup = () => {
      finish();
      if (next) place(next);
    };
  }
  function handle(c: Clip, a: Action) {
    const name = `${a} · ${c.name}`;
    return (
      <button
        className={"drag-" + a.replace(" ", "-")}
        title={name}
        aria-label={a === "move" ? `${name} · use arrow keys to move` : name}
        onPointerDown={(e) => begin(e, c, a)}
        onKeyDown={(e) => {
          if (!e.key.startsWith("Arrow")) return;
          e.preventDefault();
          const delta =
            (e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1) *
            (e.shiftKey ? 1 : 100);
          const [fi, fo] = fades(c),
            length = Math.round(buffers.get(c.asset)!.duration * 1000);
          if (a === "move") {
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              const lane =
                doc.tracks.findIndex((t) => t.id === c.track) +
                Math.sign(delta);
              if (doc.tracks[lane]) place({ ...c, track: doc.tracks[lane].id });
            } else
              place({
                ...c,
                start: clamp(c.start + delta, 0, maxTime - c.length),
              });
          } else if (a === "in" || a === "out")
            place(
              trim(
                c,
                c.start + (a === "in" ? delta : 0),
                end(c) + (a === "out" ? delta : 0),
                length,
              ),
            );
          else
            place(
              a === "fade in"
                ? fade(c, fi + delta, fo)
                : fade(c, fi, fo - delta),
            );
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (e.detail === 0) choose(c.track, c.id);
        }}
      />
    );
  }
  function block(c: Clip, preview = false) {
    const w = c.length * px;
    const [fi, fo] = fades(c);
    return (
      <div
        key={c.id + (preview ? "-preview" : "")}
        className={`ed-clip ${selected === c.id ? "chosen" : ""} ${preview ? "ghost" : ghost?.id === c.id ? "moving" : ""}`}
        style={{ left: c.start * px, width: Math.max(6, w) }}
      >
        <span>{c.name}</span>
        <Wave clip={c} width={w} buffer={buffers.get(c.asset)} />
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polyline
            fill="none"
            stroke="white"
            strokeWidth="1.3"
            vectorEffect="non-scaling-stroke"
            points={
              (c.env.length ? c.env : [{ at: 0, value: 1 }])
                .map((p) => `${(p.at / c.length) * 100},${98 - p.value * 94}`)
                .join(" ") + ` 100,${98 - (c.env.at(-1)?.value ?? 1) * 94}`
            }
          />
        </svg>
        {!preview && (
          <>
            {handle(c, "move")}
            {w > 24 && (
              <>
                {handle(c, "in")}
                {handle(c, "out")}
              </>
            )}
            {w > 38 && (
              <>
                <div style={{ left: Math.min(w - 11, fi * px) }}>
                  {handle(c, "fade in")}
                </div>
                <div style={{ right: Math.min(w - 11, fo * px) }}>
                  {handle(c, "fade out")}
                </div>
              </>
            )}
          </>
        )}
      </div>
    );
  }
  return (
    <div
      className="ed-scroll"
      ref={scroll}
      onPointerDown={(e) => {
        if (e.button !== 1 && !(e.button === 0 && e.altKey)) return;
        e.preventDefault();
        const el = e.currentTarget,
          start = el.scrollLeft;
        el.setPointerCapture(e.pointerId);
        pan(true);
        el.onpointermove = (ev) => {
          el.scrollLeft = start + e.clientX - ev.clientX;
        };
        el.onlostpointercapture = () => {
          el.onpointermove = null;
          pan(false);
        };
      }}
    >
      <div
        className="ed-grid"
        style={{
          width: width + labelWidth,
          cursor: panning ? "grabbing" : undefined,
        }}
      >
        <div className="ed-row ruler">
          <div className="ed-head">TIMELINE</div>
          <div className="ed-lane" onClick={(e) => seek(at(e.clientX))}>
            {Array.from({ length: Math.ceil(width / zoom / tick) }, (_, i) => (
              <span key={i} style={{ left: i * zoom * tick }}>
                {clock(i * tick * 1000).slice(0, 5)}
              </span>
            ))}
            {doc.markers.map((m) => (
              <button
                key={m.id}
                title={m.name}
                style={{ left: m.at * px }}
                onClick={(e) => {
                  e.stopPropagation();
                  seek(m.at);
                }}
              >
                <Flag />
                {m.name}
              </button>
            ))}
          </div>
        </div>
        <div className="ed-row reference">
          <div className="ed-head">
            <Film />
            Reference
          </div>
          <div className="ed-lane" onClick={(e) => seek(at(e.clientX))}>
            {doc.video && (
              <span style={{ width: doc.video.duration * px }}>
                {doc.video.name}
              </span>
            )}
          </div>
        </div>
        {doc.tracks.map((tr, i) => (
          <div
            key={tr.id}
            data-lane={tr.id}
            className={`ed-row tone${i % 6} ${tr.id === track ? "active" : ""}`}
          >
            <div className="ed-head">
              <button title={tr.name} onClick={() => choose(tr.id, "")}>
                {tr.name || `Track ${i + 1}`}
              </button>
              <button
                aria-label={`Mute ${tr.name}`}
                aria-pressed={tr.mute}
                onClick={() => changeTrack({ ...tr, mute: !tr.mute })}
              >
                M
              </button>
              <button
                aria-label={`Solo ${tr.name}`}
                aria-pressed={tr.solo}
                onClick={() => changeTrack({ ...tr, solo: !tr.solo })}
              >
                S
              </button>
            </div>
            <div
              className="ed-lane"
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  choose(tr.id, "");
                  seek(at(e.clientX));
                }
              }}
            >
              {doc.clips.filter((c) => c.track === tr.id).map((c) => block(c))}
              {ghost?.track === tr.id && block(ghost, true)}
              {[tr.levels, tr.pans].map(
                (pts, j) =>
                  pts.length > 0 && (
                    <svg
                      className="ed-curve"
                      key={j}
                      width={width}
                      height={64}
                      aria-hidden="true"
                    >
                      <polyline
                        stroke={j ? "#ffaf59" : "#72efcf"}
                        strokeWidth="1.7"
                        fill="none"
                        points={[
                          { at: 0, value: j ? tr.pan : tr.volume },
                          ...pts,
                          { at: width / px, value: pts.at(-1)!.value },
                        ]
                          .map(
                            (p) =>
                              `${p.at * px},${60 - (p.value + (j ? 100 : 0)) * 0.28}`,
                          )
                          .join(" ")}
                      />
                    </svg>
                  ),
              )}
            </div>
          </div>
        ))}
        <div className="ed-row subtitles">
          <div className="ed-head">
            <Captions />
            Subtitles
          </div>
          <div className="ed-lane">
            {doc.captions.map((c) => (
              <button
                key={c.id}
                title={c.text}
                style={{
                  left: c.start * px,
                  width: Math.max(6, (c.end - c.start) * px),
                }}
                onClick={() => {
                  seek(c.start);
                  caption(c.id);
                }}
              >
                {c.text}
              </button>
            ))}
          </div>
        </div>
        <div className="ed-needle" style={{ left: labelWidth + ms * px }} />
      </div>
    </div>
  );
}
