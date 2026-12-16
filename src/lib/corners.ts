// Rounding one corner of a shape by dragging it in (the user, 2026-12-16). Shapes with settings remember the corner's
// radius (ShapeSpec.radii), so it stays a true arc when they're resized; any other outline gets the arc in its path.
import { cornerArc, cornerCuts, nodesOf, pathHasCurves, segment, type CornerCut } from "./bezier";
import { radiusCapable, shapePaths } from "./geom";
import { fromNodes } from "./actions/nodes";
import { libInfo } from "./shapeLibrary";
import type { CurveNode, Pt, VectorItem } from "./types";

export interface Corner extends Pick<CornerCut, "ux" | "uy" | "vx" | "vy" | "tanHalf"> {
  /** the outline, and the point in it (in a path: its first node, and how many nodes make the corner now) */
  pi: number;
  i: number;
  nodes: number;
  /** where the sharp corner is (or would be) */
  at: Pt;
  r: number;
  max: number;
}

/** Flatter than this is a point along a curve, not a corner. */
const MIN_TURN = (20 * Math.PI) / 180;
const turns = (tanHalf: number) => Math.PI - 2 * Math.atan(tanHalf) >= MIN_TURN;

/** A shape whose settings can hold its corners' radii. */
const holds = (it: VectorItem) => !!it.shape && radiusCapable(it.shape.type);

function find(it: VectorItem): Corner[] {
  if (it.text || it.barcode) return [];
  const out: Corner[] = [];
  if (holds(it)) {
    const s = it.shape!;
    shapePaths({ ...s, radius: 0, radii: undefined }).forEach((p, pi) => {
      if (p.nodes || (libInfo(s.type) && pi > 0)) return;
      const own: Record<number, number> = {};
      for (const [k, r] of Object.entries(s.radii ?? {})) if (k.startsWith(`${pi}:`)) own[Number(k.split(":")[1])] = r;
      const cuts = cornerCuts(p.pts, p.closed, p.closed ? s.radius : 0, own), n = p.pts.length;
      cuts.forEach((c, i) => {
        if (!c || !turns(c.tanHalf)) return;
        const room = Math.min(c.la - (cuts[(i + n - 1) % n]?.t ?? 0), c.lb - (cuts[(i + 1) % n]?.t ?? 0));
        out.push({ ...c, pi, i, nodes: 1, at: p.pts[i], r: c.t * c.tanHalf, max: room * c.tanHalf });
      });
    });
    return out;
  }
  it.paths.forEach((p, pi) => {
    const ns = nodesOf(p), n = ns.length;
    if (n < 3) return;
    if (!pathHasCurves(p)) {
      cornerCuts(p.pts, p.closed, 0).forEach((c, i) => {
        if (c && turns(c.tanHalf)) out.push({ ...c, pi, i, nodes: 1, at: p.pts[i], r: 0, max: Math.min(c.la, c.lb) * c.tanHalf });
      });
      return;
    }
    /** the straight line from node `a` to node `b`, or null */
    const line = (a: number, b: number, seg: number) => {
      if (!p.closed && (seg < 0 || seg >= n - 1)) return null;
      if (segment(ns, (seg + n) % n)) return null;
      const A = ns[(a + n) % n], B = ns[(b + n) % n], len = Math.hypot(B.x - A.x, B.y - A.y);
      return len < 1e-6 ? null : { x: (B.x - A.x) / len, y: (B.y - A.y) / len, len };
    };
    for (let i = 0; i < n; i++) {
      const before = line(i, i - 1, i - 1), after = line(i, i + 1, i);
      if (before && after) {
        const c = cornerCuts([ns[(i + n - 1) % n], ns[i], ns[(i + 1) % n]], false, 0)[1];
        if (c && turns(c.tanHalf)) out.push({ ...c, pi, i, nodes: 1, at: { x: ns[i].x, y: ns[i].y }, r: 0, max: Math.min(c.la, c.lb) * c.tanHalf });
        continue;
      }
      // an arc that rounds a corner already: between two lines it touches
      const j = (i + 1) % n, next = line(j, j + 1, j);
      if (before && next && (p.closed || i < n - 1)) { const c = arcCorner(ns[i], ns[j], before, next); if (c) out.push({ ...c, pi, i, nodes: 2 }); }
    }
  });
  return out;
}

type Line = { x: number; y: number; len: number };

/** The corner an arc from `a` to `b` rounds, if it's a circle's arc touching the line before and the one after. */
function arcCorner(a: CurveNode, b: CurveNode, u: Line, v: Line): Omit<Corner, "pi" | "i" | "nodes"> | null {
  if (!a.out || !b.in) return null;
  const cross = u.x * v.y - u.y * v.x;
  if (Math.abs(cross) < 1e-3) return null;
  // the lines run on to the corner: a - u*ta = b - v*tb
  const dx = a.x - b.x, dy = a.y - b.y;
  const ta = (dx * v.y - dy * v.x) / cross, tb = (dx * u.y - dy * u.x) / cross;
  if (ta < 1e-3 || Math.abs(ta - tb) > 0.01 * ta + 1e-3) return null;
  const tanHalf = Math.tan(Math.acos(Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y))) / 2);
  const c = { ux: u.x, uy: u.y, vx: v.x, vy: v.y, tanHalf };
  const at = { x: a.x - u.x * ta, y: a.y - u.y * ta };
  const [m, w] = cornerArc(at, c, ta), near = 0.03 * ta + 1e-3;
  if (!turns(tanHalf) || Math.hypot(m.out!.x - a.out.x, m.out!.y - a.out.y) > near || Math.hypot(w.in!.x - b.in.x, w.in!.y - b.in.y) > near) return null;
  return { ...c, at, r: ta * tanHalf, max: (ta + Math.min(u.len, v.len)) * tanHalf };
}

const found = new WeakMap<VectorItem, Corner[]>();
/** The corners of a shape between two straight lines, sharp or rounded already. */
export function cornersOf(it: VectorItem): Corner[] {
  let c = found.get(it);
  if (!c) found.set(it, (c = find(it)));
  return c;
}

/** The shape with this one corner rounded (0: sharp again). */
export function roundCorner(it: VectorItem, c: Corner, radius: number): VectorItem {
  const r = Math.max(0, Math.min(radius, c.max));
  if (holds(it)) {
    const shape = { ...it.shape!, radii: { ...it.shape!.radii, [`${c.pi}:${c.i}`]: r } };
    return { ...it, shape, paths: shapePaths(shape) };
  }
  const { shape: _s, ...rest } = it;
  const p = it.paths[c.pi], ns = nodesOf(p), n = ns.length;
  const now: CurveNode[] = r < 0.01 ? [{ x: c.at.x, y: c.at.y }] : cornerArc(c.at, c, r / c.tanHalf);
  const row = c.nodes === 2 && c.i === n - 1 ? [...ns.slice(1, -1), ...now] : [...ns.slice(0, c.i), ...now, ...ns.slice(c.i + c.nodes)];
  return { ...rest, paths: it.paths.map((q, k) => (k === c.pi ? fromNodes(row, p.closed) : q)) };
}

/** Where a corner's handle is, in mm: inside the corner, and out to the arc's center as the radius grows. `gap` = its
 *  distance from a sharp corner. */
export function handleOf(c: Corner, gap: number, r = c.r): Pt {
  const { x, y, sin } = middle(c);
  const d = Math.hypot(gap, r / sin);
  return { x: c.at.x + x * d, y: c.at.y + y * d };
}

/** The radius that puts the handle at `p`. */
export function radiusAt(c: Corner, p: Pt, gap: number): number {
  const { x, y, sin } = middle(c);
  const d = (p.x - c.at.x) * x + (p.y - c.at.y) * y;
  return d <= gap ? 0 : Math.min(c.max, Math.sqrt(d * d - gap * gap) * sin);
}

const middle = (c: Corner) => {
  const x = c.ux + c.vx, y = c.uy + c.vy, len = Math.hypot(x, y) || 1;
  return { x: x / len, y: y / len, sin: Math.sin(Math.atan(c.tanHalf)) };
};
