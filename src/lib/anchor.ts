// The Position & Size toolbar's anchor (its 3 × 3 grid): the point X / Y refer to, and that stays put when
// resizing (fields or handles) and turning (the Rotate field, the rotate handle, Rotate 90°; since 2026-12-08). Each item keeps its own (`Item.anchor`, saved in the
// project); the last one picked is the default for new items and for items saved before anchors were per item,
// kept per computer in localStorage.
import type { Item } from "./types";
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

const listeners = new Set<(a: Anchor) => void>();
/** Hear about the anchor changing elsewhere (e.g. set to the centre when an image is imported). */
export function onAnchor(f: (a: Anchor) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function saveAnchor(a: Anchor) {
  try { localStorage.setItem(ANCHOR_KEY, JSON.stringify(a)); } catch { /* fine */ }
  listeners.forEach((f) => f(a));
}

/** The items' shared anchor, or null when they differ (or there are none). */
export function anchorOf(items: Item[], fallback: Anchor = loadAnchor()): Anchor | null {
  let a: Anchor | null = null;
  for (const it of items) {
    const b = it.anchor ?? fallback;
    if (a && (a[0] !== b[0] || a[1] !== b[1])) return null;
    a = b;
  }
  return a;
}

/** Along one axis, the coordinate that stays put while dragging a handle on the `lo` (left / top) or `hi`
 *  (right / bottom) side of a box from lo to hi: the anchor, unless the anchor sits on the side being dragged,
 *  then the opposite side (a top-left anchor still lets the top-left handle resize). */
export function fixedAlong(lo: number, hi: number, frac: number, dragging: "lo" | "hi"): number {
  if (dragging === "hi") return frac < 1 ? lo + (hi - lo) * frac : lo;
  return frac > 0 ? lo + (hi - lo) * frac : hi;
}

/** The anchor's point on box `b` for these items (their shared anchor, else the default): what rotation turns
 *  about (the user, 2026-12-08: not the middle). */
export function anchorPoint(items: Item[], b: { minX: number; minY: number; maxX: number; maxY: number }): { x: number; y: number } {
  const a = anchorOf(items) ?? loadAnchor();
  return { x: b.minX + (b.maxX - b.minX) * a[0], y: b.minY + (b.maxY - b.minY) * a[1] };
}
