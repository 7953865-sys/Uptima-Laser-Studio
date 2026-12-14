// Shape clean-up: break apart, combine, convert to path or to a picture, image masks, join / dedupe, nesting.
import { rotaryArea, workArea } from "../workArea";
import { parkParts } from "../parkParts";
import { zoomBus } from "./menu";
import { fmtLen } from "../units";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { breakApartGroups, imageCorners, itemBox, rotateAbout, translate, unionBox } from "../geom";
import { commit, finishEdit, getState, layerFor, newId, pickable, selectedItems, setState, toast, updateItems } from "../store";
import { getPrefs } from "../prefs";
import { cacheImage } from "./importing";
import type { ImageItem, Item, Path, VectorItem } from "../types";
import { autoGroupId, openAutoGroup, pushGroup } from "../groups";
import { withGroups } from "./arrange";

// ---------------------------------------------------------------- break apart / combine / convert

/** A vector item as plain paths: text, barcode and shape settings dropped. */
export const plain = (it: VectorItem): VectorItem => {
  const { shape: _s, text: _t, barcode: _b, ...rest } = it;
  return rest;
};

/** Split each selected object into one object per outline (holes stay with their outline). */
export function breakApart() {
  const st = getState();
  const sel = new Set(st.selection);
  const made: VectorItem[] = [];
  let split = 0;
  const items = st.doc.items.flatMap((it) => {
    if (!sel.has(it.id) || it.kind !== "vector") return [it];
    const groups = breakApartGroups(it.paths);
    if (groups.length < 2) return [it];
    split++;
    const parts = groups.map((paths, k) => ({ ...plain(it), id: newId(), name: `${it.name} ${k + 1}`, paths, groupId: undefined, innerGroups: undefined }));
    made.push(...parts);
    return parts;
  });
  if (!split) return toast("Nothing to break apart — each selected object is a single outline.");
  commit({ ...st.doc, items }, { selection: made.map((m) => m.id) });
  toast(`Broke ${split} object${split === 1 ? "" : "s"} into ${made.length} pieces.`);
}

/** Merge the selected vector objects into one (on the first one's layer), so inner shapes act as holes. */
export function combineSelection() {
  const st = getState();
  const chosen = st.doc.items.filter((i): i is VectorItem => st.selection.includes(i.id) && i.kind === "vector");
  if (chosen.length < 2) return toast("Select two or more vector objects to combine.");
  const first = chosen[0];
  const combined: VectorItem = { ...plain(first), id: newId(), name: `${first.name} + ${chosen.length - 1}`, paths: chosen.flatMap((c) => c.paths), groupId: undefined, innerGroups: undefined };
  const ids = new Set(chosen.map((c) => c.id));
  // the combined object takes the first one's place in the stacking order
  const items = st.doc.items.flatMap((it) => (it.id === first.id ? [combined] : ids.has(it.id) ? [] : [it]));
  commit({ ...st.doc, items }, { selection: [combined.id] });
  toast(`Combined ${chosen.length} objects.`);
}

/** Text, barcodes and editable shapes become plain outlines (node-editable). */
export function convertToPath() {
  const st = getState();
  const sel = new Set(st.selection);
  let n = 0;
  const items = st.doc.items.map((it) => {
    if (!sel.has(it.id) || it.kind !== "vector" || !(it.shape || it.text || it.barcode)) return it;
    n++;
    return plain(it);
  });
  if (!n) return toast("The selection is already plain paths.");
  commit({ ...st.doc, items });
  toast(`Converted ${n} object${n === 1 ? "" : "s"} to paths — they can be node-edited now, but no longer edited as text / shapes.`);
}

/**
 * Convert to Bitmap: the selected shapes and text become one picture, in the same place, on an Image
 * layer, drawn at the Preferences picture resolution. Shapes on line layers come out as outlines (one
 * beam wide), everything else filled.
 */
export async function convertToBitmap() {
  const st = getState();
  const vecs = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  if (!vecs.length) return toast("Select shapes or text to turn into a picture.", "error");
  const b = unionBox(vecs);
  if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every(isFinite)) return;
  const pad = 0.5; // mm of white round the edge, so outlines aren't cut off
  let pxPerMm = getPrefs().imageDpi / 25.4;
  const wMm = b.maxX - b.minX + 2 * pad, hMm = b.maxY - b.minY + 2 * pad;
  pxPerMm = Math.min(pxPerMm, 8000 / wMm, 8000 / hMm); // keep the picture a sensible size
  const W = Math.max(1, Math.round(wMm * pxPerMm)), H = Math.max(1, Math.round(hMm * pxPerMm));
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");
  if (!g) return;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, W, H);
  g.fillStyle = g.strokeStyle = "#000";
  g.lineJoin = g.lineCap = "round";
  g.lineWidth = Math.max(1, (st.machine?.spot ?? 0.1) * pxPerMm);
  const px = (x: number, y: number): [number, number] => [(x - b.minX + pad) * pxPerMm, (y - b.minY + pad) * pxPerMm];
  for (const it of vecs) {
    const outline = st.doc.layers.find((l) => l.id === it.layerId)?.mode === "line";
    const shapes = new Path2D();
    for (const p of it.paths) {
      if (p.pts.length < 2) continue;
      const one = new Path2D();
      p.pts.forEach((q, i) => (i ? one.lineTo(...px(q.x, q.y)) : one.moveTo(...px(q.x, q.y))));
      if (p.closed) one.closePath();
      if (p.closed && !outline) shapes.addPath(one);
      else g.stroke(one);
    }
    g.fill(shapes, "evenodd");
  }
  const dataUrl = c.toDataURL("image/png");
  try {
    const info = await api.importImage(dataUrl.slice(dataUrl.indexOf(",") + 1));
    await cacheImage(info.id, dataUrl);
    finishEdit(st, vecs, () => {
      const img: ImageItem = {
        kind: "image", id: newId(), layerId: layerFor("image"), name: vecs.length === 1 ? `${vecs[0].name} (picture)` : "Picture",
        imageId: info.id, x: b.minX - pad, y: b.minY - pad, w: W / pxPerMm, h: H / pxPerMm,
        brightness: 0, contrast: 0, gamma: 1, invert: false,
      };
      const gone = new Set(vecs.map((v) => v.id));
      const doc = getState().doc;
      const at = doc.items.findIndex((i) => gone.has(i.id));
      const items = doc.items.filter((i) => !gone.has(i.id));
      items.splice(Math.max(0, Math.min(at, items.length)), 0, img);
      commit({ ...doc, items }, { selection: [img.id] });
    });
  } catch (e) {
    toast(String(e), "error");
  }
}

// ---------------------------------------------------------------- image masks

/** The selected image and the closed shape(s) to mask it with, if that's what's selected. */
export function maskPair(items: Item[] = selectedItems()) {
  const imgs = items.filter((i): i is ImageItem => i.kind === "image");
  const shapes = items.filter((i): i is VectorItem => i.kind === "vector" && i.paths.some((p) => p.closed));
  if (imgs.length !== 1 || !shapes.length || imgs.length + shapes.length !== items.length) return null;
  return { image: imgs[0], shapes };
}

/** Engrave the selected photo only inside the selected shape. The shape stays — handy for cutting the piece out round the photo. */
export function maskImage() {
  const pair = maskPair();
  if (!pair) return toast("Select one image and the closed shape to mask it with.", "error");
  const mask = pair.shapes.flatMap((s) => s.paths.filter((p) => p.closed).map((p) => ({ closed: true, pts: p.pts.map((q) => ({ ...q })) })));
  updateItems([pair.image.id], (it) => ({ ...(it as ImageItem), mask }));
  setState({ selection: [pair.image.id] });
  toast("Masked — only the part inside the shape will engrave. The shape is still there if you want to cut it out.");
}

export function removeMask(id: string) {
  updateItems([id], (it) => {
    const { mask: _m, ...rest } = it as ImageItem;
    return rest as ImageItem;
  });
}

// ---------------------------------------------------------------- clean-up

/**
 * Auto-join / delete duplicates on the selected vector shapes (everything, if
 * nothing is selected, except on locked and hidden layers). Shapes are combined per layer, so lines from
 * different objects can be joined or de-duplicated against each other.
 */
export async function cleanUp(op: "join" | "dedupe", tolerance = op === "join" ? 0.1 : 0.05) {
  const st = getState();
  const ids = st.selection.length ? withGroups(st.selection, st.doc.items) : st.doc.items.filter((i) => pickable(i, st.doc)).map((i) => i.id);
  const vectors = st.doc.items.filter((i): i is VectorItem => ids.includes(i.id) && i.kind === "vector" && !i.barcode);
  if (!vectors.length) return toast("Select the vector shapes to clean up.", "error");
  const byLayer = new Map<string, VectorItem[]>();
  for (const v of vectors) byLayer.set(v.layerId, [...(byLayer.get(v.layerId) ?? []), v]);
  let before = 0, after = 0, openBefore = 0, openAfter = 0, dups = 0, overlap = 0;
  const replace = new Map<string, VectorItem | null>();
  try {
    for (const [layerId, items] of byLayer) {
      const [paths, r] = await api.cleanPaths(items.flatMap((i) => i.paths), op, tolerance);
      before += r.pathsBefore; after += r.pathsAfter; openBefore += r.openBefore; openAfter += r.openAfter;
      dups += r.duplicatesRemoved; overlap += r.overlapMm;
      const unchanged = op === "dedupe" && r.duplicatesRemoved === 0 && r.overlapMm === 0;
      if (unchanged || (op === "join" && r.pathsAfter === r.pathsBefore && r.openAfter === r.openBefore)) continue;
      // one shape per layer from here on (editable text / shape settings no longer apply)
      const first = items[0];
      const { shape: _s, text: _t, ...rest } = first;
      replace.set(first.id, { ...rest, layerId, paths, name: items.length > 1 ? `${first.name} (cleaned)` : first.name });
      for (const it of items.slice(1)) replace.set(it.id, null);
    }
  } catch (e) {
    return toast(`Clean-up failed: ${e}`, "error");
  }
  if (replace.size) {
    const done = finishEdit(st, vectors.filter((v) => replace.has(v.id)), () => {
      const doc = getState().doc;
      const items = doc.items.flatMap((it) => (replace.has(it.id) ? (replace.get(it.id) ? [replace.get(it.id)!] : []) : [it]));
      commit({ ...doc, items }, { selection: [...replace.entries()].filter(([, v]) => v).map(([k]) => k) });
    });
    if (!done) return;
  }
  if (op === "join") {
    toast(replace.size ? `Joined ${before} paths into ${after} · open ends ${openBefore} → ${openAfter}${openAfter ? " (some don't meet within " + fmtLen(tolerance, getState().units) + ")" : ""}.` : "Nothing to join — the ends don't meet within " + fmtLen(tolerance, getState().units) + ".");
  } else {
    toast(replace.size ? `Removed ${dups} duplicate path${dups === 1 ? "" : "s"} and ${fmtLen(overlap, getState().units)} of overlapping line.` : "No duplicates or overlapping lines found.");
  }
}

// ---------------------------------------------------------------- nesting

export interface NestSettings {
  /** "bed" = the whole work area; "custom" = the size / position below; "shape" = the biggest selected shape (a scrap) */
  sheet: "bed" | "custom" | "shape";
  sheetX: number;
  sheetY: number;
  sheetW: number;
  sheetH: number;
  margin: number;
  spacing: number;
  rotations: number;
  /** put the nested parts in one group */
  group: boolean;
}

const NEST_KEY = "pilight.nest";
export function nestSettings(): NestSettings {
  const d: NestSettings = { sheet: "bed", sheetX: 0, sheetY: 0, sheetW: 300, sheetH: 200, margin: 3, spacing: 2, rotations: 4, group: true };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(NEST_KEY) ?? "{}") };
  } catch {
    return d;
  }
}
export function saveNestSettings(s: NestSettings) {
  try {
    localStorage.setItem(NEST_KEY, JSON.stringify(s));
  } catch {
    /* settings just won't be remembered */
  }
}

/**
 * Pack the selected parts (everything, if nothing is selected, except on locked and hidden layers) onto the sheet.
 * A group nests as one part, but a group an array or nesting made is opened first. Parts that don't fit are lined up beside the
 * work area, where they aren't burned (the user, 2026-12-14); when nothing fits at all, nothing moves.
 */
export async function nestSelection(s: NestSettings = nestSettings()) {
  const st = getState();
  const m = st.machine;
  const all = st.selection.length === 0;
  const chosen = new Set(all ? st.doc.items.map((i) => i.id) : withGroups(st.selection, st.doc.items));
  const before = new Map(st.doc.items.map((i) => [i.id, i]));
  let items = st.doc.items.filter((i) => chosen.has(i.id)).map(openAutoGroup);
  if (all) {
    // what's locked or hidden stays put, and so does a group with such an object in it: it isn't pulled apart
    const fixed = new Set(items.filter((i) => !pickable(i, st.doc)).map((i) => i.groupId ?? `#${i.id}`));
    items = items.filter((i) => !fixed.has(i.groupId ?? `#${i.id}`));
  }
  if (!items.length) return toast("Nothing to nest — add some parts first.", "error");
  const opened = items;
  // a scrap: the biggest selected closed shape is the sheet, the rest are parts
  let scrap: Path[] | undefined;
  if (s.sheet === "shape") {
    const area = (it: Item) => { const b = itemBox(it); return (b.maxX - b.minX) * (b.maxY - b.minY); };
    const cands = items.filter((i): i is VectorItem => i.kind === "vector" && i.paths.some((p) => p.closed));
    const big = cands.sort((a, b) => area(b) - area(a))[0];
    if (!big || items.length < 2) return toast("Select the scrap's outline and the parts to put on it.", "error");
    scrap = big.paths.filter((p) => p.closed);
    items = items.filter((i) => i.id !== big.id);
  }
  // one part per group, one per loose item
  const parts = new Map<string, Item[]>();
  for (const it of items) {
    const k = it.groupId ?? `#${it.id}`;
    parts.set(k, [...(parts.get(k) ?? []), it]);
  }
  const list = [...parts.values()];
  const outline = (it: Item): Path[] => (it.kind === "image" ? [{ closed: true, pts: imageCorners(it) }] : it.paths);
  const sheet = s.sheet === "bed" && m ? { sheetX: 0, sheetY: 0, sheetW: workArea(m).w, sheetH: workArea(m).h } : { sheetX: s.sheetX, sheetY: s.sheetY, sheetW: s.sheetW, sheetH: s.sheetH };
  toast("Nesting…");
  try {
    const res = await api.nestParts(list.map((p) => p.flatMap(outline)), { ...sheet, margin: s.margin, spacing: s.spacing, rotations: s.rotations, sheetOutline: scrap });
    const moved = new Map<string, Item>();
    const missedParts: Item[][] = [];
    list.forEach((part, i) => {
      const pl = res[i];
      if (!pl) {
        missedParts.push(part);
        return;
      }
      const b = unionBox(part)!;
      const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
      for (const it of part) {
        const r = pl.rotation ? rotateAbout(it, cx, cy, pl.rotation) : it;
        moved.set(it.id, translate(r, pl.dx, pl.dy));
      }
    });
    const missed = missedParts.length;
    if (s.group && list.length - missed > 1) {
      const gid = autoGroupId();
      for (const [id, it] of moved) moved.set(id, pushGroup(it, gid));
    }
    if (moved.size && missed) {
      const gone = new Set(list.flat().map((i) => i.id));
      // past what stays put, and past the nested parts (a sheet of its own size may reach beyond the bed)
      const rest = [...st.doc.items.filter((i) => !gone.has(i.id)), ...moved.values()].map(itemBox);
      const to = parkParts(missedParts.map((p) => unionBox(p)!), workArea(m), rest, s.spacing, rotaryArea(m));
      missedParts.forEach((p, i) => p.forEach((it) => moved.set(it.id, translate(it, to[i].dx, to[i].dy))));
    }
    // the scrap stays put, out of the group it was opened from
    if (moved.size) for (const it of opened) if (!moved.has(it.id)) moved.set(it.id, it);
    const put = () => commit({ ...getState().doc, items: getState().doc.items.map((it) => moved.get(it.id) ?? it) });
    if (moved.size && !finishEdit(st, opened.map((it) => before.get(it.id)!), put)) return;
    const placed = list.length - missed;
    // leftovers out of sight would look lost: zoom out to them
    if (moved.size && missed && getState().tabId === st.tabId) zoomBus.forEach((f) => f("parked"));
    toast(!placed ? "None of the parts fit, so nothing was moved." : missed ? `Nested ${placed} of ${list.length} parts. ${missed} didn't fit: ${missed === 1 ? "it's" : "they're"} ${rotaryArea(m) ? "below" : "to the right of"} the work area and won't be burned.` : `Nested ${placed} part${placed === 1 ? "" : "s"}.`, missed ? "error" : "info");
  } catch (e) {
    toast(`Nesting failed: ${e}`, "error");
  }
}
