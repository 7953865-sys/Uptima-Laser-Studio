// Material library: tested cut settings per machine, persisted in the app's
// data folder (materials.json, with a .bak of the previous save).
import { invoke } from "@tauri-apps/api/core";
import { MATERIALS } from "./materials";
import type { Dither, Layer, LayerMode, Machine } from "./types";
import { defaultSpeedUnit, fmtSpeed, type SpeedUnit, type Units } from "./units";

/** The parts of a layer a library entry stores (everything but identity). */
export type CutSettings = Omit<Layer, "id" | "name" | "color" | "enabled">;

export const SETTING_KEYS: (keyof CutSettings)[] = [
  "mode", "speed", "powerMax", "powerMin", "passes", "interval", "scanAngle", "dither", "bidir", "overscan", "overscanPct", "overscanAuto",
  "airAssist", "airLevel", "frequencyKhz", "pulseNs", "laserSource", "wobble", "wobbleSize", "wobbleStep",
  "tabs", "tabCount", "tabSize", "tabsSkipInner", "crosshatch", "offsetFill", "angleStep", "fillIndividually", "zOffset", "zStep", "outline", "outlineSpeed", "outlinePower", "ramp", "rampLength", "rampMin", "dotWidth", "halftoneCell", "halftoneAngle", "overcut", "startAtCorners", "cutDirection", "leadIn", "leadOut", "perforate", "perfCut", "perfSkip",
];

export interface MaterialEntry {
  id: string;
  material: string;
  /** mm; null when thickness doesn't matter (e.g. engraving) */
  thickness: number | null;
  /** what this setting does: Cut, Engrave, Score, Image, Mark… */
  operation: string;
  /** machine the settings were tuned on ("" = any) */
  machineId: string;
  machineName: string;
  settings: CutSettings;
  notes: string;
  /** confirmed on a real cut */
  tested: boolean;
  /** machines (ids) that list this entry in their Favorite Materials pulldown */
  favoriteFor?: string[];
  source: "user" | "import" | "lightburn" | "shared";
  created: string;
  updated: string;
}

export interface Library {
  version: 1;
  entries: MaterialEntry[];
}

export const emptyLibrary = (): Library => ({ version: 1, entries: [] });

let seq = Date.now() % 1e6;
/** Starred for this machine: shown in the layer's Favorite Materials pulldown. */
export const isFavorite = (e: Pick<MaterialEntry, "favoriteFor">, machineId: string | undefined) => !!machineId && !!e.favoriteFor?.includes(machineId);

export const entryId = () => `m${(seq++).toString(36)}`;

export function settingsOf(l: Layer): CutSettings {
  const s = {} as Record<string, unknown>;
  for (const k of SETTING_KEYS) s[k] = l[k];
  return s as CutSettings;
}

/** Keys where the layer no longer matches the entry it was applied from. */
export function differences(l: Layer, e: MaterialEntry): (keyof CutSettings)[] {
  return SETTING_KEYS.filter((k) => {
    const a = l[k], b = e.settings[k];
    if (b === undefined) return false; // entry saved before this setting existed
    return typeof a === "number" && typeof b === "number" ? Math.abs(a - b) > 1e-9 : a !== b;
  });
}

export const entryLabel = (e: Pick<MaterialEntry, "material" | "thickness" | "operation">, u: Units = "mm") =>
  `${e.material}${e.thickness != null ? ` · ${thicknessLabel(e.thickness, u)}` : ""} · ${e.operation}`;

/** "3 mm" / "0.118 in" */
export const thicknessLabel = (mm: number, u: Units = "mm") => (u === "in" ? `${(mm / 25.4).toFixed(3)} in` : `${mm} mm`);

export function summary(s: Partial<CutSettings>, u: Units = "mm", su: SpeedUnit = defaultSpeedUnit(u)): string {
  const sp = s.speed == null ? "?" : fmtSpeed(s.speed, su);
  const parts = [s.mode ?? "line", sp, `${s.powerMax ?? "?"}%`];
  if (s.passes && s.passes > 1) parts.push(`×${s.passes}`);
  if (s.mode && s.mode !== "line" && s.interval) parts.push(u === "in" ? `${(s.interval / 25.4).toFixed(4)} in` : `${s.interval} mm`);
  return parts.join(" · ");
}

// ---------------------------------------------------------------- persistence

export async function loadLibrary(): Promise<Library> {
  const raw = await invoke<string>("library_load");
  if (!raw.trim()) return emptyLibrary();
  const v = JSON.parse(raw) as Library;
  if (!Array.isArray(v.entries)) throw new Error("materials.json is not a material library");
  return { version: 1, entries: v.entries };
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pending: Library | null = null;
/** Debounced save; resolves to the file path. */
export function saveLibrary(lib: Library, onError: (e: string) => void) {
  pending = lib;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const l = pending!;
    pending = null;
    invoke<string>("library_save", { json: JSON.stringify(l, null, 1) }).catch((e) => onError(String(e)));
  }, 300);
}

// ---------------------------------------------------------------- starters

/** Built-in starting points (not machine-specific, read-only). */
export function starters(m: Machine | null): MaterialEntry[] {
  return MATERIALS.filter((p) => !m || p.kinds.includes(m.kind)).map((p, i) => {
    const [mat, op] = p.name.split(" — ");
    const th = mat.match(/(\d+(?:\.\d+)?)\s*mm/);
    return {
      id: `starter-${i}`,
      material: mat.replace(/\s*\d+(?:\.\d+)?\s*mm/, "").trim(),
      thickness: th ? parseFloat(th[1]) : null,
      operation: op ? op[0].toUpperCase() + op.slice(1) : "Setting",
      machineId: "",
      machineName: "Starter (any " + p.kinds.join("/") + ")",
      settings: { ...DEFAULT_SETTINGS, ...p.settings } as CutSettings,
      notes: "Starting point only — run a material test.",
      tested: false,
      source: "user",
      created: "",
      updated: "",
    };
  });
}

export const DEFAULT_SETTINGS: CutSettings = {
  mode: "line", speed: 10, powerMax: 50, powerMin: 0, passes: 1, interval: 0.1, scanAngle: 0, dither: "jarvis",
  bidir: true, overscan: 2.5, overscanPct: 2.5, airAssist: true, airLevel: 100, frequencyKhz: 30, pulseNs: 200, laserSource: "", wobble: false, wobbleSize: 0.3, wobbleStep: 0.1,
  tabs: false, tabCount: 4, tabSize: 0.5, tabsSkipInner: true, crosshatch: false, offsetFill: false, angleStep: 0, fillIndividually: false, zOffset: 0, zStep: 0, outline: false, outlineSpeed: 20, outlinePower: 40, ramp: false, rampLength: 1, rampMin: 0, dotWidth: 0, halftoneCell: 0.8, halftoneAngle: 45, overcut: 0, startAtCorners: false, cutDirection: "any", leadIn: 0, leadOut: true, perforate: false, perfCut: 2, perfSkip: 1,
};

// ---------------------------------------------------------------- import / export

export function exportJson(entries: MaterialEntry[]): string {
  return JSON.stringify({ app: "PiLight", kind: "material-library", version: 1, entries }, null, 1);
}

export function importJson(text: string): MaterialEntry[] {
  const v = JSON.parse(text);
  const list: MaterialEntry[] = Array.isArray(v) ? v : v.entries;
  if (!Array.isArray(list)) throw new Error("No material entries found in that file.");
  const now = new Date().toISOString();
  return list.map((e) => ({ ...e, id: entryId(), source: "import" as const, created: e.created || now, updated: now, settings: { ...DEFAULT_SETTINGS, ...e.settings } }));
}

/**
 * LightBurn .clb library (XML). Values are read tolerantly; entries come in
 * as *untested* so they get checked before trusting them.
 */
const decode = (t: string) =>
  t.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = decode(m[2]);
  return out;
}

export function importLightBurn(xml: string, machine: Machine | null): { entries: MaterialEntry[]; skipped: number } {
  if (!/<LightBurnLibrary\b/i.test(xml)) throw new Error("That doesn't look like a LightBurn library (.clb).");
  const now = new Date().toISOString();
  const out: MaterialEntry[] = [];
  let skipped = 0;
  for (const mm of xml.matchAll(/<Material\b([^>]*)>([\s\S]*?)<\/Material>/g)) {
    const material = attrs(mm[1]).name || "Material";
    for (const em of mm[2].matchAll(/<Entry\b([^>]*)>([\s\S]*?)<\/Entry>/g)) {
      const ea = attrs(em[1]);
      const thRaw = parseFloat(ea.Thickness ?? "");
      const thickness = isFinite(thRaw) && thRaw > 0 ? thRaw : null;
      const desc = ea.Desc || ea.NoThickTitle || "Setting";
      const cm = em[2].match(/<CutSetting(?:_Img)?\b([^>]*)>([\s\S]*?)<\/CutSetting(?:_Img)?>/);
      if (!cm) { skipped++; continue; }
      const v: Record<string, string> = {};
      for (const c of cm[2].matchAll(/<(\w+)\b([^>]*?)\/?>/g)) {
        const a = attrs(c[2]);
        if (a.Value != null) v[c[1].toLowerCase()] = a.Value;
      }
      const num = (k: string, d: number) => (v[k] != null && isFinite(parseFloat(v[k])) ? parseFloat(v[k]) : d);
      const bool = (k: string, d: boolean) => (v[k] == null ? d : v[k] === "1" || v[k].toLowerCase() === "true");
      const type = (attrs(cm[1]).type || "Cut").toLowerCase();
      const mode: LayerMode = type.includes("image") ? "image" : type === "cut" ? "line" : "fill";
      const ditherMap: Record<string, Dither> = {
        threshold: "threshold", ordered: "ordered", atkinson: "atkinson", dither: "floyd", floyd: "floyd",
        stucki: "stucki", jarvis: "jarvis", grayscale: "grayscale", "3dslice": "grayscale", newsprint: "halftone", halftone: "halftone",
      };
      const settings: CutSettings = {
        ...DEFAULT_SETTINGS,
        mode,
        speed: num("speed", 10),
        powerMax: num("maxpower", 50),
        powerMin: num("minpower", 0),
        passes: Math.max(1, Math.round(num("numpasses", 1))),
        interval: num("interval", 0.1),
        scanAngle: num("angle", 0),
        dither: ditherMap[(v["dithermode"] || "").toLowerCase()] ?? "jarvis",
        bidir: bool("bidir", true),
        // LightBurn: "overscanning" is a % of the speed; "overscandist" a distance in mm
        ...(v["overscandist"] != null
          ? { overscan: num("overscandist", 2.5), overscanPct: undefined }
          : { overscan: 2.5, overscanPct: num("overscanning", 2.5) }),
        airAssist: bool("airassist", true),
        frequencyKhz: v["frequency"] ? num("frequency", 30000) / 1000 : 30,
        pulseNs: num("qpulsewidth", 200),
      };
      out.push({
        id: entryId(),
        material,
        thickness,
        operation: desc,
        machineId: machine?.id ?? "",
        machineName: machine?.name ?? "",
        settings,
        notes: "Imported from LightBurn — check speed units and values before use.",
        tested: false,
        source: "lightburn",
        created: now,
        updated: now,
      });
    }
  }
  return { entries: out, skipped };
}
