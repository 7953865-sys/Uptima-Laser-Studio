// The Align / Calibrate burn: nine filled squares and the small marker (camSquares.ts) on a layer of their own, with a
// first setting for black scratch paper; on the Calibrate dialog's own page, removed again when it closes.
import { commit, getState, makeLayer, newId } from "./store";
import { squareBurn, squareLayout, squarePaths } from "./camSquares";
import type { Doc, Item, Layer, Machine } from "./types";

export const SQUARES_LAYER = "Alignment squares";

/** The squares' layer, with the first burn settings for this laser. */
export const squaresLayer = (m: Machine, at = 0): Layer =>
  makeLayer(at, { name: SQUARES_LAYER, color: "#ff00aa", passes: 1, ...squareBurn(m) });

/** The nine squares and the marker for this laser's bed, on `layerId`. */
export function squareItems(m: Machine, layerId: string): Item[] {
  return squarePaths(squareLayout(m.bedW, m.bedH)).map((pts, i) => ({
    kind: "vector",
    id: newId(),
    layerId,
    name: i < 9 ? `Alignment square ${i + 1}` : "Alignment square marker",
    paths: [{ closed: true, pts }],
  }));
}

/** The current page with the squares put in (replacing any there), its other shapes left as they are. */
export function withSquares(m: Machine): Doc {
  const doc = getState().doc;
  const layer = doc.layers.find((l) => l.name === SQUARES_LAYER) ?? squaresLayer(m, doc.layers.length);
  const layers = doc.layers.some((l) => l.id === layer.id) ? doc.layers : [...doc.layers, layer];
  return { ...doc, layers, items: [...doc.items.filter((i) => i.layerId !== layer.id), ...squareItems(m, layer.id)] };
}

/** Put the squares in the current design (CameraAlign: a camera over the bed) and make their layer current. */
export function addAlignSquares(m: Machine) {
  const doc = withSquares(m);
  commit(doc, { activeLayerId: doc.layers.find((l) => l.name === SQUARES_LAYER)!.id });
}

/** Take the squares out of the design again. */
export function removeAlignSquares() {
  const doc = getState().doc;
  const gone = new Set(doc.layers.filter((l) => l.name === SQUARES_LAYER || OLD_LAYERS.includes(l.name)).map((l) => l.id));
  if (gone.size) commit({ ...doc, layers: doc.layers.filter((l) => !gone.has(l.id)), items: doc.items.filter((i) => !gone.has(i.layerId)) });
}

const OLD_LAYERS = ["Camera alignment targets", "Camera alignment marks"];

// ---- the ruler test (gantries without a camera that can measure the burn; the user, 2026-12-08): one outlined square
// in the bed's middle, measured with a ruler, gives Scale X / Y

export const RULER_LAYER = "Ruler square";

/** The square's side: 100 mm, less on a small bed (60 % of its shorter side, in 10 mm steps, at least 20). */
export const rulerSide = (m: Pick<Machine, "bedW" | "bedH">) => Math.max(20, Math.min(100, Math.floor((0.6 * Math.min(m.bedW, m.bedH)) / 10) * 10));

/** The square's layer: the squares' first settings, burned as a line. */
export const rulerLayer = (m: Machine, at = 0): Layer =>
  makeLayer(at, { name: RULER_LAYER, color: "#ff00aa", passes: 1, ...squareBurn(m), mode: "line", fillIndividually: false });

/** The calibration page with just the ruler square: an outline, burned as a line. */
export function withRulerSquare(m: Machine): Doc {
  const doc = getState().doc;
  const layer = doc.layers.find((l) => l.name === RULER_LAYER) ?? rulerLayer(m, doc.layers.length);
  const s = rulerSide(m), x = m.bedW / 2 - s / 2, y = m.bedH / 2 - s / 2;
  const square: Item = {
    kind: "vector", id: newId(), layerId: layer.id, name: "Ruler square",
    paths: [{ closed: true, pts: [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }] }],
  };
  // the dialog's own page: the square and nothing else (a leftover page may still hold the camera's squares)
  return { ...doc, layers: [layer], items: [square] };
}

/** Scale X or Y (%) after a square asked `asked` mm measured `measured` mm, from the scale it was burned with. */
export const rulerScale = (pct: number, asked: number, measured: number) => Math.round(((1 + pct / 100) * (asked / measured) - 1) * 100 * 1000) / 1000;
