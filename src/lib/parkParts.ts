// Where nesting puts the packed parts, and those that didn't fit: beside the work area, where nothing is sent to the laser (Rust
// `plan::in_work_area`). Pure, so test-edits can check it.
import type { BBox } from "./types";

/** Space kept between the work area and the parked parts, and at least this between them (mm) */
export const PARK_GAP = 10;

/**
 * How far to move each part (by its box) to line them up off the work area, in columns at its right, top to bottom. On a
 * rotary (`below`) they go in rows under it instead: that's past the object's end, where the laser can't reach, while
 * more to the right is only further round it. `others` are the objects staying put: parts go past those already there.
 */
export function parkParts(parts: BBox[], area: { w: number; h: number }, others: BBox[], spacing: number, below = false): { dx: number; dy: number }[] {
  // as if parking at the right; below is the same with x and y swapped
  const flip = (b: BBox): BBox => (below ? { minX: b.minY, maxX: b.maxY, minY: b.minX, maxY: b.maxX } : b);
  const tall = below ? area.w : area.h;
  const gap = Math.max(PARK_GAP / 2, spacing);
  let x = others.map(flip).reduce((m, b) => Math.max(m, b.maxX), below ? area.h : area.w) + PARK_GAP;
  let y = 0, wide = 0;
  return parts.map(flip).map((b) => {
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    if (y > 0 && y + h > tall) { x += wide + gap; y = 0; wide = 0; }
    const dx = x - b.minX, dy = y - b.minY;
    y += h + gap;
    wide = Math.max(wide, w);
    return below ? { dx: dy, dy: dx } : { dx, dy };
  });
}

/** How far to move the packed rectangle so it sits where the parts were (middle on middle), kept inside the work area. */
export function placeBox(packed: BBox, before: BBox, area: { w: number; h: number }): { dx: number; dy: number } {
  const along = (p0: number, p1: number, b0: number, b1: number, room: number) =>
    Math.max(0, Math.min(room - (p1 - p0), (b0 + b1) / 2 - (p1 - p0) / 2)) - p0;
  return { dx: along(packed.minX, packed.maxX, before.minX, before.maxX, area.w), dy: along(packed.minY, packed.maxY, before.minY, before.maxY, area.h) };
}
