// Where nesting puts the packed parts, and those that didn't fit: beside the work area, where nothing is sent to the laser (Rust
// `plan::in_work_area`). Pure, so test-edits can check it.
import type { BBox } from "./types";

/** Space kept between the work area and the parked parts, and at least this between them (mm) */
export const PARK_GAP = 10;

/**
 * How far to move each part (by its box) to line them up off the work area, in columns at its right, top to bottom. On a
 * rotary that's past the object's end, where the laser can't reach. `others` are the objects staying put: parts go past
 * those already there.
 */
export function parkParts(parts: BBox[], area: { w: number; h: number }, others: BBox[], spacing: number): { dx: number; dy: number }[] {
  const gap = Math.max(PARK_GAP / 2, spacing);
  let x = others.reduce((m, b) => Math.max(m, b.maxX), area.w) + PARK_GAP;
  let y = 0, wide = 0;
  return parts.map((b) => {
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    if (y > 0 && y + h > area.h) { x += wide + gap; y = 0; wide = 0; }
    const dx = x - b.minX, dy = y - b.minY;
    y += h + gap;
    wide = Math.max(wide, w);
    return { dx, dy };
  });
}

/** How far to move the packed rectangle so it sits where the parts were (middle on middle), kept inside the work area and at
 *  least `margin` from its edges (the user, 2026-12-15: the part margin applies to the edges too). */
export function placeBox(packed: BBox, before: BBox, area: { w: number; h: number }, margin = 0): { dx: number; dy: number } {
  const along = (p0: number, p1: number, b0: number, b1: number, room: number) =>
    Math.max(margin, Math.min(room - margin - (p1 - p0), (b0 + b1) / 2 - (p1 - p0) / 2)) - p0;
  return { dx: along(packed.minX, packed.maxX, before.minX, before.maxX, area.w), dy: along(packed.minY, packed.maxY, before.minY, before.maxY, area.h) };
}
