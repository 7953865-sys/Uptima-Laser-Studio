// UI themes. A theme is a name, light or dark, and a colour for each of the
// variables below. Built-in themes live here; your own are JSON files in the
// app's "themes" folder (see docs/THEMES.md). Missing colours fall back to the
// theme named in "base".
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Every themeable colour, with what it paints (also the docs' reference table). */
export const THEME_VARS: [string, string][] = [
  ["bg", "Window background, and the inside of text boxes and fields"],
  ["panel", "Toolbars, side panels, dialogs and pop-ups"],
  ["panel-2", "Raised controls on panels: buttons, the open tab, hovered rows"],
  ["line", "Borders and dividers"],
  ["inset", "Recessed wells: the layer list, layer settings, console, dialog bodies"],
  ["well", "Picture areas inside dialogs (box maker preview, camera view)"],
  ["text", "Main text"],
  ["muted", "Secondary text, labels and hints"],
  ["accent", "Focus rings, hovered borders, links and highlights"],
  ["accent-2", "Second highlight: warnings, changed values, machine origin"],
  ["laser", "Laser-on colour in previews"],
  ["go", "Success and Start: borders, ticks, connected dot"],
  ["go-bg", "Fill of the Start button and done steps"],
  ["danger", "Errors and Stop: borders and text"],
  ["danger-bg", "Fill of Stop / Delete buttons and error messages"],
  ["on-strong", "Text on the go-bg and danger-bg fills"],
  ["star", "Favourite-material stars"],
  ["air", "Air assist on, in the layer list (kept apart from the green output dot)"],
  ["sel", "Fill of selected things: the current tool, toolbar toggles, primary buttons"],
  ["sel-line", "Border of selected things"],
  ["sel-text", "Text and icons on the sel fill"],
  ["canvas-bg", "Around the work area on the design canvas"],
  ["bed", "The work area itself"],
  ["grid", "Minor grid lines"],
  ["grid-major", "Major grid lines and the work-area border"],
  ["canvas-ink", "Strong marks on the canvas (selected nodes)"],
  ["overlay", "See-through panels over the canvas (coordinates, virtual laser help); use rgba()"],
  ["shadow", "Drop shadows under pop-ups and dialogs; use rgba()"],
  ["scrim", "Dimming behind a dialog; use rgba()"],
  ["console-text", "Replies from the machine in the console"],
  ["brand-pi", "The “Pi” of the PiLight word mark"],
  ["brand-light", "The “Light” of the PiLight word mark"],
  ["brand-outline", "Outline round “Light”: a width and colour such as 0.7px #000, or 0 transparent"],
];

export interface Theme {
  id: string;
  name: string;
  dark: boolean;
  /** variable name (without "--") → CSS colour */
  colors: Record<string, string>;
  /** where it came from: built in, or the custom file's name */
  source?: string;
}

const PILIGHT: Theme = {
  id: "pilight",
  name: "PiLight",
  dark: false,
  colors: {
    bg: "#eef1f2", panel: "#ffffff", "panel-2": "#e9edef", line: "#d3d9dc", inset: "#f5f7f8", well: "#e4e9eb",
    text: "#1c2226", muted: "#637078", accent: "#46636f", "accent-2": "#b98a10", laser: "#e0621c",
    go: "#2e9b4f", "go-bg": "#2e9b4f", danger: "#cf3f3f", "danger-bg": "#cf3f3f", "on-strong": "#ffffff", star: "#e0ad20", air: "#2a86c8",
    sel: "#637c87", "sel-line": "#4f6873", "sel-text": "#ffffff",
    "canvas-bg": "#e3e8ea", bed: "#ffffff", grid: "#edf0f2", "grid-major": "#d5dce0", "canvas-ink": "#1c2226",
    overlay: "rgba(255, 255, 255, 0.92)", shadow: "rgba(28, 40, 48, 0.2)", scrim: "rgba(28, 40, 48, 0.35)",
    "console-text": "#33414a", "brand-pi": "#637c87", "brand-light": "#ffd97d", "brand-outline": "0.7px #1c2226",
  },
};

export const BUILTIN_THEMES: Theme[] = [
  PILIGHT,
  {
    id: "pilight-dark",
    name: "PiLight Dark",
    dark: true,
    colors: {
      bg: "#0d0d0d", panel: "#161717", "panel-2": "#212324", line: "#303436", inset: "#0a0a0a", well: "#0f1011",
      text: "#f1f2f2", muted: "#9aa3a7", accent: "#93aeb8", "accent-2": "#ffd97d", laser: "#ff7a2a",
      go: "#3fbf68", "go-bg": "#22783f", danger: "#ef5a5a", "danger-bg": "#6a1f24", "on-strong": "#ffffff", star: "#ffd97d", air: "#5bb4f0",
      sel: "#637c87", "sel-line": "#7d97a2", "sel-text": "#ffffff",
      "canvas-bg": "#080808", bed: "#141516", grid: "#1c1e1f", "grid-major": "#2e3335", "canvas-ink": "#ffffff",
      overlay: "rgba(13, 13, 13, 0.88)", shadow: "rgba(0, 0, 0, 0.55)", scrim: "rgba(0, 0, 0, 0.6)",
      "console-text": "#c9cfd2", "brand-pi": "#8fa6b0", "brand-light": "#ffd97d", "brand-outline": "0 transparent",
    },
  },
  {
    id: "midnight",
    name: "Midnight Blue",
    dark: true,
    colors: {
      bg: "#0a1626", panel: "#0f1f35", "panel-2": "#142843", line: "#213a5c", inset: "#060e19", well: "#08121f",
      text: "#e6eef9", muted: "#8ea3bf", accent: "#6da7ec", "accent-2": "#e5b225", laser: "#ff7a2a",
      go: "#2fbf5a", "go-bg": "#1d7f3d", danger: "#ef5a5a", "danger-bg": "#6a1f24", "on-strong": "#ffffff", star: "#f5c542", air: "#7cc8ff",
      sel: "#184f95", "sel-line": "#2a67b5", "sel-text": "#ffffff",
      "canvas-bg": "#08121f", bed: "#101f33", grid: "#172b45", "grid-major": "#24446b", "canvas-ink": "#ffffff",
      overlay: "rgba(8, 18, 31, 0.85)", shadow: "rgba(0, 0, 0, 0.5)", scrim: "rgba(3, 8, 16, 0.6)",
      "console-text": "#b9c6d8", "brand-pi": "#8fa6b0", "brand-light": "#ffd97d", "brand-outline": "0 transparent",
    },
  },
  {
    id: "high-contrast",
    name: "High Contrast",
    dark: false,
    colors: {
      bg: "#ffffff", panel: "#ffffff", "panel-2": "#f0f0f0", line: "#000000", inset: "#ffffff", well: "#f4f4f4",
      text: "#000000", muted: "#333333", accent: "#0040c0", "accent-2": "#8a5a00", laser: "#d1400a",
      go: "#006b26", "go-bg": "#006b26", danger: "#b00000", "danger-bg": "#b00000", "on-strong": "#ffffff", star: "#8a5a00", air: "#0060a8",
      sel: "#000000", "sel-line": "#000000", "sel-text": "#ffffff",
      "canvas-bg": "#d9d9d9", bed: "#ffffff", grid: "#e6e6e6", "grid-major": "#9a9a9a", "canvas-ink": "#000000",
      overlay: "rgba(255, 255, 255, 0.96)", shadow: "rgba(0, 0, 0, 0.35)", scrim: "rgba(0, 0, 0, 0.45)",
      "console-text": "#000000", "brand-pi": "#3e5560", "brand-light": "#ffd97d", "brand-outline": "0.8px #000000",
    },
  },
];

export const DEFAULT_THEME = "pilight";
/** Pseudo-theme: PiLight in light mode, PiLight Dark in dark mode. */
export const SYSTEM_THEME = "system";

// ---------------------------------------------------------------- custom themes

let custom: Theme[] = [];
let problems: string[] = [];
const subs = new Set<() => void>();
let seq = 0;
const emit = () => { seq++; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => subs.delete(f); };
/** Re-render when the theme or the list of themes changes (canvases read colours while drawing). */
export const useThemeSeq = () => useSyncExternalStore(subscribe, () => seq);

export const allThemes = (): Theme[] => [...BUILTIN_THEMES, ...custom];
export const themeProblems = () => problems;

const COLOR_OK = (v: string) => typeof CSS === "undefined" || CSS.supports("color", v) || /^[\d.]+px\s|^0\s/.test(v);

/** Turn a theme file's JSON into a Theme, or explain what's wrong with it. */
export function parseThemeFile(file: string, json: string): Theme | string {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(json);
  } catch (e) {
    return `${file}: not valid JSON (${e instanceof Error ? e.message : e})`;
  }
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : file.replace(/\.json$/i, "");
  const base = BUILTIN_THEMES.find((t) => t.id === raw.base) ?? (raw.dark ? BUILTIN_THEMES[1] : PILIGHT);
  const colors: Record<string, string> = { ...base.colors };
  const given = (raw.colors ?? {}) as Record<string, unknown>;
  const known = new Set(THEME_VARS.map(([k]) => k));
  const bad: string[] = [];
  for (const [k0, v] of Object.entries(given)) {
    const k = k0.replace(/^--/, "");
    if (!known.has(k)) bad.push(`unknown colour "${k0}"`);
    else if (typeof v !== "string" || !COLOR_OK(v)) bad.push(`"${k0}": ${JSON.stringify(v)} isn't a colour`);
    else colors[k] = v;
  }
  if (bad.length) return `${file}: ${bad.join("; ")}`;
  return {
    id: `custom:${file}`,
    name,
    dark: typeof raw.dark === "boolean" ? raw.dark : base.dark,
    colors,
    source: file,
  };
}

/** Read the theme files from the app's themes folder. */
export async function loadCustomThemes() {
  try {
    const files = await invoke<[string, string][]>("themes_list");
    const parsed = files.map(([f, j]) => parseThemeFile(f, j));
    custom = parsed.filter((t): t is Theme => typeof t !== "string");
    problems = parsed.filter((t): t is string => typeof t === "string");
  } catch {
    custom = [];
  }
  emit();
}

// ---------------------------------------------------------------- applying

const systemDark = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;

export function resolveTheme(id: string): Theme {
  if (id === SYSTEM_THEME) return systemDark() ? BUILTIN_THEMES[1] : PILIGHT;
  return allThemes().find((t) => t.id === id) ?? PILIGHT;
}

let current = DEFAULT_THEME;
export function applyTheme(id: string) {
  current = id;
  paint(resolveTheme(id));
}

/** Show a theme that isn't saved yet (the theme editor's live preview). */
export const previewTheme = (t: Theme) => paint(t);

function paint(t: Theme) {
  const root = document.documentElement.style;
  for (const [k] of THEME_VARS) root.setProperty(`--${k}`, t.colors[k] ?? PILIGHT.colors[k]);
  root.setProperty("color-scheme", t.dark ? "dark" : "light");
  document.documentElement.dataset.theme = t.dark ? "dark" : "light";
  emit();
}

// follow the system when the theme is "Match system"
if (typeof window !== "undefined")
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
    if (current === SYSTEM_THEME) applyTheme(current);
  });

/** A theme as a file people can start from (every colour written out). */
export function themeFileJson(t: Theme, name = `${t.name} (my copy)`): string {
  return JSON.stringify({ name, base: BUILTIN_THEMES.some((b) => b.id === t.id) ? t.id : undefined, dark: t.dark, colors: t.colors }, null, 2) + "\n";
}

/** Read a CSS colour variable (for canvases). */
export const themeColor = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
