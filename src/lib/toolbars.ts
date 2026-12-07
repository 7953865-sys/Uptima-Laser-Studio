// The toolbars along the top of the window: which rows they sit in, their
// order, and which are hidden. Dragged by their grips; remembered between runs.
import { useSyncExternalStore } from "react";
import { t } from "./i18n";

export type ToolbarId = "file" | "edit" | "view" | "arrange" | "shape" | "modes" | "settings" | "props";
export const TOOLBARS: Record<ToolbarId, string> = {
  file: t("File"),
  edit: t("Edit"),
  view: t("Zoom||toolbar name: the zoom buttons"),
  arrange: t("Arrange"),
  shape: t("Shape Tools"),
  modes: t("Design / Preview"),
  settings: t("Settings"),
  props: t("Position & Size"),
};
export const TOOLBAR_IDS = Object.keys(TOOLBARS) as ToolbarId[];
/** not added by themselves to a saved layout that never had them (right-click the toolbar area to show
 * them): the ones a first start hides too */
const HIDDEN_BY_DEFAULT: ToolbarId[] = ["view"];

/** `known`: toolbars the saved layout has heard of; newer ones get added to it */
export type ToolbarLayout = { rows: ToolbarId[][]; known?: ToolbarId[] };
/** The toolbars on a first start (and after a reset): the user's own arrangement, 2026-12-05
 * (Zoom hidden; right-click the toolbar area to show it). Text settings are on the badge by a selected text. */
export const DEFAULT_TOOLBARS: ToolbarLayout = {
  rows: [
    ["file", "edit", "settings", "modes", "shape"],
    ["props", "arrange"],
  ],
};

const KEY = "pilight.toolbars";
const clone = (t: ToolbarLayout): ToolbarLayout => ({ rows: t.rows.map((r) => [...r]) });

export function sanitizeToolbars(raw: unknown): ToolbarLayout {
  const r = raw as Partial<ToolbarLayout> | null;
  if (!r || !Array.isArray(r.rows)) return clone(DEFAULT_TOOLBARS);
  const seen = new Set<string>();
  const rows = r.rows
    .map((row) => (Array.isArray(row) ? row.filter((id): id is ToolbarId => typeof id === "string" && id in TOOLBARS && !seen.has(id) && !!seen.add(id)) : []))
    .filter((row) => row.length);
  // a toolbar added since this layout was saved goes in after its neighbor in the default layout
  const known = Array.isArray(r.known) ? r.known : (["file", "edit", "view", "arrange", "shape", "props"] as ToolbarId[]);
  let out: ToolbarLayout = { rows };
  for (const id of TOOLBAR_IDS) {
    if (known.includes(id) || isShown(out, id) || HIDDEN_BY_DEFAULT.includes(id)) continue;
    const drow = DEFAULT_TOOLBARS.rows.find((rw) => rw.includes(id)) ?? [];
    const before = drow[drow.indexOf(id) - 1];
    const after = drow[drow.indexOf(id) + 1];
    const rb = before ? out.rows.findIndex((rw) => rw.includes(before)) : -1;
    const ra = after ? out.rows.findIndex((rw) => rw.includes(after)) : -1;
    out =
      rb >= 0 ? placeToolbar(out, id, rb, out.rows[rb].indexOf(before) + 1)
      : ra >= 0 ? placeToolbar(out, id, ra, out.rows[ra].indexOf(after))
      : drow.length === 1 ? placeToolbar(out, id, out.rows.length, 0) // has a row of its own by default
      : placeToolbar(out, id, 0, 99);
  }
  return out;
}

/** Move a toolbar to `row` (rows.length = a new row underneath) before slot `index`. */
export function placeToolbar(t: ToolbarLayout, id: ToolbarId, row: number, index: number): ToolbarLayout {
  const rows = t.rows.map((r) => [...r]);
  // where it was, so indexes in its own row still line up after it's taken out
  const from = rows.findIndex((r) => r.includes(id));
  if (from >= 0) {
    const at = rows[from].indexOf(id);
    rows[from].splice(at, 1);
    if (from === row && at < index) index--;
  }
  if (row >= rows.length) rows.push([id]);
  else rows[row].splice(Math.max(0, Math.min(index, rows[row].length)), 0, id);
  return { rows: rows.filter((r) => r.length), known: t.known };
}

export function hideToolbar(t: ToolbarLayout, id: ToolbarId): ToolbarLayout {
  return { rows: t.rows.map((r) => r.filter((x) => x !== id)).filter((r) => r.length), known: t.known };
}
export const isShown = (t: ToolbarLayout, id: ToolbarId) => t.rows.some((r) => r.includes(id));

function load(): ToolbarLayout {
  try {
    const s = localStorage.getItem(KEY);
    return s ? sanitizeToolbars(JSON.parse(s)) : clone(DEFAULT_TOOLBARS);
  } catch {
    return clone(DEFAULT_TOOLBARS);
  }
}

let layout = load();
const subs = new Set<() => void>();
export const getToolbars = () => layout;
export const useToolbars = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => layout,
  );
export function setToolbars(t: ToolbarLayout) {
  layout = { rows: t.rows, known: [...TOOLBAR_IDS] };
  try {
    localStorage.setItem(KEY, JSON.stringify(layout));
  } catch {
    /* not remembered */
  }
  subs.forEach((f) => f());
}
export const toggleToolbar = (id: ToolbarId) =>
  setToolbars(isShown(layout, id) ? hideToolbar(layout, id) : placeToolbar(layout, id, Math.max(0, layout.rows.length - 1), 99));
export const resetToolbars = () => setToolbars(clone(DEFAULT_TOOLBARS));
