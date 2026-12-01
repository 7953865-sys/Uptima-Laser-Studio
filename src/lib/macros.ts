// Macros: the user's own one-click buttons that send G-code to the
// controller, kept in macros.json in the app data folder.
import { invoke } from "@tauri-apps/api/core";

export interface Macro {
  id: string;
  name: string;
  /** one command per line; blank lines and ; or ( ) comments are skipped */
  gcode: string;
}

export const DEFAULT_MACROS: Macro[] = [
  { id: "m-unlock", name: "Unlock", gcode: "$X ; clear an alarm" },
  { id: "m-air-on", name: "Air on", gcode: "M8" },
  { id: "m-air-off", name: "Air off", gcode: "M9" },
  { id: "m-lasermode", name: "Laser mode", gcode: "$32=1 ; no pausing at corners" },
];

/** The lines a macro sends: comments stripped, blanks dropped. */
export function macroLines(gcode: string): string[] {
  return gcode
    .split(/\r?\n/)
    .map((l) => l.replace(/;.*$/, "").replace(/\([^)]*\)/g, "").trim())
    .filter((l) => l.length > 0);
}

export async function loadMacros(): Promise<Macro[]> {
  try {
    const raw = await invoke<string>("appdata_load", { name: "macros.json" });
    if (!raw.trim()) return DEFAULT_MACROS;
    const v = JSON.parse(raw);
    return Array.isArray(v.macros) ? v.macros : DEFAULT_MACROS;
  } catch {
    return DEFAULT_MACROS;
  }
}

export function saveMacros(macros: Macro[]) {
  invoke("appdata_save", { name: "macros.json", json: JSON.stringify({ macros }) }).catch(() => {});
}

export const newMacroId = () => `m-${Date.now().toString(36)}`;
