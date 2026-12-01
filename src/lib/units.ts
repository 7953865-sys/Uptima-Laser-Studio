// Display units. Everything inside the app (documents, the engine, saved
// files, material libraries) stays in millimetres and mm/s; only what the
// user sees and types is converted. Pure helpers take the units explicitly so
// they can be tested in node; the `ui*` wrappers read the current preference.

export type Units = "mm" | "in";

export const MM_PER_IN = 25.4;

/** The unit label shown for a field whose internal unit is `unit`. */
export function unitLabel(unit: string | undefined, u: Units): string | undefined {
  if (u === "mm" || !unit) return unit;
  if (unit === "mm") return "in";
  if (unit === "mm/s") return "in/min";
  return unit;
}

/** Internal value (mm or mm/s) → what the field shows. */
export function toDisplay(v: number, unit: string | undefined, u: Units): number {
  if (u === "mm") return v;
  if (unit === "mm") return v / MM_PER_IN;
  if (unit === "mm/s") return (v * 60) / MM_PER_IN;
  return v;
}

/** What the user typed → internal value. */
export function fromDisplay(v: number, unit: string | undefined, u: Units): number {
  if (u === "mm") return v;
  if (unit === "mm") return v * MM_PER_IN;
  if (unit === "mm/s") return (v * MM_PER_IN) / 60;
  return v;
}

const NICE = [0.0001, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100];

/** A round step size close to `raw` (arrow-key / spinner steps in the shown units). */
export function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  let best = NICE[0];
  for (const n of NICE) if (Math.abs(Math.log(n / raw)) < Math.abs(Math.log(best / raw))) best = n;
  return best;
}

/** Decimal places to show for a converted field. */
export function displayDigits(unit: string | undefined, u: Units): number {
  if (u === "in" && unit === "mm") return 4;
  if (u === "in" && unit === "mm/s") return 1;
  return 3;
}

/** "12.5 mm" / "0.492 in" for read-only text. */
export function fmtLenU(mm: number, u: Units, digits?: number): string {
  if (u === "in") return `${(mm / MM_PER_IN).toFixed(digits ?? 3)} in`;
  return `${mm.toFixed(digits ?? 1)} mm`;
}

/** "300 × 200 mm" / "11.81 × 7.87 in". */
export function fmtSizeU(w: number, h: number, u: Units, digits?: number): string {
  if (u === "in") return `${(w / MM_PER_IN).toFixed(digits ?? 2)} × ${(h / MM_PER_IN).toFixed(digits ?? 2)} in`;
  return `${w.toFixed(digits ?? 0)} × ${h.toFixed(digits ?? 0)} mm`;
}

/** "a × b × c mm" / "… in" for box sizes. */
export function fmtDimsU(dims: number[], u: Units): string {
  return u === "in" ? `${dims.map((d) => (d / MM_PER_IN).toFixed(2)).join(" × ")} in` : `${dims.map((d) => d.toFixed(1)).join(" × ")} mm`;
}

/** Grid snapping pitch in mm: 1 mm, or 1/16 in. */
export const snapPitch = (u: Units) => (u === "in" ? MM_PER_IN / 16 : 1);

/**
 * Ruler / grid spacing (mm) for the current zoom (`pxPerMm`): minor grid lines
 * at least ~14 px apart, labels at least ~60 px apart, on round numbers of the
 * shown unit.
 */
export function rulerSteps(pxPerMm: number, u: Units): { minor: number; major: number; label: number; scale: number } {
  const unitMm = u === "in" ? MM_PER_IN : 1;
  const pxPerUnit = pxPerMm * unitMm;
  const ladder = u === "in" ? [0.125, 0.25, 0.5, 1, 2, 5, 10, 20] : [1, 2, 5, 10, 20, 50, 100, 200, 500];
  const pick = (minPx: number) => ladder.find((s) => s * pxPerUnit >= minPx) ?? ladder[ladder.length - 1];
  const minor = pick(14);
  const label = pick(60);
  // majors every 5 minors (mm) / every whole inch-ish
  const major = u === "in" ? Math.max(1, label) : Math.max(minor * 5, label);
  return { minor: minor * unitMm, major: major * unitMm, label: label * unitMm, scale: 1 / unitMm };
}
