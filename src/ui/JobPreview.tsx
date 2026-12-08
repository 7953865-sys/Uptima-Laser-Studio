// Job preview with a timeline: scrub or play the job in cut order, with
// travel moves, the head position and elapsed / remaining time. Segment times
// come from the engine (same estimate as the job total).
//
// Drawing is layered so long raster jobs stay smooth: a base canvas (bed +
// the whole job, faint) is drawn once; a "done" canvas gets segments added as
// time moves forward (redrawn from the start only when scrubbing back); the
// visible canvas composites both and adds the head marker.
import { findLayer, fullName } from "../lib/subLayers";
import { PopSelect } from "./fields";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Doc, Machine, Output } from "../lib/types";
import { themeColor, useThemeSeq } from "../lib/themes";
import { fmtTime } from "./LaserPanel";

const SPEEDS: [number, string][] = [[0, "Auto"], [1, "1×"], [10, "10×"], [50, "50×"], [200, "200×"]];

/** Index of the first segment that ends after time t (binary search on the time column). */
function segAt(segs: number[][], t: number) {
  let lo = 0, hi = segs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if ((segs[m][6] ?? 0) < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export function JobPreview({ out, machine, doc }: { out: Output; machine: Machine; doc: Doc }) {
  const segs = out.preview;
  const themeSeq = useThemeSeq(); // redraw in the new colors
  const total = segs.length ? segs[segs.length - 1][6] ?? out.stats.timeS : 0;
  const [t, setT] = useState(total);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(0);
  const [showTravel, setShowTravel] = useState(true);
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const base = useRef<HTMLCanvasElement | null>(null);
  const done = useRef<HTMLCanvasElement | null>(null);
  const doneIdx = useRef(0);
  const geo = useRef({ s: 1, ox: 0, oy: 0, w: 0, h: 0, dpr: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const colors = useMemo(() => out.layerIds.map((id) => findLayer(doc.layers, id)?.color ?? "#fff"), [out, doc.layers]);

  // new job → show it finished
  useEffect(() => {
    setT(total);
    setPlaying(false);
  }, [out]);

  // follow the panel size
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const seg = (ctx: CanvasRenderingContext2D, p: number[], f = 1) => {
    const { s, ox, oy } = geo.current;
    ctx.moveTo(ox + p[0] * s, oy + p[1] * s);
    ctx.lineTo(ox + (p[0] + (p[2] - p[0]) * f) * s, oy + (p[1] + (p[3] - p[1]) * f) * s);
  };

  /** Draw segments [from, to) onto ctx: burns in layer colors, travel dashed. */
  const drawRange = (ctx: CanvasRenderingContext2D, from: number, to: number, faint: boolean) => {
    ctx.lineWidth = 1;
    if (showTravel || faint) {
      ctx.strokeStyle = faint ? "rgba(54,209,255,0.10)" : "rgba(54,209,255,0.45)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (let i = from; i < to; i++) if (segs[i][4] < 0) seg(ctx, segs[i]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    let si = -1;
    ctx.beginPath();
    for (let i = from; i < to; i++) {
      const p = segs[i];
      if (p[4] <= 0) continue;
      if (p[5] !== si) {
        ctx.stroke();
        si = p[5];
        ctx.strokeStyle = colors[si] ?? "#fff";
        ctx.globalAlpha = faint ? 0.13 : 1;
        ctx.beginPath();
      }
      seg(ctx, p);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  // (re)build the base and reset "done" when the job, size or options change
  useEffect(() => {
    const c = cv.current;
    if (!c || !size.w || !size.h) return;
    const dpr = devicePixelRatio;
    const s = Math.min((size.w - 30) / machine.bedW, (size.h - 30) / machine.bedH);
    geo.current = { s, ox: (size.w - machine.bedW * s) / 2, oy: (size.h - machine.bedH * s) / 2, w: size.w, h: size.h, dpr };
    base.current ??= document.createElement("canvas");
    done.current ??= document.createElement("canvas");
    for (const el of [c, base.current, done.current]) {
      el.width = size.w * dpr;
      el.height = size.h * dpr;
    }
    c.style.width = `${size.w}px`;
    c.style.height = `${size.h}px`;
    const b = base.current!.getContext("2d")!;
    b.setTransform(dpr, 0, 0, dpr, 0, 0);
    b.fillStyle = themeColor("canvas-bg");
    b.fillRect(0, 0, size.w, size.h);
    b.fillStyle = themeColor("bed");
    b.fillRect(geo.current.ox, geo.current.oy, machine.bedW * s, machine.bedH * s);
    drawRange(b, 0, segs.length, true);
    const d = done.current!.getContext("2d")!;
    d.setTransform(dpr, 0, 0, dpr, 0, 0);
    d.clearRect(0, 0, size.w, size.h);
    doneIdx.current = 0;
    paint(t);
  }, [out, size, machine, showTravel, colors, themeSeq]);

  /** Bring the "done" layer up to time t and composite. */
  const paint = (time: number) => {
    const c = cv.current, b = base.current, d = done.current;
    if (!c || !b || !d) return;
    const { dpr, w, h } = geo.current;
    const idx = segAt(segs, time); // segments before idx are finished; idx is in progress
    const dctx = d.getContext("2d")!;
    if (idx < doneIdx.current) {
      dctx.clearRect(0, 0, w, h);
      doneIdx.current = 0;
    }
    if (idx > doneIdx.current) {
      drawRange(dctx, doneIdx.current, idx, false);
      doneIdx.current = idx;
    }
    const ctx = c.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(b, 0, 0);
    ctx.drawImage(d, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // the move in progress, part-drawn, and the head
    const cur = segs[Math.min(idx, segs.length - 1)];
    if (!cur) return;
    const t0 = idx > 0 ? segs[idx - 1][6] : 0;
    const f = idx >= segs.length ? 1 : Math.min(1, Math.max(0, (time - t0) / Math.max(1e-9, cur[6] - t0)));
    if (cur[4] > 0 && idx < segs.length) {
      ctx.strokeStyle = colors[cur[5]] ?? "#fff";
      ctx.lineWidth = 1;
      ctx.beginPath();
      seg(ctx, cur, f);
      ctx.stroke();
    }
    const { s, ox, oy } = geo.current;
    const hx = ox + (cur[0] + (cur[2] - cur[0]) * f) * s, hy = oy + (cur[1] + (cur[3] - cur[1]) * f) * s;
    ctx.strokeStyle = themeColor("canvas-ink");
    ctx.fillStyle = cur[4] > 0 && f < 1 ? "#ff5a2a" : "rgba(255,255,255,0.25)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(hx, hy, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  useEffect(() => paint(t), [t]);

  // playback
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const rate = speed || Math.max(1, total / 20); // Auto: the whole job in about 20 s
    const step = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setT((v) => {
        const n = v + dt * rate;
        if (n >= total) {
          setPlaying(false);
          return total;
        }
        return n;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, total]);

  const idx = Math.min(segAt(segs, t), segs.length - 1);
  const layerName = idx >= 0 && segs[idx] ? fullName(doc.layers, out.layerIds[segs[idx][5]]) : undefined;
  const pct = total > 0 ? Math.round((t / total) * 100) : 100;
  return (
    <div className="job-preview">
      <div className="job-preview-canvas" ref={wrap}>
        <canvas ref={cv} />
      </div>
      <div className="timeline">
        <button
          className="btn small"
          disabled={!total}
          onClick={() => {
            if (!playing && t >= total) setT(0);
            setPlaying(!playing);
          }}
          title={playing ? "Pause" : "Play the job in cut order"}
        >
          {playing ? "❚❚" : "▶"}
        </button>
        <input
          type="range"
          className="grow"
          min={0}
          max={total || 1}
          step={total / 2000 || 0.01}
          value={t}
          onChange={(e) => {
            setPlaying(false);
            setT(Number(e.target.value));
          }}
        />
        <PopSelect className="auto" value={String(speed)} onChange={(v) => setSpeed(Number(v))} hint="Playback speed" options={SPEEDS.map(([v, l]) => ({ value: String(v), label: l }))} />
        <label className="toggle" title="Show laser-off travel moves">
          <input type="checkbox" checked={showTravel} onChange={(e) => setShowTravel(e.target.checked)} /> Travel
        </label>
      </div>
      <div className="timeline-info">
        <b>{fmtTime(t)}</b> of {fmtTime(total)} · {pct}% · {fmtTime(Math.max(0, total - t))} left{layerName ? ` · ${layerName}` : ""}
      </div>
    </div>
  );
}
