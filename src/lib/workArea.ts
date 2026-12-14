// The design's work area. On a rotary it's the object's surface unrolled flat (the user, 2026-12-11), always with
// the way round the object down, top to bottom (the user, 2026-12-14; it was across): one turn of it, which may be
// more than the bed. Across is along the object: the bed's own size that way, the longest object the laser reaches
// (its width, or its depth for a galvo's object lying front to back). Only that last one is turned for the laser
// (Rust `plan::turned_for_rotary`); the others lie on the bed as drawn.
// Off the rotary it's the bed.
import type { Machine } from "./types";

export const rotaryArea = (m: Machine | null | undefined): boolean => !!m?.rotary?.enabled;

export function workArea(m: Machine | null | undefined): { w: number; h: number } {
  if (!m) return { w: 400, h: 400 };
  if (!rotaryArea(m)) return { w: m.bedW, h: m.bedH };
  const round = Math.PI * m.rotary.objectDiameter;
  return { w: m.motion === "galvo" && m.rotary.frontToBack ? m.bedH : m.bedW, h: round };
}
