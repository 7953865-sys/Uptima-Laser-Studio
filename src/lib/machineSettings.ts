// Lasers. PiLight ships a catalog of machine profiles (from the Rust side);
// "My Lasers" is the list the user has set up with the Add Laser wizard, and
// is all the Laser panel offers. Kept in machines.json in the app data folder:
// lasers added from scratch in full, and edits to catalog profiles as
// differences, so improved defaults in later versions still come through.
import { invoke } from "@tauri-apps/api/core";
import { getState, setState } from "./store";
import type { Machine } from "./types";
import { knownFacts } from "./knownLasers";
import { connKindsFor } from "./connKinds";
import { removedLike, withRemoved, type RemovedLaser } from "./keptLaser";
import { fillDriverOptions, updateFromDevice } from "./pidev/deviceUpdates";

interface Saved {
  overrides: Record<string, Partial<Machine>>;
  custom: Machine[];
  last?: string;
  /** ids of the user's lasers, in the order they were added */
  mine?: string[];
  /** lasers taken off the list, to give their calibration back if added again (keptLaser.ts) */
  removed?: RemovedLaser[];
}

let saved: Saved = { overrides: {}, custom: [] };
let presets: Record<string, Machine> = {};
let lastJson = "";

export async function loadMachineSettings() {
  try {
    const raw = await invoke<string>("appdata_load", { name: "machines.json" });
    const v = raw.trim() ? JSON.parse(raw) : {};
    saved = {
      overrides: v.overrides ?? {}, custom: Array.isArray(v.custom) ? v.custom : [], last: v.last,
      mine: Array.isArray(v.mine) ? v.mine : undefined,
      removed: Array.isArray(v.removed) ? v.removed : undefined,
    };
  } catch {
    saved = { overrides: {}, custom: [] };
  }
}

/** Fields added since a laser was saved get sensible values. */
export function fillMachine(m: Machine): Machine {
  // virtual lasers saved before 2026-12-03 say `simulator: true`
  const { simulator, ...rest } = m as Machine & { simulator?: boolean };
  return ownConnection({
    maxHeight: 0, autoFocus: false, camera: false, homeOnConnect: false, connKind: "virtual", address: "",
    ...rest,
    ...(simulator && rest.virtualLaser === undefined ? { virtualLaser: true } : {}),
    // what its manufacturer's file left out (the Bambu Lab R1 is CO2, not the diode PiLight guessed)
    ...knownFacts(rest),
    ...jczDelays(rest),
  });
}

/** A saved connection the laser's driver doesn't offer (a galvo once saved as "serial" with a port from long ago, or
 *  the "virtual" filled in for lasers saved without one) becomes the driver's first (its network one, keeping the
 *  address, for a network laser), with no address otherwise: what the Laser
 *  pane showed for it anyway, and it never connects by itself there (`connectionOf`). */
export function ownConnection(m: Machine): Machine {
  const ks = connKindsFor(m);
  if (ks.some(([k]) => k === m.connKind)) return m;
  // a network laser moved to a driver with another network connection (an Aliencell X1 saved on GRBL's "tcp", now
  // on its own "aliencell") keeps its address, less a port the old connection named
  const onNet = (k?: string) => k === "tcp" || k === "aliencell" || k === "ruida" || k === "xtool-v2" || k === "xtool-wifi";
  const net = ks.find(([k]) => onNet(k));
  if (net && onNet(m.connKind) && m.address) return { ...m, connKind: net[0], address: m.address.replace(/:\d+$/, "") };
  return { ...m, connKind: ks[0][0], address: "" };
}

/** JCZ lasers saved on 2026-12-04 before the delays were in µs: the Omni 1's recorded words (polygon 10, end 30,
 *  jump 8) become LightBurn's µs values they stood for (100, 300, 10 / 85). */
function jczDelays(m: Machine): Partial<Machine> {
  const g = m.galvo;
  if (m.controller !== "bjjcz" || !g || g.polygonDelay !== 10 || g.endDelay !== 30 || g.minJumpDelay !== 8) return {};
  return { galvo: { ...g, polygonDelay: 100, endDelay: 300, minJumpDelay: 10, maxJumpDelay: 85, jumpDistanceLimit: 10 } };
}

/** A machine as the user has it: preset + their changes. */
export const withOverrides = (m: Machine): Machine => {
  const o = saved.overrides[m.id];
  if (!o) return fillMachine(m);
  return fillMachine({ ...m, ...o, rotary: { ...m.rotary, ...o.rotary }, startFrom: { ...m.startFrom, ...o.startFrom, headX: 0, headY: 0 } });
};

export const isCustom = (id: string) => !presets[id];

/** The catalog profiles, as shipped (for the Add Laser wizard). */
export const catalog = (): Machine[] => Object.values(presets).map(fillMachine);

/**
 * Built-in profiles in, the user's lasers out. The first time this version
 * runs, "my lasers" becomes everything the user had set up or used.
 */
export function machineList(list: Machine[]): Machine[] {
  presets = Object.fromEntries(list.map((m) => [m.id, m]));
  const base = list[0];
  const custom = saved.custom.map((c) => fillMachine({ ...base, ...c, rotary: { ...base.rotary, ...c.rotary }, startFrom: { ...base.startFrom, ...c.startFrom } }));
  const all = [...list.map(withOverrides), ...custom];
  if (!saved.mine) {
    const ids = [...saved.custom.map((c) => c.id), ...Object.keys(saved.overrides), ...(saved.last ? [saved.last] : [])];
    saved.mine = [...new Set(ids)].filter((id) => all.some((m) => m.id === id));
    persist();
  }
  return saved.mine.map((id) => all.find((m) => m.id === id)).filter((m): m is Machine => !!m);
}

export const lastMachineId = () => saved.last;

function persist() {
  const json = JSON.stringify(saved);
  if (json === lastJson) return;
  lastJson = json;
  invoke("appdata_save", { name: "machines.json", json }).catch(() => {});
}

/** Remember a machine's settings (called whenever it changes). */
export function rememberMachine(m: Machine | null) {
  if (!m) return;
  const clean: Machine = { ...m, startFrom: { ...m.startFrom, headX: 0, headY: 0 } };
  const p = presets[m.id];
  if (!p) {
    saved.custom = saved.custom.some((c) => c.id === m.id) ? saved.custom.map((c) => (c.id === m.id ? clean : c)) : [...saved.custom, clean];
  } else {
    // only what differs from the built-in profile
    const diff: Partial<Machine> = {};
    const pf = fillMachine(p);
    for (const k of Object.keys(clean) as (keyof Machine)[]) {
      if (k === "id") continue;
      if (JSON.stringify(clean[k]) !== JSON.stringify(pf[k])) (diff as Record<string, unknown>)[k] = clean[k];
    }
    if (Object.keys(diff).length) saved.overrides[m.id] = diff;
    else delete saved.overrides[m.id];
  }
  if (!saved.mine?.includes(m.id)) saved.mine = [...(saved.mine ?? []), m.id];
  persist();
}

/** Note which machine is in use, so it's picked again next launch. */
export function rememberChoice(id: string) {
  if (saved.last === id) return;
  saved.last = id;
  persist();
}

/** Update the current machine (and keep the machine list in sync). */
export function patchMachine(patch: Partial<Machine>) {
  const m = getState().machine;
  if (!m) return;
  saveMachine({ ...m, ...patch });
}

/** Store a whole machine (new or edited), add it to My Lasers and make it current. */
export function saveMachine(next: Machine) {
  // a laser just set up from a device file remembers what the device gave it
  next = fillDriverOptions(catalog(), next) ?? next;
  if (!next.deviceBase && !next.virtualLaser) next = updateFromDevice(catalog(), next)?.machine ?? next;
  setState((s) => ({
    machine: next,
    machines: s.machines.some((x) => x.id === next.id) ? s.machines.map((x) => (x.id === next.id ? next : x)) : [...s.machines, next],
    output: null,
  }));
  rememberMachine(next);
  rememberChoice(next.id);
}

/** Take a laser off My Lasers. It's kept aside, so adding the same model again can give its calibration back. */
export function deleteMachine(id: string) {
  const gone = getState().machines.find((m) => m.id === id);
  if (gone) saved.removed = withRemoved(saved.removed ?? [], gone, new Date().toISOString());
  saved.custom = saved.custom.filter((c) => c.id !== id);
  delete saved.overrides[id];
  saved.mine = (saved.mine ?? []).filter((x) => x !== id);
  if (saved.last === id) saved.last = undefined;
  persist();
  setState((s) => {
    const machines = s.machines.filter((m) => m.id !== id);
    return { machines, machine: s.machine?.id === id ? machines[0] ?? null : s.machine, output: null };
  });
}

/** A removed laser like this one, whose calibration can come back (the Add Laser wizard asks). */
export function removedLaserLike(m: Machine): RemovedLaser | undefined {
  const here = new Set(getState().machines.map((x) => x.id));
  return removedLike((saved.removed ?? []).filter((r) => !here.has(r.machine.id)), m);
}

/** It's back on the list: no longer kept aside. */
export function forgetRemoved(id: string) {
  saved.removed = (saved.removed ?? []).filter((r) => r.machine.id !== id);
  persist();
}

/** Put a built-in profile back to how it shipped. */
export function resetMachine(id: string): Machine | null {
  const p = presets[id];
  if (!p) return null;
  delete saved.overrides[id];
  persist();
  const pf = fillMachine(p);
  setState((s) => ({ machines: s.machines.map((m) => (m.id === id ? pf : m)), machine: s.machine?.id === id ? pf : s.machine, output: null }));
  return pf;
}

let idSeq = 0;
export const newLaserId = () => `laser-${Date.now().toString(36)}${(idSeq++).toString(36)}`;
export const newMachineId = newLaserId;
