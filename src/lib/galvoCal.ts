// Galvo field calibration, UI side: the card to burn as a design, and whether a saved calibration
// still matches the laser's settings. The fitting and photo reading are in Rust
// (`crates/core/src/galvo_cal.rs`); the dialog is `src/ui/GalvoCalibrate.tsx`.
import type { Doc, FieldCorrection, Layer, Machine, Path, VectorItem } from "./types";

export interface CalLayout { n: number; hx: number; hy: number; cx: number; cy: number }
export interface CalCard { layout: CalLayout; paths: Path[]; outline: [number, number][]; short: boolean }
/** a ruler's six lengths between the burned crosses, mm (down: top-left to bottom-right; up: bottom-left to top-right) */
export interface RulerLengths { top: number; right: number; bottom: number; left: number; down: number; up: number }
export interface PhotoDot { i: number; j: number; x: number; y: number; sx: number; sy: number }
export interface PhotoRead {
  width: number;
  height: number;
  /** straightened by the printed sheet (false: by the burned crosses, less exact; needs the left edge) */
  sheet: boolean;
  printed: [number, number][];
  cameraRmsMm: number;
  corners: [number, number][];
  dots: PhotoDot[];
  missing: [number, number][];
  /** a flatbed scan: true to size, no ruler reading */
  scan?: boolean;
}
/** `paper`: the paper size the printed sheet was found on, when it isn't the one chosen (the photo was read with it) */
export interface CalPhoto { read: PhotoRead; preview: string; previewW: number; previewH: number; paper?: Paper | null; dpi?: number | null }
export interface CalPoint { i: number; j: number; asked: [number, number]; landed: [number, number] }
export interface CalFit { correction: FieldCorrection; points: CalPoint[] }

/** Paper sizes PiLight's calibration sheet comes in. */
export type Paper = "a4" | "letter" | "a3" | "tabloid";
export const PAPERS: [Paper, string][] = [["a4", "A4"], ["letter", "Letter"], ["a3", "A3"], ["tabloid", "Tabloid"]];
/** Letter where it's the usual paper (US, Canada, Mexico, Philippines…), else A4. */
export function defaultPaper(): Paper {
  const lang = (typeof navigator !== "undefined" && navigator.language) || "";
  return /-(US|CA|MX|PH|CL|CO|VE)$/i.test(lang) ? "letter" : "a4";
}

/** The settings a calibration depends on: changing any of them means calibrating again. */
export function calBasis(m: Machine): string {
  const g = m.galvo;
  if (!g) return "";
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const ax = (a: { reverse: boolean; scale: number; bulge: number; skew: number; trapezoid: number }) =>
    [a.reverse ? 1 : 0, r(a.scale), r(a.bulge), r(a.skew), r(a.trapezoid)].join(",");
  const parts = [r(m.bedW), r(m.bedH), r(g.offsetX), r(g.offsetY), r(g.angle), g.galvo2IsX ? 1 : 0, ax(g.galvo1), ax(g.galvo2)];
  // JCZ lasers: the lens field and the manufacturer's lens corrections change where everything lands too (added
  // only when set, so calibrations made before keep matching)
  // "cor2": the table read as LightBurn does (2026-12-04); calibrations made over the earlier reading need redoing
  if (g.fieldSize || g.cor) parts.push(`field ${r(g.fieldSize ?? 0)}`, `cor2 ${g.cor ? r(g.cor.unitsPerMm) + ":" + g.cor.dx.length : "none"}`);
  return parts.join("|");
}

/** A saved calibration made with other settings than the laser has now. */
export const calStale = (m: Machine) => !!m.galvo?.correction && m.galvo.correction.basis !== calBasis(m);

/** The laser as it burns with no calibration (for burning a new card). */
/** The laser with its rotary off: calibration burns on the flat bed must never be split into rotary strips (the
 *  Omni 1's lens test, rotary still on, burned all nine rows on one line; the user, 2026-12-10). */
export const flat = (m: Machine): Machine => (m.rotary?.enabled ? { ...m, rotary: { ...m.rotary, enabled: false } } : m);
export const uncalibrated = (m: Machine): Machine => flat(m.galvo ? { ...m, galvo: { ...m.galvo, correction: null } } : m);

/** The card as a one-layer design (line layer at the given power %, speed mm/s). */
export function calDoc(card: CalCard, layer: Layer): Doc {
  const item: VectorItem = { kind: "vector", id: "galvo-cal", layerId: layer.id, name: "Calibration card", paths: card.paths };
  return { layers: [layer], items: [item] };
}
