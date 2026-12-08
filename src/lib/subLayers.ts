// Sub-layers (LightBurn's; the user, 2026-12-08): more passes over a layer's objects, each with its own type and
// settings, run in order right after the layer itself. Engrave a shape on a Fill layer, then cut round it with a
// Line sub-layer. They live in `Layer.subs`; the layer list shows them as child rows under their layer.
//
// A sub-layer is addressed as "<layer id>~<sub-layer id>" (`subKey`): that's the active layer id while one is
// being edited, and the id its pass has in the job. Just before a job is planned, `expandSubLayers` turns each
// sub-layer into an ordinary layer straight after its parent, with copies of the parent's objects that it burns:
// shapes and text for Line and Fill, pictures for Image. Nothing past that point knows about sub-layers.
import type { Doc, Item, Layer, SubLayer } from "./types";

export const SUB_SEP = "~";
export const subKey = (layerId: string, subId: string) => `${layerId}${SUB_SEP}${subId}`;
export const isSubKey = (id: string) => id.includes(SUB_SEP);
export const splitKey = (id: string): [string, string | null] => {
  const i = id.indexOf(SUB_SEP);
  return i < 0 ? [id, null] : [id.slice(0, i), id.slice(i + 1)];
};

/** A sub-layer as a layer: its own settings, its parent's color, and the key it's known by. The same object until
 *  the sub-layer or its layer changes: store selectors (`useStore`) return it, and a new object on every read would
 *  re-render without end. */
const views = new WeakMap<SubLayer, { parent: Layer; view: Layer }>();
export function subAsLayer(parent: Layer, sub: SubLayer): Layer {
  const had = views.get(sub);
  if (had && had.parent === parent) return had.view;
  const view = { ...sub, id: subKey(parent.id, sub.id), color: parent.color, hidden: parent.hidden, locked: parent.locked };
  views.set(sub, { parent, view });
  return view;
}

/** A layer or sub-layer by its id or key, as a layer (sub-layers: see `subAsLayer`) */
export function findLayer(layers: Layer[], id: string): Layer | undefined {
  const [lid, sid] = splitKey(id);
  const l = layers.find((x) => x.id === lid);
  if (!l || sid == null) return l;
  const s = l.subs?.find((x) => x.id === sid);
  return s && subAsLayer(l, s);
}

/** "Layer 1" or "Layer 1 ▸ Cut round" */
export function fullName(layers: Layer[], id: string): string | undefined {
  const [lid, sid] = splitKey(id);
  const l = layers.find((x) => x.id === lid);
  if (!l || sid == null) return l?.name;
  const s = l.subs?.find((x) => x.id === sid);
  return s ? `${l.name} ▸ ${s.name}` : l.name;
}

/** The objects a sub-layer of this type burns: pictures for Image, shapes and text otherwise */
const burnsOn = (it: Item, mode: Layer["mode"]) => (mode === "image") === (it.kind === "image");

/** The design as the planner takes it: each sub-layer an ordinary layer right after its parent, with copies of the
 *  parent's objects it burns. A design without sub-layers comes back as it is. */
export function expandSubLayers<D extends Pick<Doc, "layers" | "items">>(doc: D): D {
  if (!doc.layers.some((l) => l.subs?.length)) return doc;
  const layers: Layer[] = [];
  const items: Item[] = [...doc.items];
  for (const l of doc.layers) {
    const { subs, ...main } = l;
    layers.push(main);
    for (const s of subs ?? []) {
      const sl = { ...subAsLayer(l, s), name: `${l.name} ▸ ${s.name}` };
      layers.push(sl);
      if (s.mode === "tool") continue;
      for (const it of doc.items) if (it.layerId === l.id && burnsOn(it, s.mode)) items.push({ ...it, id: `${it.id}${SUB_SEP}${s.id}`, layerId: sl.id });
    }
  }
  return { ...doc, layers, items };
}

/** Patch one sub-layer of a layer list (a new list; the same one if it isn't there) */
export function patchSub(layers: Layer[], key: string, patch: Partial<SubLayer>): Layer[] {
  const [lid, sid] = splitKey(key);
  return layers.map((l) => (l.id === lid && l.subs ? { ...l, subs: l.subs.map((s) => (s.id === sid ? { ...s, ...patch, id: s.id } : s)) } : l));
}

/** A sub-layer's settings from a whole layer (drops what a sub-layer doesn't have) */
export function toSub(l: Layer): SubLayer {
  const { subs: _s, color: _c, hidden: _h, locked: _l, ...rest } = l;
  return rest;
}
