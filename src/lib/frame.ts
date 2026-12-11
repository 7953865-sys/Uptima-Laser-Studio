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

/** A galvo's rotary frame (the user, 2026-12-11: "All rotary jobs should frame and start at 0 rather than the
 *  center"): the object is put where the burn starts, and a galvo burns its rotary jobs in strips on the field's
 *  middle line, beginning with the design's left edge. The strips are cut from the job turned half round about the
 *  field's middle (Rust `galvo_rotary::turned_round`, so the burn rolls toward the front), so the frame is turned the
 *  same way and moved to start on that line, running back from it as the burn does; what runs past the field's edge
 *  (the rest of the way round) is held at the edge. Other lasers' loops come back as they are. */
export function galvoRotaryLoop(loop: [number, number][], m: Machine): [number, number][] {
  const r = m.rotary;
  if (!r?.enabled || m.motion !== "galvo" || !loop.length) return loop;
  const round = loop.map(([x, y]) => [m.bedW - x, m.bedH - y] as [number, number]);
  const across = !!r.frontToBack; // the way round runs along the field's X
  const i = across ? 0 : 1;
  // the design's start, after the half turn: the loop's far edge
  const start = Math.max(...round.map((p) => p[i]));
  const line = (across ? m.bedW : m.bedH) / 2;
  const edge = across ? m.bedW : m.bedH;
  return round.map((p) => {
    const q: [number, number] = [p[0], p[1]];
    q[i] = Math.min(edge, Math.max(0, p[i] - start + line));
    return q;
  });
}
