// Art library: the user's own reusable designs (logos, jigs, borders…),
// shared by every project. Entries store their objects moved so the top-left
// corner sits at (0, 0), plus the pictures they use, so they can be dropped
// anywhere. Kept in artlib.json in the app data folder.
import type { Item, Layer } from "./types";
import { freshGroups, noGroups, pushGroup } from "./groups";
import { freeLayerColor } from "./layerColors";

export interface ArtEntry {
  id: string;
  name: string;
  /** objects at the origin */
  items: Item[];
  /** the layers they were on (settings travel with the art) */
  layers: Layer[];
  /** image id → data URL for any pictures */
  images: Record<string, string>;
  width: number;
  height: number;
  savedAt: number;
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };

/** Move items so their box starts at (0, 0) (`move` is the app's translate). */
export function normalize(items: Item[], box: Box, move: (it: Item, dx: number, dy: number) => Item) {
  return { items: items.map((it) => move(it, -box.minX, -box.minY)), width: box.maxX - box.minX, height: box.maxY - box.minY };
}

/**
 * Items to add for an entry: fresh ids, groups kept together (as a new group
 * when there are several objects), layers matched by name to the project's or
 * added, placed with the top-left at (x, y).
 */
export function placeEntry(
  e: ArtEntry,
  projectLayers: Layer[],
  x: number,
  y: number,
  move: (it: Item, dx: number, dy: number) => Item,
  newId: (p?: string) => string,
  makeLayer: (i: number, over: Partial<Layer>) => Layer,
): { items: Item[]; layers: Layer[] } {
  const layers = [...projectLayers];
  const layerMap = new Map<string, string>();
  for (const l of e.layers) {
    const match = layers.find((p) => p.name === l.name && p.mode === l.mode);
    if (match) layerMap.set(l.id, match.id);
    else {
      const { id: _id, ...settings } = l;
      const added = makeLayer(layers.length, { ...settings, color: freeLayerColor(layers, settings.color) });
      layers.push(added);
      layerMap.set(l.id, added.id);
    }
  }
  const outer = e.items.length > 1 ? newId("g") : undefined;
  // the art's own groups stay inside (with fresh ids, so two placements never share a group)
  const placed = freshGroups(e.items.map((it) => {
    const moved = move(structuredClone(it), x, y);
    return { ...moved, id: newId(), layerId: layerMap.get(it.layerId) ?? projectLayers[0]?.id ?? it.layerId } as Item;
  }));
  const items = outer ? placed.map((it) => pushGroup(it, outer)) : placed.map(noGroups);
  return { items, layers };
}

/** Case-insensitive search on names (every word must match). */
export function searchArt(entries: ArtEntry[], q: string): ArtEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((e) => words.every((w) => e.name.toLowerCase().includes(w)));
}
