// Read a GRBL controller's `$$` settings into machine fields.
// Pure functions only, so they can be tested in node.
import type { Machine } from "./types";

/** `$130=400.000 (x max travel)` → { 130: 400 } */
export function parseDollars(lines: string[]): Record<number, number> {
  const out: Record<number, number> = {};
  for (const l of lines) {
    const m = /^\s*\$(\d+)\s*=\s*(-?[\d.]+)/.exec(l);
    if (m) out[Number(m[1])] = Number(m[2]);
  }
  return out;
}

export interface GrblReading {
  patch: Partial<Machine>;
  /** what was found, for the user */
  found: string[];
  /** things worth fixing on the controller */
  warnings: string[];
}

export function machineFromDollars(d: Record<number, number>): GrblReading {
  const patch: Partial<Machine> = {};
  const found: string[] = [];
  const warnings: string[] = [];
  if (d[130] > 0 && d[131] > 0) {
    patch.bedW = d[130];
    patch.bedH = d[131];
    found.push(`work area ${d[130]} × ${d[131]} mm ($130/$131)`);
  }
  if (d[30] > 0) {
    patch.sMax = d[30];
    found.push(`max power S${d[30]} ($30)`);
  }
  const rate = [d[110], d[111]].filter((v) => v > 0);
  if (rate.length) {
    patch.maxRate = Math.min(...rate);
    found.push(`max speed ${patch.maxRate} mm/min ($110/$111)`);
  }
  const acc = [d[120], d[121]].filter((v) => v > 0);
  if (acc.length) {
    patch.accel = Math.min(...acc);
    found.push(`acceleration ${patch.accel} mm/s² ($120/$121)`);
  }
  if (d[32] === 0) warnings.push("Laser mode is off ($32=0): the laser will pause at every corner. Send $32=1 to turn it on.");
  if (d[22] === 1 && d[130] === undefined) warnings.push("Homing is on but no work area was reported.");
  return { patch, found, warnings };
}
