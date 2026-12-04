// The Position & Size toolbar's anchor (its 3 × 3 grid): the point X / Y refer to, and that stays put when
// resizing, with the fields or by dragging a handle. Kept per computer in localStorage.
export type Anchor = [number, number]; // 0 / 0.5 / 1 across, 0 / 0.5 / 1 down
const ANCHOR_KEY = "pilight.anchor";

export function loadAnchor(): Anchor {
  try {
    const a = JSON.parse(localStorage.getItem(ANCHOR_KEY) ?? "null");
    if (Array.isArray(a) && a.length === 2) return [a[0], a[1]];
  } catch {
    /* default */
  }
  return [0, 0];
}

export function saveAnchor(a: Anchor) {
  try { localStorage.setItem(ANCHOR_KEY, JSON.stringify(a)); } catch { /* fine */ }
}

/** Along one axis, the coordinate that stays put while dragging a handle on the `lo` (left / top) or `hi`
 *  (right / bottom) side of a box from lo to hi: the anchor, unless the anchor sits on the side being dragged,
 *  then the opposite side (a top-left anchor still lets the top-left handle resize). */
export function fixedAlong(lo: number, hi: number, frac: number, dragging: "lo" | "hi"): number {
  if (dragging === "hi") return frac < 1 ? lo + (hi - lo) * frac : lo;
  return frac > 0 ? lo + (hi - lo) * frac : hi;
}
