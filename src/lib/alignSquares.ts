// The Align tool's burn: nine filled squares and the small marker (camSquares.ts) on a layer of their own, with a
// first setting for black scratch paper by the kind of laser; taken out of the design again after aligning.
import { commit, getState, makeLayer, newId } from "./store";
import { squareBurn, squareLayout, squarePaths, type SquareLayout } from "./camSquares";
import type { Item, Machine } from "./types";

export const SQUARES_LAYER = "Alignment squares";
const OLD_LAYERS = ["Camera alignment targets", "Camera alignment marks"];

/** Put the squares in the design (replacing any from before) and make their layer the current one. */
export function addAlignSquares(m: Machine): SquareLayout {
  const L = squareLayout(m.bedW, m.bedH);
  const doc = getState().doc;
  const gone = new Set(doc.layers.filter((l) => l.name === SQUARES_LAYER || OLD_LAYERS.includes(l.name)).map((l) => l.id));
  const layer = makeLayer(doc.layers.length, { name: SQUARES_LAYER, color: "#ff00aa", mode: "fill", passes: 1, ...squareBurn(m) });
  const items: Item[] = squarePaths(L).map((pts, i) => ({
    kind: "vector",
    id: newId(),
    layerId: layer.id,
    name: i < 9 ? `Alignment square ${i + 1}` : "Alignment square marker",
    paths: [{ closed: true, pts }],
  }));
  commit(
    { layers: [...doc.layers.filter((l) => !gone.has(l.id)), layer], items: [...doc.items.filter((it) => !gone.has(it.layerId)), ...items] },
    { activeLayerId: layer.id },
  );
  return L;
}

/** Take the squares (and older alignment targets) out of the design. */
export function removeAlignSquares() {
  const doc = getState().doc;
  const gone = new Set(doc.layers.filter((l) => l.name === SQUARES_LAYER || OLD_LAYERS.includes(l.name)).map((l) => l.id));
  if (gone.size) commit({ layers: doc.layers.filter((l) => !gone.has(l.id)), items: doc.items.filter((i) => !gone.has(i.layerId)) });
}
