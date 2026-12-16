// The freehand pen: what's drawn between press and release, steadied, then fitted with curves (api.fitCurves).
import type { Path, Pt } from "./types";

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/** A stroke as drawn → an outline to fit curves to, or null for a mere click. `px` = one screen pixel in mm: the mouse
 *  moves in whole pixels, so points closer than that are only jitter. Ending near the start closes the shape
 *  (not for the eraser: `canClose`). */
export function strokePath(ink: Pt[], px: number, canClose = true): Path | null {
  if (!ink.length) return null;
  const far = ink.reduce((m, p) => Math.max(m, dist(p, ink[0])), 0);
  if (far < 3 * px) return null;
  const last = ink[ink.length - 1];
  const closed = canClose && far > 24 * px && dist(ink[0], last) < 8 * px;
  let pts: Pt[] = [];
  for (const p of ink) if (!pts.length || dist(p, pts[pts.length - 1]) >= 2 * px) pts.push(p);
  if (closed) while (pts.length > 3 && dist(pts[pts.length - 1], pts[0]) < 4 * px) pts.pop();
  else if (dist(pts[pts.length - 1], last) > 0) {
    // it ends exactly where the mouse was let go
    if (pts.length > 1 && dist(pts[pts.length - 1], last) < 2 * px) pts.pop();
    pts.push(last);
  }
  const n = pts.length;
  for (let pass = 0; pass < 2; pass++) {
    const was = pts;
    pts = was.map((p, i) => {
      if (!closed && (i === 0 || i === n - 1)) return p;
      const a = was[(i + n - 1) % n], b = was[(i + 1) % n];
      return { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 };
    });
  }
  return { pts, closed };
}
