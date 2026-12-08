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
