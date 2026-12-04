// Every layer on a page has a colour of its own: the colour is how a shape shows which layer it's
// on, so two layers sharing one can't be told apart. Pages are designs of their own, so the same
// colour may be used again on another page.

import { LAYER_COLORS } from "./materials";
import { LB_COLORS } from "./lbrn";
import type { Doc, Layer } from "./types";

/** A colour in one spelling (`#rrggbb`, lower case) so `#F00`, `#ff0000` and `#FF0000` match. */
export function normColor(c: string): string {
  let s = c.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) s = `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return s;
}

/** The colours offered in the layer colour picker: PiLight's own, then LightBurn's. */
export const PICKER_COLORS: string[] = [...new Set([...LAYER_COLORS, ...LB_COLORS].map(normColor))];

/** The order new layers take colours in: every second picker colour from the top (1st, 3rd, 5th…);
 * at the end, back to the top for the first one not yet taken (the 2nd) and every second from
 * there again, and so on until every colour has had its turn. */
export const NEW_LAYER_ORDER: string[] = (() => {
  const order: number[] = [];
  const taken = new Set<number>();
  while (taken.size < PICKER_COLORS.length) {
    let i = 0;
    while (taken.has(i)) i++;
    for (; i < PICKER_COLORS.length; i += 2) if (!taken.has(i)) { taken.add(i); order.push(i); }
  }
  return order.map((i) => PICKER_COLORS[i]);
})();

/** The layer (other than `exceptId`) that already has colour `c`, if any. */
export function layerWithColor(layers: Layer[], c: string, exceptId?: string): Layer | undefined {
  const n = normColor(c);
  return layers.find((l) => l.id !== exceptId && normColor(l.color) === n);
}

function hslHex(h: number, s: number, l: number): string {
  const f = (k: number) => {
    const a = s * Math.min(l, 1 - l);
    const v = l - a * Math.max(-1, Math.min((k + h / 30) % 12 - 3, 9 - ((k + h / 30) % 12), 1));
    return Math.round(v * 255).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** A colour no layer in `layers` has: `preferred` if it's free, else the next free one in the
 * new-layer order, else a generated one. */
export function freeLayerColor(layers: Layer[], preferred?: string): string {
  const used = new Set(layers.map((l) => normColor(l.color)));
  if (preferred && !used.has(normColor(preferred))) return preferred;
  const pick = NEW_LAYER_ORDER.find((c) => !used.has(c));
  if (pick) return pick;
  for (let i = 0; ; i++) {
    const c = hslHex((i * 137.508) % 360, 0.75, 0.35 + ((i * 7) % 4) * 0.1);
    if (!used.has(c)) return c;
  }
}

/** The layers with any repeated colour changed to a free one (the first layer with a colour keeps
 * it, so a layer just added is the one that changes). The same array back when nothing repeats. */
export function uniqueLayerColors(layers: Layer[]): Layer[] {
  const seen = new Set<string>();
  let dup = false;
  for (const l of layers) {
    const n = normColor(l.color);
    if (seen.has(n)) { dup = true; break; }
    seen.add(n);
  }
  if (!dup) return layers;
  const out: Layer[] = [];
  for (const l of layers) {
    out.push(layerWithColor(out, l.color) ? { ...l, color: freeLayerColor([...out, ...layers]) } : l);
  }
  return out;
}

/** The design with its layers' colours made unique (the same doc back when they already are). */
export function withUniqueColors(doc: Doc): Doc {
  const layers = uniqueLayerColors(doc.layers);
  return layers === doc.layers ? doc : { ...doc, layers };
}
