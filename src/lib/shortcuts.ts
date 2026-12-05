// Keys used on the design canvas (the menus' shortcuts come from the Rust
// menu builder). The canvas reads TOOL_KEYS, so this list is what it does.
import type { Tool } from "./store";

export const TOOL_KEYS: Record<string, Tool> = {
  v: "select", n: "node", b: "pen", r: "rect", e: "ellipse", o: "polygon", s: "star", l: "line", t: "text", h: "pan", m: "measure",
};

/** Single keys on the canvas that run a command (like the tool keys: never while typing in a field).
 *  P = Center on Work Area, as LightBurn (the user, 2026-12-05: Polygon moved to O); C does it too. */
export const ACTION_KEYS: Record<string, { id: string; what: string }> = {
  p: { id: "arrange.centerBed", what: "Center the selection on the work area" },
  c: { id: "arrange.centerBed", what: "Center the selection on the work area" },
};

const TOOL_NAMES: Record<string, string> = {
  select: "Select & move", node: "Edit nodes", pen: "Pen (curves)", rect: "Rectangle", ellipse: "Ellipse", polygon: "Polygon",
  star: "Star", line: "Line / polyline", text: "Text", pan: "Pan", measure: "Measure",
};

/** Laser shortcuts. They have no menu (the Laser panel has the buttons), so
 *  the app listens for them itself; keep them for keyboard-only use. */
export const LASER_KEYS: { accel: string; key: string; id: string; what: string }[] = [
  { accel: "CmdOrCtrl+K", key: "k", id: "laser.connect", what: "Connect" },
  { accel: "CmdOrCtrl+F", key: "f", id: "laser.frame", what: "Frame the job" },
  { accel: "CmdOrCtrl+Enter", key: "Enter", id: "laser.start", what: "Start the job" },
  { accel: "CmdOrCtrl+P", key: "p", id: "laser.pause", what: "Pause / resume" },
  { accel: "CmdOrCtrl+.", key: ".", id: "laser.stop", what: "Stop" },
];
const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

/** The laser shortcut a key press means, if any. */
export function laserKey(e: KeyboardEvent): string | null {
  if (e.shiftKey || e.altKey || !(isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return null;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  return LASER_KEYS.find((x) => x.key === k)?.id ?? null;
}

export const CANVAS_KEYS: { group: string; keys: string; what: string }[] = [
  ...LASER_KEYS.map((x) => ({ group: "Laser", keys: prettyKey(x.accel, isMac), what: x.what })),
  ...Object.entries(TOOL_KEYS).map(([k, t]) => ({ group: "Tools", keys: k.toUpperCase(), what: TOOL_NAMES[t] ?? t })),
  ...Object.entries(ACTION_KEYS).map(([k, a]) => ({ group: "Canvas", keys: k.toUpperCase(), what: a.what })),
  { group: "Canvas", keys: "Space + drag", what: "Pan" },
  { group: "Canvas", keys: "Scroll / pinch", what: "Zoom" },
  { group: "Canvas", keys: "Delete / Backspace", what: "Delete the selection (or selected nodes)" },
  { group: "Canvas", keys: "Arrow keys", what: "Nudge 1 mm, or 0.1 in with inches (Shift ×10, Alt ×0.1)" },
  { group: "Canvas", keys: "Esc", what: "Cancel / deselect / clear the measurement" },
  { group: "Canvas", keys: "Enter", what: "Finish a line or pen path" },
  { group: "Canvas", keys: "Double-click a shape", what: "Edit its nodes" },
  { group: "Drawing", keys: "Shift (drawing)", what: "Square / circle / straight lines" },
  { group: "Drawing", keys: "Shift (rotating)", what: "Rotate in 15° steps" },
  { group: "Drawing", keys: "Alt (dragging)", what: "Don't snap" },
  { group: "Drawing", keys: "Shift-click", what: "Add to / remove from the selection" },
  { group: "Console", keys: "↑ / ↓", what: "Previous commands" },
];

/** "CmdOrCtrl+Shift+S" → "⌘⇧S" on a Mac, "Ctrl+Shift+S" elsewhere. */
export function prettyKey(accel: string, mac: boolean): string {
  if (!mac) return accel.replace("CmdOrCtrl", "Ctrl").replace("Cmd", "Ctrl");
  const map: Record<string, string> = { CmdOrCtrl: "⌘", Cmd: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Enter: "↩" };
  return accel
    .split("+")
    .map((p) => map[p] ?? p)
    .join("");
}
