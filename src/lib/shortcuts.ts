// Keys used on the design canvas (the menus' shortcuts come from the Rust
// menu builder). The canvas reads toolKeys / actionKeys, so these lists are what it does.
// Preferences ▸ Editor ▸ Keyboard shortcuts: LightBurn swaps in LightBurn's keys (from its hotkey list, 1.x docs):
// single keys align (L R T B C E), P centers, , and . rotate; ⌘/Ctrl + L R E T ` pick the drawing tools. The menu's own LightBurn keys are in menu.rs (LIGHTBURN_KEYS). The laser keys stay as they are.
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

/** LightBurn: these single keys run commands (and the tools on L R T B E lose their keys) */
export const LB_ACTION_KEYS: Record<string, { id: string; what: string }> = {
  l: { id: "arrange.alignLeft", what: "Align left" },
  r: { id: "arrange.alignRight", what: "Align right" },
  t: { id: "arrange.alignTop", what: "Align top" },
  b: { id: "arrange.alignBottom", what: "Align bottom" },
  c: { id: "arrange.alignHCenter", what: "Align centers horizontally (in a column)" },
  e: { id: "arrange.alignVCenter", what: "Align centers vertically (in a row)" },
  p: { id: "arrange.centerBed", what: "Center the selection on the work area" },
  ".": { id: "arrange.rotateCW", what: "Rotate 90° clockwise" },
  ",": { id: "arrange.rotateCCW", what: "Rotate 90° counter-clockwise" },
};
/** LightBurn: Alt + arrow (and PgUp / PgDn for the centers) aligns the selected shapes (PiLight's Alt + arrow nudge 0.1 mm gives way; nodes still nudge) */
export const LB_ALT_ARROWS: Record<string, { id: string; what: string }> = {
  ArrowLeft: { id: "arrange.alignLeft", what: "Align left" },
  ArrowRight: { id: "arrange.alignRight", what: "Align right" },
  ArrowUp: { id: "arrange.alignTop", what: "Align top" },
  ArrowDown: { id: "arrange.alignBottom", what: "Align bottom" },
  // LightBurn's "vertical center" is the vertical line through a shape's middle: Align Vertical Centers (Alt + PgUp,
  // ⌥ + fn + ↑ on a Mac keyboard) stacks them in a column, which is PiLight's Align Centers Horizontally
  PageUp: { id: "arrange.alignHCenter", what: "Align centers horizontally (in a column)" },
  PageDown: { id: "arrange.alignVCenter", what: "Align centers vertically (in a row)" },
};
/** LightBurn: Shift + > / < rotate 45° (its ⌘ / Ctrl + . 10° step is left out: ⌘. is Stop) */
export const LB_SHIFT_KEYS: Record<string, { id: string; what: string }> = {
  ">": { id: "arrange.rotate45CW", what: "Rotate 45° clockwise" },
  "<": { id: "arrange.rotate45CCW", what: "Rotate 45° counter-clockwise" },
};
/** LightBurn: ⌘ / Ctrl + key picks a tool */
export const LB_TOOL_KEYS: Record<string, Tool> = { l: "line", r: "rect", e: "ellipse", t: "text", "`": "node" };
/** ⌘ / Ctrl + key zooms (both styles; LightBurn's keys too) */
export const ZOOM_KEYS: Record<string, { id: string; what: string }> = {
  "=": { id: "view.zoomIn", what: "Zoom in" },
  "-": { id: "view.zoomOut", what: "Zoom out" },
  "0": { id: "view.zoomFit", what: "Zoom to the work area" },
  // ⇧⌘0 / LightBurn's ⇧⌘A (Zoom to Selection) are menu keys (menu.rs)
};

export const toolKeys = (lightburn: boolean): Record<string, Tool> =>
  lightburn ? Object.fromEntries(Object.entries(TOOL_KEYS).filter(([k]) => !LB_ACTION_KEYS[k])) : TOOL_KEYS;
export const actionKeys = (lightburn: boolean) => (lightburn ? LB_ACTION_KEYS : ACTION_KEYS);

/** A tool's key for its button's tooltip ("R", "⌘R"), or "" when it has none. */
export function toolKeyLabel(tool: Tool, lightburn: boolean): string {
  const cmd = lightburn && Object.entries(LB_TOOL_KEYS).find(([, t]) => t === tool)?.[0];
  if (cmd) return prettyKey(`CmdOrCtrl+${cmd.toUpperCase()}`, isMac);
  return Object.entries(toolKeys(lightburn)).find(([, t]) => t === tool)?.[0].toUpperCase() ?? "";
}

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

/** The keys the canvas and the app listen for themselves (the menus' come from Rust), for Help ▸ Keyboard Shortcuts. */
export const canvasKeys = (lightburn: boolean, wheelZooms: boolean): { group: string; keys: string; what: string }[] => [
  // the OS's own menu items (menu.rs leaves them to it, so they aren't in its list)
  ...[["X", "Cut"], ["C", "Copy"], ["V", "Paste"]].map(([k, what]) => ({ group: "Edit", keys: prettyKey(`CmdOrCtrl+${k}`, isMac), what })),
  // the Mac's own (macOS handles them; Windows / Linux have no such menu items)
  ...(isMac
    ? [
        { group: "App", keys: "⌘H", what: "Hide PiLight" },
        { group: "App", keys: "⌥⌘H", what: "Hide Others" },
        { group: "View", keys: "⌃⌘F", what: "Toggle Full Screen" },
        { group: "Window", keys: "⌘M", what: "Minimize" },
      ]
    : []),
  // laser tabs (App.tsx listens for them)
  { group: "Window", keys: isMac ? "⌃⇥" : "Ctrl+Tab", what: "Next tab" },
  { group: "Window", keys: isMac ? "⌃⇧⇥" : "Ctrl+Shift+Tab", what: "Previous tab" },
  ...LASER_KEYS.map((x) => ({ group: "Laser", keys: prettyKey(x.accel, isMac), what: x.what })),
  ...(lightburn
    ? Object.entries(LB_TOOL_KEYS).map(([k, t]) => ({ group: "Tools", keys: prettyKey(`CmdOrCtrl+${k.toUpperCase()}`, isMac), what: TOOL_NAMES[t] ?? t }))
    : []),
  ...Object.entries(toolKeys(lightburn)).map(([k, t]) => ({ group: "Tools", keys: k.toUpperCase(), what: TOOL_NAMES[t] ?? t })),
  ...Object.entries(actionKeys(lightburn)).map(([k, a]) => ({ group: "Canvas", keys: k.toUpperCase(), what: a.what })),
  ...(lightburn
    ? [
        ...Object.entries(LB_SHIFT_KEYS).map(([k, a]) => ({ group: "Canvas", keys: prettyKey(`Shift+${k}`, isMac), what: a.what })),
        ...Object.entries(LB_ALT_ARROWS).map(([k, a]) => ({ group: "Canvas", keys: prettyKey(`Alt+${{ ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", PageUp: "PgUp", PageDown: "PgDn" }[k]}`, isMac), what: a.what })),
      ]
    : []),
  ...Object.entries(ZOOM_KEYS).map(([k, a]) => ({ group: "Canvas", keys: prettyKey(`CmdOrCtrl+${k}`, isMac), what: a.what })),
  // Preferences ▸ General ▸ Mouse wheel
  { group: "Canvas", keys: wheelZooms ? `Space + drag / ${isMac ? "⌘" : "Ctrl"} + scroll` : "Space + drag / scroll", what: "Pan" },
  { group: "Canvas", keys: wheelZooms ? "Scroll / pinch" : `${isMac ? "⌘" : "Ctrl"} + scroll / pinch`, what: "Zoom" },
  { group: "Canvas", keys: "Delete / Backspace", what: "Delete the selection (or selected nodes)" },
  { group: "Canvas", keys: "Arrow keys", what: lightburn ? "Nudge 1 mm, or 0.1 in with inches (Shift ×10; Alt aligns, but still ×0.1 for nodes)" : "Nudge 1 mm, or 0.1 in with inches (Shift ×10, Alt ×0.1)" },
  { group: "Canvas", keys: "Esc", what: "Finish the line or curve being drawn / cancel / deselect / clear the measurement" },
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
  // modifiers in the Mac menus' order (⌃⌥⇧⌘), then the key: "CmdOrCtrl+Shift+Z" → "⇧⌘Z"
  const order = "⌃⌥⇧⌘";
  const parts = accel.split("+").map((p) => map[p] ?? p);
  const mods = parts.slice(0, -1).sort((x, y) => order.indexOf(x) - order.indexOf(y));
  return [...mods, parts[parts.length - 1]].join("");
}

// ---- searching Help ▸ Keyboard Shortcuts by a typed key ("cmd+u", "ctrl shift s", "alt left", "⌘U", "pgup")

/** a key's other names, all to one: ↩ / return → enter, ← → left, page up → pgup, … */
const KEY_NAMES: Record<string, string> = {
  "↩": "enter", return: "enter", "←": "left", "→": "right", "↑": "up", "↓": "down", arrowleft: "left", arrowright: "right",
  arrowup: "up", arrowdown: "down", pageup: "pgup", pagedown: "pgdn", escape: "esc", "⌫": "backspace", del: "delete",
  period: ".", dot: ".", comma: ",", slash: "/", backtick: "`", grave: "`", plus: "=", equals: "=", minus: "-",
};
const MOD_NAMES: Record<string, string> = {
  "⌘": "cmd", cmd: "cmd", command: "cmd", meta: "cmd", super: "cmd", win: "cmd",
  "⌃": "ctrl", ctrl: "ctrl", control: "ctrl", "⌥": "alt", alt: "alt", option: "alt", opt: "alt", "⇧": "shift", shift: "shift",
};
type Combo = { mods: Set<string>; key: string };
/** > and < are Shift + . and , (as the canvas reads them) */
function combo(mods: string[], key: string): Combo {
  let k = key.toLowerCase();
  k = KEY_NAMES[k] ?? k;
  const m = new Set(mods);
  if (k === ">" || k === "<") { m.add("shift"); k = k === ">" ? "." : ","; }
  return { mods: m, key: k };
}
/** One key as the list shows it ("⇧⌘U", "⌥PgUp", "Ctrl+Shift+S", "L") → modifiers and key. */
function shownCombo(s: string, mac: boolean): Combo | null {
  s = s.trim();
  if (!s || /\s/.test(s)) return null; // "Space + drag", "Arrow keys": not one key
  if (mac) {
    let i = 0;
    while (i < s.length - 1 && MOD_NAMES[s[i]]) i++;
    return combo([...s.slice(0, i)].map((c) => MOD_NAMES[c]), s.slice(i));
  }
  const parts = s.split("+");
  const key = parts.pop() || "+";
  return combo(parts.map((p) => MOD_NAMES[p.toLowerCase()] ?? p.toLowerCase()), key);
}
/** What was typed in the search → modifiers and key, or null when it isn't a key ("weld", "zoom in"). */
export function typedCombo(q: string, mac: boolean): Combo | null {
  // ⌘U, ⌥←: the symbols are words of their own
  const words = q.toLowerCase().replace(/[⌘⌃⌥⇧]/g, (c) => ` ${c} `).split(/[\s+]+/).filter(Boolean);
  if (!words.length) return null;
  const mods: string[] = [];
  for (const w of words.slice(0, -1)) {
    const m = MOD_NAMES[w];
    if (!m) return null;
    // Ctrl is the command key off the Mac (and ⌘ on a Mac); "cmd" off the Mac means Ctrl
    mods.push(m === "cmd" && !mac ? "ctrl" : m);
  }
  const last = words[words.length - 1];
  if (MOD_NAMES[last]) return null; // still typing ("cmd+")
  // a lone word is a key only if it's one character or a key's name ("pgup", "esc"), so "weld" stays a word search
  if (!mods.length && last.length > 1 && !KEY_NAMES[last] && !["enter", "esc", "delete", "backspace", "space", "tab", "pgup", "pgdn", "left", "right", "up", "down"].includes(last)) return null;
  return combo(mods, last);
}
/** Does a row's keys ("L / ⌥←", "⇧⌘U") include the typed key? On a Mac a typed Ctrl also finds ⌘ (LightBurn's docs say Ctrl). */
export function keysMatch(keys: string, typed: Combo, mac: boolean): boolean {
  return keys.split(" / ").some((one) => {
    const c = shownCombo(one, mac);
    if (!c || c.key !== typed.key) return false;
    const want = new Set([...typed.mods].map((m) => (mac && m === "ctrl" && !c.mods.has("ctrl") && !typed.mods.has("cmd") ? "cmd" : m)));
    return want.size === c.mods.size && [...want].every((m) => c.mods.has(m));
  });
}
