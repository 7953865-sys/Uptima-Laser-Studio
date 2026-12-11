// The design's work area. On a rotary it's the object's surface unrolled flat (the user, 2026-12-11): along the
// object, the bed's own size that way (the object can be no longer than the laser reaches); round it, one turn of
// the object, which may be more than the bed. A galvo's object lying front to back runs along the bed's depth, the
// design's X going round it. Off the rotary it's the bed.
import type { Machine } from "./types";

export const rotaryArea = (m: Machine | null | undefined): boolean => !!m?.rotary?.enabled;

export function workArea(m: Machine | null | undefined): { w: number; h: number } {
  if (!m) return { w: 400, h: 400 };
  if (!rotaryArea(m)) return { w: m.bedW, h: m.bedH };
  const round = Math.PI * m.rotary.objectDiameter;
  return m.motion === "galvo" && m.rotary.frontToBack ? { w: round, h: m.bedH } : { w: m.bedW, h: round };
}
