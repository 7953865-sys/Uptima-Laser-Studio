// Tangent circles: the circles that touch three given circles (each one from outside or round it), up to 8.
// Tools ▸ Tangent Circles: select three circles, pick from the circles shown (Shift-click for several).
import type { Item } from "./types";

export type Circle = { x: number; y: number; r: number };

/** A selected object as a circle, if it is one: a single closed outline, every point the same distance
 *  from the middle of its box (within 1.5 %). Shapes, imported circles and tangent circles all count. */
export function circleOf(it: Item): Circle | null {
  if (it.kind !== "vector" || it.text || it.barcode) return null;
  const paths = it.paths.filter((p) => p.pts.length > 2);
  if (paths.length !== 1 || !paths[0].closed) return null;
  const pts = paths[0].pts;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const q of pts) { minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
  const w = maxX - minX, h = maxY - minY;
  if (!(w > 0.01) || Math.abs(w - h) > 0.015 * Math.max(w, h)) return null;
  const c = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, r: (w + h) / 4 };
  if (pts.length < 8 || pts.some((q) => Math.abs(Math.hypot(q.x - c.x, q.y - c.y) - c.r) > 0.015 * c.r)) return null;
  return c;
}

/**
 * Every circle tangent to all three (the problem of Apollonius). For each choice of touching each circle from
 * outside (+) or enclosing it (−), the three conditions (x − xi)² + (y − yi)² = (r + si·ri)² less the first give
 * two linear equations in x, y, r: a line of solutions, which the first condition cuts in up to two points.
 */
export function tangentCircles(cs: [Circle, Circle, Circle]): Circle[] {
  const [c1] = cs;
  const out: Circle[] = [];
  const scale = Math.max(...cs.map((c) => Math.abs(c.x) + Math.abs(c.y) + c.r), 1);
  for (let m = 0; m < 8; m++) {
    const s = [m & 1 ? -1 : 1, m & 2 ? -1 : 1, m & 4 ? -1 : 1];
    // row i: 2(xi − x1)·x + 2(yi − y1)·y + 2(si·ri − s1·r1)·r = (xi² + yi² − ri²) − (x1² + y1² − r1²)
    const rows = [1, 2].map((i) => {
      const c = cs[i];
      return { v: [2 * (c.x - c1.x), 2 * (c.y - c1.y), 2 * (s[i] * c.r - s[0] * c1.r)], d: c.x * c.x + c.y * c.y - c.r * c.r - (c1.x * c1.x + c1.y * c1.y - c1.r * c1.r) };
    });
    const [u, w] = [rows[0].v, rows[1].v];
    const dir = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (Math.hypot(...dir) < 1e-12 * scale * scale) continue;
    // a point on the line: the solution nearest the origin, α·u + β·w
    const uu = dot(u, u), uw = dot(u, w), ww = dot(w, w), det = uu * ww - uw * uw;
    if (Math.abs(det) < 1e-18) continue;
    const a = (rows[0].d * ww - rows[1].d * uw) / det, b = (rows[1].d * uu - rows[0].d * uw) / det;
    const p0 = [a * u[0] + b * w[0], a * u[1] + b * w[1], a * u[2] + b * w[2]];
    // (x − x1)² + (y − y1)² − (r + s1·r1)² = 0 along p0 + t·dir
    const px = p0[0] - c1.x, py = p0[1] - c1.y, pr = p0[2] + s[0] * c1.r;
    const A = dir[0] * dir[0] + dir[1] * dir[1] - dir[2] * dir[2];
    const B = 2 * (px * dir[0] + py * dir[1] - pr * dir[2]);
    const C = px * px + py * py - pr * pr;
    const ts: number[] = [];
    if (Math.abs(A) < 1e-12 * dot(dir, dir)) { if (Math.abs(B) > 1e-12) ts.push(-C / B); }
    else {
      const disc = B * B - 4 * A * C;
      if (disc >= -1e-9 * B * B) { const q = Math.sqrt(Math.max(0, disc)); ts.push((-B + q) / (2 * A), (-B - q) / (2 * A)); }
    }
    for (const t of ts) {
      const c = { x: p0[0] + t * dir[0], y: p0[1] + t * dir[1], r: p0[2] + t * dir[2] };
      if (!(c.r > 1e-6 * scale) || !isFinite(c.x) || !isFinite(c.y)) continue;
      if (cs.some((g) => Math.abs(g.x - c.x) < 1e-6 * scale && Math.abs(g.y - c.y) < 1e-6 * scale && Math.abs(g.r - c.r) < 1e-6 * scale)) continue;
      if (!out.some((o) => Math.hypot(o.x - c.x, o.y - c.y) + Math.abs(o.r - c.r) < 1e-6 * scale)) out.push(c);
    }
  }
  return out.sort((p, q) => p.r - q.r);
}

const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Does circle `c` touch circle `g` (from outside or round it)? Within `tol` mm. */
export function touches(c: Circle, g: Circle, tol = 1e-6) {
  const d = Math.hypot(c.x - g.x, c.y - g.y);
  return Math.abs(d - (c.r + g.r)) <= tol || Math.abs(d - Math.abs(c.r - g.r)) <= tol;
}
