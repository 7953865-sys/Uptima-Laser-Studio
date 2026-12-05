// Print & Cut: two registration marks are printed with the artwork; on the
// laser you jog to each printed mark. The pair of (design, measured) points
// fixes a move + rotation (+ an optional uniform scale, for printers that
// shrink a little), which is then applied to the cut lines.
// Pure functions only, so they can be tested in node.
import type { Pt } from "./types";

export interface Similarity {
  /** p' = s·R(θ)·(p − a) + b */
  a: Pt;
  b: Pt;
  angle: number; // radians
  scale: number;
}

/**
 * The move / turn (/ scale) that takes design marks (d1, d2) to where they
 * were found on the bed (m1, m2). With `allowScale` false the scale is fixed
 * at 1 and the error is split evenly between the two marks.
 */
export function fitTwoPoints(d1: Pt, d2: Pt, m1: Pt, m2: Pt, allowScale = false): Similarity {
  const dv = { x: d2.x - d1.x, y: d2.y - d1.y };
  const mv = { x: m2.x - m1.x, y: m2.y - m1.y };
  const angle = Math.atan2(mv.y, mv.x) - Math.atan2(dv.y, dv.x);
  const ld = Math.hypot(dv.x, dv.y), lm = Math.hypot(mv.x, mv.y);
  const scale = allowScale && ld > 1e-9 ? lm / ld : 1;
  // pin the midpoints together so any length mismatch is shared by both marks
  const a = { x: (d1.x + d2.x) / 2, y: (d1.y + d2.y) / 2 };
  const b = { x: (m1.x + m2.x) / 2, y: (m1.y + m2.y) / 2 };
  return { a, b, angle, scale };
}

export function apply(t: Similarity, p: Pt): Pt {
  const c = Math.cos(t.angle) * t.scale, s = Math.sin(t.angle) * t.scale;
  const x = p.x - t.a.x, y = p.y - t.a.y;
  return { x: t.b.x + x * c - y * s, y: t.b.y + x * s + y * c };
}

/** How far apart the printed marks measured versus designed (mm; + = print is bigger). */
export function lengthError(d1: Pt, d2: Pt, m1: Pt, m2: Pt): number {
  return Math.hypot(m2.x - m1.x, m2.y - m1.y) - Math.hypot(d2.x - d1.x, d2.y - d1.y);
}

/** A registration mark: a cross in a circle, centered on (x, y). */
export function markPaths(x: number, y: number, size = 6) {
  const r = size / 2;
  const circle = Array.from({ length: 48 }, (_, i) => {
    const t = (i / 48) * Math.PI * 2;
    return { x: x + r * 0.7 * Math.cos(t), y: y + r * 0.7 * Math.sin(t) };
  });
  return [
    { closed: false, pts: [{ x: x - r, y }, { x: x + r, y }] },
    { closed: false, pts: [{ x, y: y - r }, { x, y: y + r }] },
    { closed: true, pts: circle },
  ];
}
