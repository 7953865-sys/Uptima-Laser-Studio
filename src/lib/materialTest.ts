// Material test grids: one setting changes down the rows, another across the
// columns; every cell gets its own layer so it burns with its own values.
// Pure functions only, so they can be tested in node.
import type { Layer, LayerMode } from "./types";
import { fmtSpeed, type SpeedUnit } from "./units";

export type TestParam = "speed" | "power" | "interval" | "passes" | "frequency";

export const PARAM_INFO: Record<TestParam, { label: string; unit: string; key: keyof Layer; integer?: boolean }> = {
  speed: { label: "Speed", unit: "mm/s", key: "speed" },
  power: { label: "Power", unit: "%", key: "powerMax" },
  interval: { label: "Line interval", unit: "mm", key: "interval" },
  passes: { label: "Passes", unit: "×", key: "passes", integer: true },
  frequency: { label: "Frequency", unit: "kHz", key: "frequencyKhz" },
};

export interface Axis {
  param: TestParam;
  from: number;
  to: number;
  count: number;
}

export interface TestSpec {
  rows: Axis;
  cols: Axis;
  mode: LayerMode;
  /** settings for whatever isn't being varied */
  base: { speed: number; power: number; interval: number; passes: number; frequency: number };
  cell: number;
  gap: number;
  /** top-left of the grid (labels sit above and to the left of it) */
  x: number;
  y: number;
  labels: boolean;
  /** label text height, mm */
  labelSize: number;
}

/** Evenly spaced values from `from` to `to` (rounded sensibly; integers for passes). */
export function axisValues(a: Axis): number[] {
  const n = Math.max(1, Math.round(a.count));
  const vals = Array.from({ length: n }, (_, i) => (n === 1 ? a.from : a.from + ((a.to - a.from) * i) / (n - 1)));
  const int = PARAM_INFO[a.param].integer;
  return vals.map((v) => (int ? Math.max(1, Math.round(v)) : Math.round(v * 1000) / 1000));
}

/** A value as written on the test card; speeds in the laser's speed unit (stored in mm/s). */
export const fmtValue = (p: TestParam, v: number, su: SpeedUnit = "mm/s") =>
  p === "speed" ? fmtSpeed(v, su).split(" ")[0]
  : p === "interval" && su.startsWith("in") ? String(+(v / 25.4).toFixed(4))
  : `${v}${p === "power" ? "%" : p === "passes" ? "×" : ""}`;

export interface CellPlan {
  row: number;
  col: number;
  x: number;
  y: number;
  /** layer settings for this cell */
  settings: Partial<Layer>;
  name: string;
}

export interface LabelPlan {
  text: string;
  /** top-left of the text */
  x: number;
  y: number;
}

export function planTest(s: TestSpec, su: SpeedUnit = "mm/s"): { cells: CellPlan[]; labels: LabelPlan[]; width: number; height: number } {
  const rv = axisValues(s.rows), cv = axisValues(s.cols);
  const ri = PARAM_INFO[s.rows.param], ci = PARAM_INFO[s.cols.param];
  const baseSettings: Partial<Layer> = {
    mode: s.mode,
    speed: s.base.speed,
    powerMax: s.base.power,
    interval: s.base.interval,
    passes: s.base.passes,
    frequencyKhz: s.base.frequency,
  };
  const pitch = s.cell + s.gap;
  const cells: CellPlan[] = [];
  rv.forEach((r, i) =>
    cv.forEach((c, j) => {
      const settings = { ...baseSettings, [ri.key]: r, [ci.key]: c } as Partial<Layer>;
      cells.push({
        row: i,
        col: j,
        x: s.x + j * pitch,
        y: s.y + i * pitch,
        settings,
        name: `Test ${ri.label.toLowerCase()} ${fmtValue(s.rows.param, r, su)} · ${ci.label.toLowerCase()} ${fmtValue(s.cols.param, c, su)}`,
      });
    }),
  );
  const labels: LabelPlan[] = [];
  if (s.labels) {
    const h = s.labelSize;
    // column values above each column, row values to the left of each row, axis names in the corner
    cv.forEach((c, j) => labels.push({ text: fmtValue(s.cols.param, c, su), x: s.x + j * pitch, y: s.y - h * 1.8 }));
    rv.forEach((r, i) => labels.push({ text: fmtValue(s.rows.param, r, su), x: s.x - h * 4.2, y: s.y + i * pitch + (s.cell - h) / 2 }));
    labels.push({ text: `${ci.label} →`, x: s.x, y: s.y - h * 3.8 });
    labels.push({ text: `${ri.label} ↓`, x: s.x - h * 4.2, y: s.y - h * 1.8 });
  }
  return { cells, labels, width: cv.length * pitch - s.gap, height: rv.length * pitch - s.gap };
}

/** Sensible starting ranges for each setting. */
export function defaultAxis(p: TestParam, galvo: boolean): Axis {
  switch (p) {
    case "speed": return galvo ? { param: p, from: 250, to: 2000, count: 5 } : { param: p, from: 50, to: 400, count: 5 };
    case "power": return { param: p, from: 20, to: 100, count: 5 };
    case "interval": return galvo ? { param: p, from: 0.01, to: 0.05, count: 5 } : { param: p, from: 0.05, to: 0.25, count: 5 };
    case "passes": return { param: p, from: 1, to: 4, count: 4 };
    case "frequency": return { param: p, from: 20, to: 100, count: 5 };
  }
}
