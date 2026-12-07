import type { Machine } from "./types";

/** GRBL lasers can frame with a faint beam (Laser Settings ▸ "Frame with the laser on low"): the user asked for 1–2 %;
 *  more than this would burn, so the field stops here. */
export const FRAME_POWER_MAX = 5;

/** the low-power frame's power, in % of full power (1 % unless set; never above FRAME_POWER_MAX) */
export function framePowerPct(m: Machine): number {
  const p = m.framePower;
  return typeof p === "number" && isFinite(p) && p > 0 ? Math.min(p, FRAME_POWER_MAX) : 1;
}

/** Turns a frame's moves (each "G1 … F…") into a low-power frame: the head goes to the first point with the laser
 *  off (G0), the beam comes on at the frame power, traces the rest, and goes off again. Laser-off framing (the
 *  default, and always for an AI assistant) keeps the moves as they are, after an M5. */
export function frameMoves(moves: string[], m: Machine, laserOn: boolean): string[] {
  if (!laserOn || !moves.length) return ["M5", ...moves];
  const s = Math.max(1, Math.round((m.sMax * framePowerPct(m)) / 100));
  const first = moves[0].replace(/^G1 /, "G0 ").replace(/ F[\d.]+$/, "");
  return ["M5", first, `${m.dynamicPower ? "M4" : "M3"} S${s}`, ...moves.slice(1), "M5"];
}
