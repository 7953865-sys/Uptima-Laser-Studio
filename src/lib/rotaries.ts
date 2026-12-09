// The user's rotary attachments (the user, 2026-12-09): steps per rotation and roller size belong to the rotary,
// not to the laser, and one rotary may move between lasers. Kept in rotaries.json in the app data folder; each
// laser remembers which one it uses (`Rotary.attachment`, so the choice stays with the laser) and carries a copy
// of its values in `rotary`, which is what jobs, the estimate and Test rotation read (Rust knows nothing of this).
// Changing a rotary's values on one laser changes them on every laser that uses it.
import { invoke } from "@tauri-apps/api/core";
import { getState, setState } from "./store";
import { rememberMachine, saveMachine } from "./machineSettings";
import type { Machine, Rotary } from "./types";

export interface RotaryAttachment {
  id: string;
  name: string;
  rollerDiameter: number;
  /** the rollers' steps per rotation */
  stepsPerRotation: number;
  chuckStepsPerRotation?: number;
}

/** What a rotary attachment holds; the rest of `Rotary` is the laser's (how it's wired and mounted) or the job's. */
export const OWN_FIELDS = ["rollerDiameter", "stepsPerRotation", "chuckStepsPerRotation"] as const;

const FILE = "rotaries.json";

export async function loadRotaries() {
  try {
    const raw = await invoke<string>("appdata_load", { name: FILE });
    const v = raw.trim() ? JSON.parse(raw) : [];
    setState({ rotaries: Array.isArray(v) ? v : [] });
  } catch {
    setState({ rotaries: [] });
  }
}

function persist(list: RotaryAttachment[]) {
  setState({ rotaries: list });
  invoke("appdata_save", { name: FILE, json: JSON.stringify(list) }).catch(() => {});
}

const valuesOf = (a: RotaryAttachment): Partial<Rotary> => ({
  rollerDiameter: a.rollerDiameter, stepsPerRotation: a.stepsPerRotation, chuckStepsPerRotation: a.chuckStepsPerRotation,
});

/** The current laser uses this rotary (its values come with it), or none ("" keeps the values it has). */
export function pickAttachment(id: string) {
  const m = getState().machine;
  if (!m) return;
  const a = getState().rotaries.find((x) => x.id === id);
  saveMachine({ ...m, rotary: { ...m.rotary, ...(a ? valuesOf(a) : {}), attachment: a ? a.id : undefined } });
}

/** A new rotary from the current laser's values, used by it. */
export function newAttachment(name: string) {
  const m = getState().machine;
  if (!m) return;
  const r = m.rotary;
  const a: RotaryAttachment = {
    id: "rotary-" + Date.now().toString(36), name,
    rollerDiameter: r.rollerDiameter, stepsPerRotation: r.stepsPerRotation, chuckStepsPerRotation: r.chuckStepsPerRotation,
  };
  persist([...getState().rotaries, a]);
  saveMachine({ ...m, rotary: { ...r, attachment: a.id } });
}

export function renameAttachment(id: string, name: string) {
  persist(getState().rotaries.map((a) => (a.id === id ? { ...a, name } : a)));
}

/** Forget a rotary; lasers that used it keep its values as their own. */
export function removeAttachment(id: string) {
  persist(getState().rotaries.filter((a) => a.id !== id));
  for (const m of getState().machines) if (m.rotary.attachment === id) updateLaser({ ...m, rotary: { ...m.rotary, attachment: undefined } });
}

/** Change the current laser's rotary settings; a rotary's own values go to the rotary and every laser using it. */
export function setRotary(patch: Partial<Rotary>) {
  const m = getState().machine;
  if (!m) return;
  const rotary = { ...m.rotary, ...patch };
  const id = rotary.attachment;
  const a = id ? getState().rotaries.find((x) => x.id === id) : undefined;
  const own = OWN_FIELDS.some((k) => k in patch);
  if (a && own) {
    const next: RotaryAttachment = { ...a, rollerDiameter: rotary.rollerDiameter, stepsPerRotation: rotary.stepsPerRotation, chuckStepsPerRotation: rotary.chuckStepsPerRotation };
    persist(getState().rotaries.map((x) => (x.id === a.id ? next : x)));
    for (const o of getState().machines) if (o.id !== m.id && o.rotary.attachment === a.id) updateLaser({ ...o, rotary: { ...o.rotary, ...valuesOf(next) } });
  }
  saveMachine({ ...getState().machine!, rotary });
}

/** Save another laser (not the current one) without making it current. */
function updateLaser(next: Machine) {
  const cur = getState().machine;
  setState((s) => ({ machines: s.machines.map((x) => (x.id === next.id ? next : x)), machine: cur && cur.id === next.id ? next : cur }));
  rememberMachine(next);
}
