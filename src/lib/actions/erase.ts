// The eraser: swipe over shapes and what it passes over goes (crates/core/src/erase.rs does the cutting).
import { api } from "../api";
import { t } from "../i18n";
import { getPrefs, setPrefs } from "../prefs";
import { commit, getState, inBurnOrder, newId, pickable, toast } from "../store";
import { hitDist, itemBox } from "../geom";
import type { Doc, Item, Pt, VectorItem } from "../types";

/** Make the eraser `k` times as wide, within reason (screen pixels). */
export function resizeEraser(k: number) {
  const p = getPrefs();
  setPrefs({ ...p, eraserSize: Math.min(200, Math.max(4, p.eraserSize * k)) });
}

// one swipe at a time: the next one starts from what the last one left
let turn: Promise<void> = Promise.resolve();

/** Erase along `line`, `width` mm wide. Across a shape it cuts a path with lines along both sides; along a line it
 *  only takes the line away. Hidden and locked layers are left alone, and so are pictures. */
export const eraseAlong = (line: Pt[], width: number) => (turn = turn.then(() => run(line, width)).catch((e) => toast(String(e), "error")));

/** The design's objects after a swipe, and the ids of those that came apart. Null when it touches nothing. Changes nothing. */
export async function erasedItems(doc: Doc, line: Pt[], width: number): Promise<{ items: Item[]; apart: Set<string> } | null> {
  // only what's near the swipe (the smoothed path strays a little from the hand's)
  const xs = line.map((p) => p.x), ys = line.map((p) => p.y), m = width;
  const x0 = Math.min(...xs) - m, x1 = Math.max(...xs) + m, y0 = Math.min(...ys) - m, y1 = Math.max(...ys) + m;
  const near = (i: VectorItem) => { const b = itemBox(i); return b.minX <= x1 && b.maxX >= x0 && b.minY <= y1 && b.maxY >= y0; };
  const there = doc.items.filter((i): i is VectorItem => i.kind === "vector" && pickable(i, doc));
  // and the other lines a shape it touches may be made of: gaps from earlier erasing are mended
  const isOpen = (i: VectorItem) => i.paths.some((p) => !p.closed);
  const open = new Set(there.filter((i) => isOpen(i) && near(i)).map((i) => i.layerId));
  const items = there.filter((i) => near(i) || (open.has(i.layerId) && isOpen(i)));
  // what's engraved inside its outline (also by a sub-layer) can be erased there
  const fill = new Set(doc.layers.filter((l) => l.mode === "fill" || l.subs?.some((s) => s.mode === "fill")).map((l) => l.id));
  const left = items.length ? await api.eraseShapes(items.map((i) => ({ paths: i.paths, filled: fill.has(i.layerId), layer: i.layerId })), line, width) : [];
  const now = new Map(items.map((it, k) => [it.id, left[k]] as const).filter(([, p]) => p));
  if (!now.size) return null;
  const apart = new Set<string>();
  const next = doc.items.flatMap((i): Item[] => {
    const e = now.get(i.id);
    if (!e || i.kind !== "vector") return [i];
    // no longer a rectangle, text or barcode with settings: just its outlines
    const { shape: _s, text: _t, barcode: _b, ...rest } = i;
    // each piece that came off is an object of its own (the user, 2026-12-16)
    if (e.pieces.length) apart.add(i.id);
    return [e.rest, ...e.pieces].filter((p) => p.length).map((paths, k) => ({ ...rest, id: k ? newId() : i.id, paths }));
  });
  return { items: next, apart };
}

async function run(line: Pt[], width: number) {
  const { doc } = getState();
  const e = await erasedItems(doc, line, width);
  if (!e) {
    const onPicture = inBurnOrder(doc).some((i) => i.kind === "image" && pickable(i, doc) && line.some((p) => hitDist(i, p, 0, true) != null));
    if (onPicture) toast(t("The eraser works on shapes, not pictures."));
    return;
  }
  const cur = getState();
  // something else changed the design in that moment: do it again on what's there now
  if (cur.doc !== doc) return run(line, width);
  const ids = new Set(e.items.map((i) => i.id));
  commit({ ...doc, items: e.items }, { selection: cur.selection.filter((id) => ids.has(id) && !e.apart.has(id)), nodeSel: [] });
}
