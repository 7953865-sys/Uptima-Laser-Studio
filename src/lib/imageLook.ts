// How each picture is drawn on the work area: with its adjustments and the layer's image mode
// applied, from the same preview the Adjust Image dialog uses (Rust imgpreview.rs). It's drawn at
// the picture's own resolution, not the layer's line interval, so a coarse interval (which only
// matters to the laser) doesn't make the design look blocky.
// Made in the background, one at a time; until a picture's newest look is ready, its last one
// (or the plain picture) is drawn.
import { api } from "./api";
import { setState } from "./store";
import type { ImageItem, Layer } from "./types";

/** dots per picture on the work area (bigger jobs are shown a little coarser) */
const DISPLAY_DOTS = 1_500_000;

type Look = { key: string; canvas: HTMLCanvasElement; cols: number };
const looks = new Map<string, Look>(); // item id → newest finished look
const wanted = new Map<string, { key: string; item: ImageItem; layer: Layer }>();
let busy = false;

/** What changes a picture's look (not where it is). */
function keyOf(it: ImageItem, l: Layer): string {
  return JSON.stringify([
    it.imageId, it.w, it.h, it.brightness, it.contrast, it.gamma, it.invert, it.blackPoint ?? 0, it.whitePoint ?? 1,
    it.sharpen ?? 0, it.sharpenRadius ?? 0.3, l.dither, l.halftoneCell, l.halftoneAngle,
  ]);
}

/** The picture's engraved look for drawing, or null while the first one is being made.
 *  It may be a moment out of date while a newer one is made. */
export function imageLook(it: ImageItem, l: Layer | undefined): Look | null {
  if (!l) return null;
  const key = keyOf(it, l);
  const have = looks.get(it.id);
  if (have?.key !== key && wanted.get(it.id)?.key !== key) {
    wanted.set(it.id, { key, item: it, layer: l });
    queueMicrotask(work);
  }
  return have ?? null;
}

async function work() {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      const next = wanted.entries().next();
      if (next.done) break;
      const [id, w] = next.value;
      wanted.delete(id);
      try {
        // mirroring is done when drawing, so the look is made unmirrored
        // a tiny interval: the preview never goes finer than the picture's pixels, so this shows
        // the picture at its own resolution (or DISPLAY_DOTS, if that's fewer)
        const p = await api.imagePreview({ ...w.item, flipX: false, flipY: false }, { ...w.layer, interval: 0.001 }, DISPLAY_DOTS, 1);
        looks.set(id, { key: w.key, canvas: toCanvas(p.dots, p.cols, p.rows), cols: p.cols });
        setState({}); // redraw
      } catch {
        // picture not loaded (yet): the plain picture is drawn instead
      }
    }
  } finally {
    busy = false;
  }
}

function toCanvas(b64: string, w: number, h: number): HTMLCanvasElement {
  const bin = atob(b64);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  const data = ctx.createImageData(w, h);
  const d = data.data;
  for (let i = 0; i < bin.length; i++) {
    const g = bin.charCodeAt(i);
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = g;
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(data, 0, 0);
  return c;
}

/** Forget looks of pictures that are gone. */
export function pruneLooks(ids: Set<string>) {
  for (const id of looks.keys()) if (!ids.has(id)) looks.delete(id);
}
