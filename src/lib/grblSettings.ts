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

/** What the connected controller says that differs from the laser's saved settings: the controller describes the
 *  real machine, so these replace the saved ones (on connect, without asking; the user, 2026-12-05). Only what the
 *  controller reports is touched. `changed` lists them in words (speeds in mm/s, as people read them). */
export function controllerChanges(m: Pick<Machine, "bedW" | "bedH" | "maxRate" | "accel" | "sMax" | "homeOnConnect" | "homeChosen">, d: Record<number, number>): { patch: Partial<Machine>; changed: string[] } {
  const r = machineFromDollars(d).patch;
  const patch: Partial<Machine> = {};
  const changed: string[] = [];
  const differs = (a: number | undefined, b: number | undefined) => a !== undefined && a > 0 && Math.abs(a - (b ?? 0)) > 1e-6 * Math.max(1, a);
  if (differs(r.bedW, m.bedW) || differs(r.bedH, m.bedH)) {
    patch.bedW = r.bedW; patch.bedH = r.bedH;
    changed.push(`work area ${r.bedW} × ${r.bedH} mm`);
  }
  if (differs(r.maxRate, m.maxRate)) { patch.maxRate = r.maxRate; changed.push(`max speed ${+(r.maxRate! / 60).toFixed(1)} mm/s`); }
  if (differs(r.accel, m.accel)) { patch.accel = r.accel; changed.push(`acceleration ${r.accel} mm/s²`); }
  if (differs(r.sMax, m.sMax)) { patch.sMax = r.sMax; changed.push(`max power S${r.sMax}`); }
  // $22 = homing on (limit switches): home when connected, unless set by hand in Laser Settings
  if (d[22] !== undefined && !m.homeChosen) {
    const home = (d[22] & 1) === 1;
    if (home !== !!m.homeOnConnect) {
      patch.homeOnConnect = home;
      changed.push(home ? "homes when connected (it has homing switched on)" : "doesn't home when connected (homing is off on the laser)");
    }
  }
  return { patch, changed };
}
