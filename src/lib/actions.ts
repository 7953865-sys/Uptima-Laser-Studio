import { defaultSpeedUnit, fmtLen, fmtSizeU } from "./units";
import { xtoolProfileFor } from "./laserCatalog";
import { clearSim, hideSimWindow, openSimWindow } from "./simLink";
import { patchMachine } from "./machineSettings";
import { invoke } from "@tauri-apps/api/core";
import { getPrefs } from "./prefs";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save, ask } from "@tauri-apps/plugin-dialog";
import { api } from "./api";
import { breakApartGroups, imageCorners, imageToWorld, itemBox, mapItem, pathSpec, radiusCapable, rotateAbout, translate, unionBox, rectPath, shapePaths, simplifyPts } from "./geom";
import { parseSvg } from "./svg";
import { closePane, getLayout, placeOf, showPane, type PaneId } from "./dock";
import { autoSmooth, hasHandles, insertAt, mapNode, nodesOf, pathHasCurves, withNodes } from "./bezier";
import {
  addItems, commit, defaultDoc, pickable, getState, layerFor, makeLayer, newId, redo, resetHistory,
  selectedItems, setState, toast, undo, updateItems,
 allPages, newPageId, setPages, log } from "./store";
import { alongPathPlacements, layoutOnPath, layoutText, type AlongPath, type Glyph } from "./textPath";
import { jobStarted, jobStopping, onJobEnd } from "./jobLog";
import { afterRun, onStart } from "./series";
import { PARAM_INFO, planTest, type TestSpec } from "./materialTest";
import { normalise, placeEntry, type ArtEntry } from "./artLibrary";
import { apply as applySim, fitTwoPoints, lengthError, markPaths } from "./printCut";
import { advance, defaultVars, expand, hasTokens, parseCsv, type VarText } from "./variableText";
import type { BarKind, BarcodeSpec, BBox, CurveNode, Doc, ImageItem, Item, Layer, Machine, Path, Pt, ShapeSpec, TextSpec, VectorItem } from "./types";

// ---------------------------------------------------------------- images

/** Display cache: imageId → data URL + decoded element. */
export const imageCache = new Map<string, { dataUrl: string; el: HTMLImageElement }>();

/** Load a picture for display. Colour pictures are shown (and saved) in grey, the way they engrave. */
async function cacheImage(id: string, dataUrl: string) {
  const url = await toGray(dataUrl);
  const el = new Image();
  el.src = url;
  imageCache.set(id, { dataUrl: url, el });
  el.onload = () => setState({}); // trigger redraw
}

/** The picture in grey, using the same brightness weights as the engraving (raster.rs decode_gray).
 *  Already-grey pictures, and ones the browser can't draw, come back unchanged. */
function toGray(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(dataUrl);
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, c.width, c.height);
        const d = data.data;
        let colour = false;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          if (r !== g || g !== b) {
            colour = true;
            const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
            d[i] = d[i + 1] = d[i + 2] = y;
          }
        }
        if (!colour) return resolve(dataUrl);
        ctx.putImageData(data, 0, 0);
        // photos stay JPEG (smaller projects); anything that may be transparent stays PNG
        resolve(/^data:image\/jpe?g/i.test(dataUrl) ? c.toDataURL("image/jpeg", 0.92) : c.toDataURL("image/png"));
      } catch {
        resolve(dataUrl);
      }
    };
    img.src = dataUrl;
  });
}

const mimeFor = (name: string) => {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", bmp: "image/bmp", gif: "image/gif", tif: "image/tiff", tiff: "image/tiff", webp: "image/webp" } as Record<string, string>)[ext];
};

// ---------------------------------------------------------------- import

export async function importFile(path: string) {
  const name = path.split(/[\\/]/).pop() || path;
  const ext = name.split(".").pop()?.toLowerCase();
  const m = getState().machine;
  const bedW = m?.bedW ?? 400, bedH = m?.bedH ?? 400;
  try {
    if (ext === "svg") {
      const text = await api.readText(path);
      const r = parseSvg(text);
      if (!r.paths.length) return toast("No drawable shapes found in that SVG.", "error");
      const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("line"), name, paths: r.paths };
      const b = itemBox(it);
      // keep SVG placement if it fits, otherwise centre it
      const fits = b.minX >= 0 && b.minY >= 0 && b.maxX <= bedW && b.maxY <= bedH;
      addItems([fits ? it : translate(it, bedW / 2 - (b.minX + b.maxX) / 2, bedH / 2 - (b.minY + b.maxY) / 2)]);
      if (r.skipped) toast(`Imported ${name}. ${r.skipped} text/image element(s) skipped — convert text to paths first.`);
      else toast(`Imported ${name}`);
      return;
    }
    if (ext === "pdf" || ext === "ai") {
      const count = await api.pdfPageCount(path).catch(() => 1);
      if (count > 1) {
        setState({ pdfPicker: { path, name, count } });
        return;
      }
    }
    if (ext === "dxf" || ext === "pdf" || ext === "ai") {
      placeVector(name, [{ label: "", r: await api.importVector(path) }]);
      return;
    }
    const mime = mimeFor(name);
    if (!mime) return toast(`Can't import .${ext} files (supported: SVG, DXF, PDF, AI and bitmaps).`, "error");
    const b64 = await api.readB64(path);
    const info = await api.importImage(b64);
    await cacheImage(info.id, `data:${mime};base64,${b64}`);
    // sized at the Preferences resolution (254 dpi = 0.1 mm per pixel); optionally shrunk to fit 60 % of the bed
    const mmPerPx = 25.4 / getPrefs().imageDpi;
    let w = info.w * mmPerPx, h = info.h * mmPerPx;
    const k = getPrefs().fitImports ? Math.min(1, (bedW * 0.6) / w, (bedH * 0.6) / h) : 1;
    w *= k; h *= k;
    const it: ImageItem = {
      kind: "image", id: newId(), layerId: layerFor("image"), name, imageId: info.id,
      x: (bedW - w) / 2, y: (bedH - h) / 2, w, h, brightness: 0, contrast: 0, gamma: 1, invert: false,
    };
    addItems([it]);
    toast(`Imported ${name} (${info.w}×${info.h} px)`);
  } catch (e) {
    toast(String(e), "error");
  }
}

export type VectorImport = Awaited<ReturnType<typeof api.importVector>>;

/**
 * Add imported vector artwork. Several parts (PDF pages) are laid out left to
 * right with a gap; the whole set is centred on the bed when it fits.
 */
export function placeVector(name: string, parts: { label: string; r: VectorImport }[]) {
  const m = getState().machine;
  const bedW = m?.bedW ?? 400, bedH = m?.bedH ?? 400;
  const gap = 10;
  const totalW = parts.reduce((w, p) => w + p.r.widthMm, 0) + gap * (parts.length - 1);
  const totalH = Math.max(...parts.map((p) => p.r.heightMm));
  let x = Math.max(0, (bedW - totalW) / 2);
  const y0 = Math.max(0, (bedH - totalH) / 2);
  const all: VectorItem[] = [];
  for (const { label, r } of parts) {
    const gid = r.groups.length > 1 || parts.length > 1 ? newId("g") : undefined;
    for (const [group, paths] of r.groups) {
      const parts2 = [name, label, r.groups.length > 1 ? group : ""].filter(Boolean);
      const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("line"), name: parts2.join(" · "), paths, ...(gid ? { groupId: gid } : {}) };
      all.push(translate(it, x, y0) as VectorItem);
    }
    x += r.widthMm + gap;
  }
  addItems(all);
  const big = totalW > bedW || totalH > bedH;
  const warnings = [...new Set(parts.flatMap((p) => p.r.warnings).filter((w) => !w.startsWith("Imported page")))];
  const notes = [
    parts.length > 1 ? `${parts.length} pages side by side, each grouped` : fmtSizeU(totalW, totalH, getState().units, getState().units === "in" ? 2 : 1),
    parts.length === 1 && parts[0].r.groups.length > 1 ? `${parts[0].r.groups.length} layers, grouped` : "",
    ...warnings,
    big ? "It's larger than the work area — scale it down or check the units." : "",
  ].filter(Boolean);
  toast(`Imported ${name}: ${notes.join(" · ")}`, big ? "error" : "info");
}

export async function importDialog() {
  const r = await open({
    multiple: true,
    filters: [{ name: "Artwork", extensions: ["svg", "dxf", "pdf", "ai", "png", "jpg", "jpeg", "bmp", "gif", "tif", "tiff", "webp"] }],
  });
  if (!r) return;
  for (const p of Array.isArray(r) ? r : [r]) await importFile(p);
}

// ---------------------------------------------------------------- text

const glyphCache = new Map<string, Glyph>();

/** One glyph per character, each in its own frame (pen at 0,0, baseline y = 0), with kerned advances. */
async function glyphsFor(spec: TextSpec): Promise<Glyph[]> {
  const pxPerMm = Math.max(8, Math.min(40, 1200 / spec.size));
  const fontPx = spec.size * pxPerMm;
  const font = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${fontPx}px "${spec.font}", sans-serif`;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  ctx.font = font;
  const text = spec.content.replace(/\s*\n\s*/g, " ");
  const chars = Array.from(text);
  const out: Glyph[] = [];
  let prefix = "";
  let prevW = 0;
  for (const ch of chars) {
    prefix += ch;
    const w = ctx.measureText(prefix).width;
    const advance = (w - prevW) / pxPerMm;
    prevW = w;
    if (!ch.trim()) {
      out.push({ advance, paths: [] });
      continue;
    }
    const key = `${font}|${ch}`;
    let g = glyphCache.get(key);
    if (!g) {
      const pad = Math.ceil(fontPx * 0.25);
      const above = Math.ceil(fontPx * 1.25), below = Math.ceil(fontPx * 0.45);
      const gw = ctx.measureText(ch).width;
      const gc = document.createElement("canvas");
      gc.width = Math.ceil(gw + pad * 2);
      gc.height = above + below + pad * 2;
      const gx = gc.getContext("2d")!;
      gx.fillStyle = "#fff";
      gx.fillRect(0, 0, gc.width, gc.height);
      gx.fillStyle = "#000";
      gx.font = font;
      gx.textBaseline = "alphabetic";
      gx.fillText(ch, pad, pad + above);
      const raw = await api.tracePng(gc.toDataURL("image/png"), -pad / pxPerMm, -(pad + above) / pxPerMm, gc.width / pxPerMm, gc.height / pxPerMm, 0.5);
      const paths = await api.fitCurves(raw, Math.max(0.01, 0.5 / pxPerMm), 45).catch(() => raw);
      g = { advance: 0, paths };
      glyphCache.set(key, g);
    }
    out.push({ advance, paths: g.paths });
  }
  return out;
}

export async function textToPaths(spec: TextSpec, x: number, y: number) {
  // variable text renders with this job's values
  spec = { ...spec, content: expand(spec.content, getState().doc.vars ?? defaultVars()) };
  if (spec.onPath) return layoutOnPath(await glyphsFor(spec), spec.onPath);
  const pxPerMm = Math.max(8, Math.min(40, 1200 / spec.size));
  const fontPx = spec.size * pxPerMm;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  const font = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${fontPx}px "${spec.font}", sans-serif`;
  ctx.font = font;
  const lay = layoutText(spec.content, (t) => ctx.measureText(t).width, fontPx, {
    align: spec.align ?? "left",
    lineSpacing: spec.lineSpacing ?? 1.2,
    letterSpacing: (spec.letterSpacing ?? 0) * pxPerMm,
  });
  const n = lay.lines.length;
  const pad = Math.ceil(fontPx * 0.25);
  c.width = Math.ceil(Math.max(lay.width, fontPx * 0.5) + pad * 2);
  c.height = Math.ceil((n - 1) * fontPx * (spec.lineSpacing ?? 1.2) + fontPx * 1.3 + pad * 2);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#000";
  ctx.font = font;
  ctx.textBaseline = "top";
  const plain = !spec.letterSpacing;
  for (const l of lay.lines) {
    if (!l.chars.length) continue;
    // whole lines keep the font's own kerning exactly; with letter spacing, place character by character
    if (plain) ctx.fillText(l.chars.join(""), pad + l.xs[0], pad + l.y);
    else l.chars.forEach((ch, i) => ctx.fillText(ch, pad + l.xs[i], pad + l.y));
  }
  const data = c.toDataURL("image/png");
  const wMm = c.width / pxPerMm, hMm = c.height / pxPerMm;
  const raw = await api.tracePng(data, x - pad / pxPerMm, y - pad / pxPerMm, wMm, hMm, 0.5);
  // smooth the pixel outline into real curves (half a render pixel of tolerance)
  return api.fitCurves(raw, Math.max(0.01, 0.5 / pxPerMm), 45).catch(() => raw);
}

/** Add a text at (x, y); returns its id (null if it couldn't be drawn). */
export async function addText(x: number, y: number, spec?: TextSpec): Promise<string | null> {
  const pf = getPrefs();
  const s: TextSpec = spec ?? { content: "PiLight", font: pf.textFont, size: pf.textSize, bold: pf.textBold, italic: false };
  try {
    const paths = await textToPaths(s, x, y);
    const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("fill"), name: `Text “${s.content.slice(0, 16)}”`, paths, text: s };
    addItems([it]);
    return it.id;
  } catch (e) {
    toast(String(e), "error");
    return null;
  }
}

export async function editText(id: string, spec: TextSpec) {
  const it = getState().doc.items.find((i) => i.id === id);
  if (!it || it.kind !== "vector") return;
  const b = itemBox(it);
  const paths = keepAnchor(await textToPaths(spec, b.minX, b.minY), b, spec);
  updateItems([id], (o) => ({ ...(o as VectorItem), paths, text: spec, name: `Text “${spec.content.slice(0, 16)}”` }));
}

/**
 * Re-rendered text stays where it was: the top edge holds, and the left edge,
 * centre or right edge holds to match its alignment (text on a path follows its curve instead).
 */
function keepAnchor(paths: Path[], before: BBox, spec: TextSpec): Path[] {
  if (spec.onPath || !isFinite(before.minX)) return paths;
  const nb = unionBox([{ kind: "vector", id: "", layerId: "", name: "", paths } as VectorItem]);
  if (!nb) return paths;
  const align = spec.align ?? "left";
  const dx =
    align === "center" ? (before.minX + before.maxX) / 2 - (nb.minX + nb.maxX) / 2 : align === "right" ? before.maxX - nb.maxX : before.minX - nb.minX;
  const dy = before.minY - nb.minY;
  return paths.map((p) => ({ ...p, pts: p.pts.map((q) => ({ x: q.x + dx, y: q.y + dy })), ...(p.nodes ? { nodes: p.nodes.map((n) => mapNode(n, (q) => ({ x: q.x + dx, y: q.y + dy }))) } : {}) }));
}

// ---------------------------------------------------------------- production runs

/** Wire the series runner to job ends (call once at startup). */
export function initSeries() {
  return onJobEnd((r) => {
    const s = getState();
    const next = afterRun(s.series, r === "unknown" || r === "running" ? "stopped" : r, s.seriesCfg, Date.now());
    setState({ series: next });
    if (s.series.kind === "running" && next.kind === "idle" && r !== "finished") toast(`Series stopped after run ${s.series.run} of ${s.series.total}.`, "error");
    else if (s.series.kind === "running" && next.kind === "idle") toast(`Series done: ${s.series.total} runs.`);
    if (next.kind === "countdown") {
      setTimeout(() => {
        const c = getState().series;
        if (c.kind === "countdown" && c.at === next.at) startJob();
      }, Math.max(0, next.at - Date.now()));
    }
  });
}

/** Give up on the rest of a series (between runs). */
export function cancelSeries() {
  setState({ series: { kind: "idle" } });
}

// ---------------------------------------------------------------- art library

let artCache: ArtEntry[] | null = null;
const artListeners = new Set<() => void>();
export function onArt(f: () => void) {
  artListeners.add(f);
  return () => void artListeners.delete(f);
}
export async function artEntries(): Promise<ArtEntry[]> {
  if (artCache) return artCache;
  try {
    const raw = await invoke<string>("appdata_load", { name: "artlib.json" });
    const v = raw.trim() ? JSON.parse(raw) : {};
    artCache = Array.isArray(v.entries) ? v.entries : [];
  } catch {
    artCache = [];
  }
  return artCache!;
}
async function storeArt(entries: ArtEntry[]) {
  artCache = entries;
  artListeners.forEach((f) => f());
  await invoke("appdata_save", { name: "artlib.json", json: JSON.stringify({ version: 1, entries }) }).catch((e) => toast(`Couldn't save the art library: ${e}`, "error"));
}

/** Save the selection (whole groups) to the art library under `name`. */
export async function saveSelectionToArt(name: string) {
  const st = getState();
  const ids = withGroups(st.selection, st.doc.items);
  const items = st.doc.items.filter((i) => ids.includes(i.id));
  const box = unionBox(items);
  if (!items.length || !box) return toast("Select what to save first.", "error");
  const { items: atOrigin, width, height } = normalise(items, box, translate);
  const layers = st.doc.layers.filter((l) => items.some((i) => i.layerId === l.id));
  const images: Record<string, string> = {};
  for (const it of items) if (it.kind === "image") { const c = imageCache.get(it.imageId); if (c) images[it.imageId] = c.dataUrl; }
  const entry: ArtEntry = { id: `a${Date.now().toString(36)}`, name: name.trim() || "Untitled", items: atOrigin, layers, images, width, height, savedAt: Date.now() };
  await storeArt([entry, ...(await artEntries())]);
  toast(`Saved “${entry.name}” to the art library.`);
}

/** Drop an entry into the design, centred on the work area (or at its top-left if it's bigger). */
export async function insertArt(e: ArtEntry) {
  const st = getState();
  const m = st.machine;
  const x = m ? Math.max(0, (m.bedW - e.width) / 2) : 10, y = m ? Math.max(0, (m.bedH - e.height) / 2) : 10;
  for (const [id, url] of Object.entries(e.images)) {
    if (!imageCache.has(id)) {
      await api.importImage(url, id);
      await cacheImage(id, url);
    }
  }
  const { items, layers } = placeEntry(e, st.doc.layers, x, y, translate, newId, makeLayer);
  commit({ ...st.doc, layers, items: [...st.doc.items, ...items] }, { selection: items.map((i) => i.id) });
}

export async function deleteArt(id: string) {
  await storeArt((await artEntries()).filter((e) => e.id !== id));
}

export async function renameArt(id: string, name: string) {
  await storeArt((await artEntries()).map((e) => (e.id === id ? { ...e, name: name.trim() || e.name } : e)));
}

// ---------------------------------------------------------------- break apart / combine / convert

/** A vector item as plain paths: text, barcode and shape settings dropped. */
const plain = (it: VectorItem): VectorItem => {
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
    const parts = groups.map((paths, k) => ({ ...plain(it), id: newId(), name: `${it.name} ${k + 1}`, paths, groupId: undefined }));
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
  const combined: VectorItem = { ...plain(first), id: newId(), name: `${first.name} + ${chosen.length - 1}`, paths: chosen.flatMap((c) => c.paths), groupId: undefined };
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
 * nothing is selected). Shapes are combined per layer, so lines from
 * different objects can be joined or de-duplicated against each other.
 */
export async function cleanUp(op: "join" | "dedupe", tolerance = op === "join" ? 0.1 : 0.05) {
  const st = getState();
  const ids = st.selection.length ? withGroups(st.selection, st.doc.items) : st.doc.items.map((i) => i.id);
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
    const items = st.doc.items.flatMap((it) => (replace.has(it.id) ? (replace.get(it.id) ? [replace.get(it.id)!] : []) : [it]));
    commit({ ...st.doc, items }, { selection: [...replace.entries()].filter(([, v]) => v).map(([k]) => k) });
  }
  if (op === "join") {
    toast(replace.size ? `Joined ${before} paths into ${after} · open ends ${openBefore} → ${openAfter}${openAfter ? " (some don't meet within " + fmtLen(tolerance, getState().units) + ")" : ""}.` : "Nothing to join — the ends don't meet within " + fmtLen(tolerance, getState().units) + ".");
  } else {
    toast(replace.size ? `Removed ${dups} duplicate path${dups === 1 ? "" : "s"} and ${fmtLen(overlap, getState().units)} of overlapping line.` : "No duplicates or overlapping lines found.");
  }
}

// ---------------------------------------------------------------- Print & Cut

const MARK_LAYER = "Registration marks";
const centreOf = (it: Item) => { const b = itemBox(it); return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }; };

/** Add two registration marks diagonally round the selection (or everything), on a layer that isn't burned. */
export function addRegistrationMarks() {
  const st = getState();
  const pool = st.selection.length ? selectedItems() : st.doc.items;
  const b = unionBox(pool);
  if (!b) return toast("Add the artwork first, then the marks go round it.", "error");
  const gap = 8;
  const p1 = { x: b.minX - gap, y: b.minY - gap }, p2 = { x: b.maxX + gap, y: b.maxY + gap };
  let doc = st.doc;
  let layer = doc.layers.find((l) => l.name === MARK_LAYER);
  if (!layer) {
    layer = makeLayer(doc.layers.length, { name: MARK_LAYER, color: "#9aa3ad", mode: "line", enabled: false });
    doc = { ...doc, layers: [...doc.layers, layer] };
  }
  const gid = newId("g");
  const marks: VectorItem[] = [p1, p2].map((p, i) => ({ kind: "vector", id: newId(), layerId: layer!.id, name: `Registration mark ${i + 1}`, paths: markPaths(p.x, p.y), groupId: gid }));
  commit({ ...doc, items: [...doc.items.filter((i) => !(i.kind === "vector" && i.name.startsWith("Registration mark"))), ...marks], regMarks: { p1, p2 } });
  toast("Added two registration marks (on a layer that isn't burned). Export the artwork as SVG to print it with the marks.");
}

/** Use the two selected items (e.g. marks in imported artwork) as the registration marks, by their centres. */
export function useSelectedAsMarks() {
  const sel = selectedItems();
  if (sel.length !== 2) return toast("Select exactly the two printed marks.", "error");
  // mark 1 is the top-left one
  const [a, b] = sel.map(centreOf).sort((p, q) => p.x + p.y - (q.x + q.y));
  commit({ ...getState().doc, regMarks: { p1: a, p2: b } });
  toast("Those two are now the registration marks.");
}

/**
 * Move the artwork onto the print: the design's marks go where the laser found
 * them (m1, m2). Everything moves, marks included, so the canvas shows the
 * print where it really is.
 */
export function alignToPrint(m1: Pt, m2: Pt, allowScale: boolean) {
  const doc = getState().doc;
  if (!doc.regMarks) return toast("Set up the registration marks first.", "error");
  const t = fitTwoPoints(doc.regMarks.p1, doc.regMarks.p2, m1, m2, allowScale);
  const f = (p: Pt) => applySim(t, p);
  commit({ ...doc, items: doc.items.map((it) => mapItem(it, f)), regMarks: { p1: f(doc.regMarks.p1), p2: f(doc.regMarks.p2) } });
  const err = lengthError(doc.regMarks.p1, doc.regMarks.p2, m1, m2);
  toast(
    `Aligned: turned ${((t.angle * 180) / Math.PI).toFixed(2)}°` +
      (allowScale ? `, scaled ${((t.scale - 1) * 100).toFixed(2)} %` : Math.abs(err) > 0.3 ? ` — the marks measured ${fmtLen(err, getState().units)} ${err > 0 ? "further apart" : "closer"} than designed; turn on "Allow scale" if your printer shrinks prints` : "") +
      ". Frame to check, then cut.",
  );
}

/** Artwork as an SVG at true size (mm), for printing: images embedded, fills black, lines and marks as hairlines. */
export async function exportArtworkSvg() {
  const doc = getState().doc;
  const b = unionBox(doc.items);
  if (!b) return toast("Nothing to export.", "error");
  const pad = 5;
  const x0 = b.minX - pad, y0 = b.minY - pad, w = b.maxX - b.minX + 2 * pad, h = b.maxY - b.minY + 2 * pad;
  const mode = (it: Item) => doc.layers.find((l) => l.id === it.layerId)?.mode ?? "line";
  const d = (ps: Path[]) => ps.map((p) => `M${p.pts.map((q) => `${(q.x - x0).toFixed(3)} ${(q.y - y0).toFixed(3)}`).join("L")}${p.closed ? "Z" : ""}`).join("");
  const body = doc.items
    .map((it) => {
      if (it.kind === "image") {
        const src = imageCache.get(it.imageId)?.dataUrl;
        if (!src) return "";
        const cx = it.x + it.w / 2 - x0, cy = it.y + it.h / 2 - y0;
        const tf = `rotate(${it.rotation ?? 0} ${cx} ${cy}) translate(${cx} ${cy}) scale(${it.flipX ? -1 : 1} ${it.flipY ? -1 : 1}) translate(${-cx} ${-cy})`;
        return `<image href="${src}" x="${it.x - x0}" y="${it.y - y0}" width="${it.w}" height="${it.h}" preserveAspectRatio="none" transform="${tf}"/>`;
      }
      return mode(it) === "line"
        ? `<path d="${d(it.paths)}" fill="none" stroke="#000" stroke-width="0.2"/>`
        : `<path d="${d(it.paths)}" fill="#000" fill-rule="evenodd"/>`;
    })
    .join("\n");
  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(3)}mm" height="${h.toFixed(3)}mm" viewBox="0 0 ${w.toFixed(3)} ${h.toFixed(3)}">\n${body}\n</svg>\n`;
  const path = await save({ filters: [{ name: "SVG", extensions: ["svg"] }], defaultPath: "artwork.svg" });
  if (!path) return;
  await api.writeText(path, svg);
  toast(`Exported ${path.split(/[\\/]/).pop()} — print it at 100 % (actual size).`);
}

// ---------------------------------------------------------------- QR codes / barcodes

const BAR_NAMES: Record<BarKind, string> = { qr: "QR code", code128: "Code 128", ean13: "EAN-13" };

/** Outline of a barcode with variable-text tokens filled in, top-left at (x, y). */
export function barcodePaths(spec: BarcodeSpec, x: number, y: number) {
  const data = expand(spec.data, getState().doc.vars ?? defaultVars());
  return api.barcodePaths({ ...spec, data, x, y });
}

export const defaultBarcode = (): BarcodeSpec => ({ kind: "qr", data: "https://", module: 1, height: 15, ec: "M", invert: false, quiet: true, x: 0, y: 0 });

export async function addBarcode(spec: BarcodeSpec) {
  const m = getState().machine;
  const x = m ? m.bedW / 2 - 15 : 20, y = m ? m.bedH / 2 - 15 : 20;
  try {
    const paths = await barcodePaths(spec, x, y);
    const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("fill"), name: `${BAR_NAMES[spec.kind]} “${spec.data.slice(0, 20)}”`, paths, barcode: { ...spec, x, y } };
    addItems([it]);
  } catch (e) {
    toast(String(e), "error");
  }
}

export async function editBarcode(id: string, spec: BarcodeSpec) {
  const it = getState().doc.items.find((i) => i.id === id);
  if (!it || it.kind !== "vector") return;
  const b = itemBox(it);
  try {
    const paths = await barcodePaths(spec, b.minX, b.minY);
    updateItems([id], (o) => ({ ...(o as VectorItem), paths, barcode: { ...spec, x: b.minX, y: b.minY }, name: `${BAR_NAMES[spec.kind]} “${spec.data.slice(0, 20)}”` }));
  } catch (e) {
    toast(String(e), "error");
  }
}

// ---------------------------------------------------------------- variable text

const isVariable = (it: Item): it is VectorItem =>
  it.kind === "vector" && ((!!it.text && hasTokens(it.text.content)) || (!!it.barcode && hasTokens(it.barcode.data)));
export const hasVariableText = (doc: Doc = getState().doc) => doc.items.some(isVariable);

let refreshSeq = 0;
/**
 * Re-render every text item that uses tokens with the current values. The
 * text keeps its top-left corner where it was. No undo entry: this follows
 * the values, it isn't an edit.
 */
export async function refreshVariableText() {
  const seq = ++refreshSeq;
  const items = getState().doc.items.filter(isVariable);
  if (!items.length) return;
  const fresh = new Map<string, Path[]>();
  for (const it of items) {
    const b = itemBox(it);
    try {
      if (it.barcode) {
        fresh.set(it.id, await barcodePaths(it.barcode, b.minX, b.minY));
        continue;
      }
      fresh.set(it.id, keepAnchor(await textToPaths(it.text!, b.minX, b.minY), b, it.text!));
    } catch (e) {
      toast(String(e), "error");
    }
  }
  if (seq !== refreshSeq) return; // a newer refresh is on its way
  const doc = getState().doc;
  setState({ doc: { ...doc, items: doc.items.map((it) => (fresh.has(it.id) ? { ...(it as VectorItem), paths: fresh.get(it.id)! } : it)) }, dirty: true });
}

/** Change the serial number / CSV settings (undoable), then re-render. */
export async function setVars(patch: Partial<VarText>) {
  const doc = getState().doc;
  commit({ ...doc, vars: { ...(doc.vars ?? defaultVars()), ...patch } });
  // the App re-renders the text when doc.vars changes (also after undo / redo)
}

export async function loadCsv() {
  const path = await open({ filters: [{ name: "CSV / tab-separated", extensions: ["csv", "tsv", "txt"] }] });
  if (!path || Array.isArray(path)) return;
  try {
    const csv = parseCsv(await api.readText(path), path.split(/[\\/]/).pop() ?? "data.csv");
    if (!csv.rows.length) return toast("That file has a header row but no data rows.", "error");
    await setVars({ csv, row: 0 });
    toast(`Loaded ${csv.rows.length} rows · columns: ${csv.headers.join(", ")}`);
  } catch (e) {
    toast(`Could not read the CSV: ${e}`, "error");
  }
}

/** After a job is sent: move to the next serial number / CSV row. */
async function advanceVars() {
  const doc = getState().doc;
  if (!hasVariableText(doc)) return;
  const v = doc.vars ?? defaultVars();
  if (!v.autoAdvance) return;
  const next = advance(v);
  if (!next) return toast("That was the last CSV row — variable text stays on it.");
  setState({ doc: { ...doc, vars: next }, dirty: true });
}

// ---------------------------------------------------------------- units

/** Show lengths in mm or inches (documents stay in mm). Remembered between runs. */
export function setUnits(units: "mm" | "in") {
  setState({ units });
  try {
    localStorage.setItem("pilight.units", units);
  } catch {
    /* just won't be remembered */
  }
  toast(units === "in" ? "Showing inches." : "Showing millimetres.");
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
}

const NEST_KEY = "pilight.nest";
export function nestSettings(): NestSettings {
  const d: NestSettings = { sheet: "bed", sheetX: 0, sheetY: 0, sheetW: 300, sheetH: 200, margin: 3, spacing: 2, rotations: 4 };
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
 * Pack the selected parts (everything, if nothing is selected) onto the sheet.
 * A group nests as one part. Parts that don't fit stay where they were.
 */
export async function nestSelection(s: NestSettings = nestSettings()) {
  const st = getState();
  const m = st.machine;
  const chosen = st.selection.length ? withGroups(st.selection, st.doc.items) : st.doc.items.map((i) => i.id);
  let items = st.doc.items.filter((i) => chosen.includes(i.id));
  if (!items.length) return toast("Nothing to nest — add some parts first.", "error");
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
  const sheet = s.sheet === "bed" && m ? { sheetX: 0, sheetY: 0, sheetW: m.bedW, sheetH: m.bedH } : { sheetX: s.sheetX, sheetY: s.sheetY, sheetW: s.sheetW, sheetH: s.sheetH };
  toast("Nesting…");
  try {
    const res = await api.nestParts(list.map((p) => p.flatMap(outline)), { ...sheet, margin: s.margin, spacing: s.spacing, rotations: s.rotations, sheetOutline: scrap });
    const moved = new Map<string, Item>();
    let missed = 0;
    list.forEach((part, i) => {
      const pl = res[i];
      if (!pl) {
        missed++;
        return;
      }
      const b = unionBox(part)!;
      const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
      for (const it of part) {
        const r = pl.rotation ? rotateAbout(it, cx, cy, pl.rotation) : it;
        moved.set(it.id, translate(r, pl.dx, pl.dy));
      }
    });
    if (moved.size) commit({ ...getState().doc, items: getState().doc.items.map((it) => moved.get(it.id) ?? it) });
    const placed = list.length - missed;
    toast(missed ? `Nested ${placed} of ${list.length} parts — ${missed} didn't fit and were left where they were.` : `Nested ${placed} part${placed === 1 ? "" : "s"}.`, missed ? "error" : "info");
  } catch (e) {
    toast(`Nesting failed: ${e}`, "error");
  }
}

// ---------------------------------------------------------------- text on a path

const pathLength = (p: Path) => p.pts.reduce((t, q, i) => (i ? t + Math.hypot(q.x - p.pts[i - 1].x, q.y - p.pts[i - 1].y) : 0), 0);

/** The selected text item and the curve it would follow, if the selection is exactly that pair. */
export function textAndGuide(items: Item[] = selectedItems()) {
  if (items.length !== 2) return null;
  const text = items.find((i): i is VectorItem => i.kind === "vector" && !!i.text);
  const other = items.find((i) => i !== text);
  if (!text || !other || other.kind !== "vector" || !other.paths.length) return null;
  const guide = other.paths.reduce((a, b) => (pathLength(b) > pathLength(a) ? b : a));
  return { text, guide };
}

/** Lay the selected text along the other selected shape (the shape stays; hide or delete it after). */
export async function putTextOnPath() {
  const pair = textAndGuide();
  if (!pair) return toast("Select one text item and the shape it should follow.", "error");
  const spec: TextSpec = {
    ...pair.text.text!,
    onPath: { guide: { closed: pair.guide.closed, pts: pair.guide.pts.map((q) => ({ ...q })) }, offset: 0, spacing: 0, lift: 0, flip: false },
  };
  await editText(pair.text.id, spec);
  setState({ selection: [pair.text.id] });
}

/** Back to straight text, at the top-left of where it was. */
export async function takeTextOffPath(id: string) {
  const it = getState().doc.items.find((i) => i.id === id);
  if (!it || it.kind !== "vector" || !it.text?.onPath) return;
  const { onPath: _off, ...spec } = it.text;
  await editText(id, spec);
}

// ---------------------------------------------------------------- project

interface ProjectFile {
  /** "SME-Burn" in projects saved before the app was renamed */
  app: "PiLight" | "SME-Burn";
  version: 1;
  machineId?: string;
  /** the page that was open (older readers only know this one) */
  doc: Doc;
  /** every workspace page, in order (missing in projects from before pages) */
  pages?: { id: string; name: string; doc: Doc }[];
  /** id of the page that was open */
  page?: string;
  images: Record<string, string>;
}

export async function newProject() {
  if (getState().dirty && !(await ask("Discard unsaved changes?", { title: "New Project", kind: "warning" }))) return;
  const doc = defaultDoc();
  resetHistory();
  clearAutosave();
  setPages([{ id: newPageId(), name: "Page 1", doc }], "");
  setState({ projectPath: null, dirty: false });
}

export async function saveProject(as = false) {
  let path = getState().projectPath;
  if (!path || as) {
    path = await save({ filters: [{ name: "PiLight Project", extensions: ["pilight"] }], defaultPath: "Untitled.pilight" });
    if (!path) return;
  }
  await api.writeText(path, JSON.stringify(projectFile()));
  setState({ projectPath: path, dirty: false });
  clearAutosave();
  toast(`Saved ${path.split(/[\\/]/).pop()}`);
}

/** The current design as a project file (images embedded). */
function projectFile(): ProjectFile {
  const s = getState();
  const pages = allPages();
  // pictures used on any page
  const used = new Set(pages.flatMap((p) => p.doc.items).filter((i): i is ImageItem => i.kind === "image").map((i) => i.imageId));
  const images: Record<string, string> = {};
  for (const id of used) {
    const c = imageCache.get(id);
    if (c) images[id] = c.dataUrl;
  }
  return { app: "PiLight", version: 1, machineId: s.machine?.id, doc: s.doc, pages, page: s.pageId, images };
}

/** Put a project file into the editor. */
async function loadProjectFile(f: ProjectFile, path: string | null, dirty: boolean) {
  if (f.app !== "PiLight" && f.app !== "SME-Burn") throw new Error("Not a PiLight project");
  // projects saved before a setting existed get its default
  const fix = (d: Doc): Doc => ({ ...d, layers: d.layers.map((l, i) => makeLayer(i, l)) });
  const pages = f.pages?.length
    ? f.pages.map((p, i) => ({ id: p.id || newPageId(), name: p.name || `Page ${i + 1}`, doc: fix(p.doc) }))
    : [{ id: newPageId(), name: "Page 1", doc: fix(f.doc) }];
  for (const [id, url] of Object.entries(f.images)) {
    await api.importImage(url, id);
    await cacheImage(id, url);
  }
  const m = getState().machines.find((x) => x.id === f.machineId);
  resetHistory();
  setPages(pages, f.page ?? "");
  setState({ projectPath: path, dirty, ...(m ? { machine: m } : {}) });
}

// ---------------------------------------------------------------- autosave / recovery

const AUTOSAVE = "autosave.pilight";
let lastAutosave = "";

/** Called every 30 s: keep a copy of unsaved work in the app's data folder. */
export async function autosaveTick() {
  const s = getState();
  if (!s.dirty || !allPages().some((p) => p.doc.items.length)) return;
  const json = JSON.stringify({ ...projectFile(), savedAt: Date.now(), projectPath: s.projectPath });
  if (json === lastAutosave) return;
  try {
    await invoke("appdata_save", { name: AUTOSAVE, json });
    lastAutosave = json;
  } catch {
    /* try again next time */
  }
}

/** The work is safe in a real file (or deliberately thrown away): forget the autosave. */
export function clearAutosave() {
  lastAutosave = "";
  invoke("appdata_save", { name: AUTOSAVE, json: "" }).catch(() => {});
}

/**
 * Quit / close the window: with unsaved changes, ask first. Leaving without
 * saving forgets the autosave too, so there's no recovery prompt next time.
 */
export async function requestClose() {
  if (getState().dirty && getState().doc.items.length) {
    const leave = await ask("You have unsaved changes. Close without saving them?", {
      title: "Unsaved changes",
      kind: "warning",
      okLabel: "Close without saving",
      cancelLabel: "Keep editing",
    });
    if (!leave) return;
  }
  await invoke("appdata_save", { name: AUTOSAVE, json: "" }).catch(() => {});
  await getCurrentWindow().destroy();
}

/** On launch: offer back anything that wasn't saved last time. */
export async function offerRecovery() {
  let raw = "";
  try {
    raw = await invoke<string>("appdata_load", { name: AUTOSAVE });
  } catch {
    return;
  }
  if (!raw.trim()) return;
  try {
    const f = JSON.parse(raw) as ProjectFile & { savedAt?: number; projectPath?: string | null };
    const when = f.savedAt ? new Date(f.savedAt).toLocaleString() : "earlier";
    const name = f.projectPath ? f.projectPath.split(/[\\/]/).pop() : "an untitled design";
    const yes = await ask(`PiLight closed with unsaved changes to ${name} (autosaved ${when}). Recover them?`, {
      title: "Recover unsaved work",
      kind: "warning",
      okLabel: "Recover",
      cancelLabel: "Discard",
    });
    if (yes) {
      await loadProjectFile(f, f.projectPath ?? null, true);
      toast("Recovered — save it to keep it.");
    } else {
      clearAutosave();
    }
  } catch (e) {
    toast(`The autosave couldn't be read (${e}) — it has been set aside.`, "error");
    clearAutosave();
  }
}

export async function openProject() {
  // .smeb: projects saved before the app was renamed
  const path = await open({ filters: [{ name: "PiLight Project", extensions: ["pilight", "smeb"] }] });
  if (!path || Array.isArray(path)) return;
  try {
    await loadProjectFile(JSON.parse(await api.readText(path)) as ProjectFile, path, false);
    clearAutosave();
  } catch (e) {
    toast(`Could not open project: ${e}`, "error");
  }
}

// ---------------------------------------------------------------- output

let genSeq = 0;
let outputMachine: unknown = null;
let outputHead = "";
let outputSel = "";

/**
 * The machine as the job will run: in Current position mode the head's
 * position goes in; without one (not connected) the job stays where it is.
 */
function placedMachine(m: Machine): Machine {
  const sf = m.startFrom;
  if (sf?.mode !== "current") return m;
  const st = getState().status;
  if (!getState().connected || !st?.hasPos) return { ...m, startFrom: { ...sf, mode: "absolute" } };
  return { ...m, startFrom: { ...sf, headX: st.x, headY: st.y } };
}
const headKey = (m: Machine) => (m.startFrom?.mode === "current" ? `${m.startFrom.mode}:${m.startFrom.headX.toFixed(2)},${m.startFrom.headY.toFixed(2)}` : "");

export async function generateNow() {
  const s = getState();
  if (!s.machine) return null;
  const placed = placedMachine(s.machine);
  const hk = headKey(placed);
  // "Cut selected graphics": only the selection (whole groups) goes to the job
  const only = s.cutSelected && s.selection.length ? withGroups(s.selection, s.doc.items) : null;
  const sk = only ? only.slice().sort().join(",") : "";
  if (s.output && s.outputFor === s.doc && outputMachine === s.machine && outputHead === hk && outputSel === sk) return s.output;
  const seq = ++genSeq;
  const doc = only ? { ...s.doc, items: s.doc.items.filter((i) => only.includes(i.id)) } : s.doc;
  setState({ generating: true, genError: null });
  try {
    const out = await api.generate(doc, placed);
    if (seq === genSeq) {
      outputMachine = s.machine;
      outputHead = hk;
      outputSel = sk;
      setState({ output: out, outputFor: s.doc, generating: false });
    }
    return out;
  } catch (e) {
    if (seq === genSeq) setState({ generating: false, genError: String(e) });
    toast(String(e), "error");
    return null;
  }
}

export async function exportMachineFile() {
  const out = await generateNow();
  if (!out) return;
  const ext = getState().drivers.find((d) => d.controller === getState().machine?.controller && d.ready)?.ext ?? "gcode";
  const path = await save({ filters: [{ name: "Machine file", extensions: [ext, "nc", "gc"] }], defaultPath: `job.${ext}` });
  if (!path) return;
  await api.writeText(path, out.gcode);
  toast(`Exported ${path.split(/[\\/]/).pop()}`);
}

// ---------------------------------------------------------------- arrange

export function deleteSelection() {
  const sel = new Set(getState().selection);
  if (!sel.size) return;
  commit({ ...getState().doc, items: getState().doc.items.filter((i) => !sel.has(i.id)) }, { selection: [] });
}

function cloneWithNewGroups(items: Item[], dx: number, dy: number): Item[] {
  const remap = new Map<string, string>();
  return items.map((it) => {
    const c = { ...translate(structuredClone(it), dx, dy), id: newId() } as Item;
    if (it.groupId) {
      if (!remap.has(it.groupId)) remap.set(it.groupId, newId("g"));
      c.groupId = remap.get(it.groupId);
    }
    return c;
  });
}

export function duplicateSelection() {
  const items = cloneWithNewGroups(selectedItems(), 5, 5);
  if (items.length) addItems(items);
}

let clipboard: Item[] = [];
/** Is there anything to paste? (for menus) */
export const pasteHasContent = () => clipboard.length > 0;

/** Put the selected objects on another layer. */
/** Pictures belong on Image layers; shapes and text on any other kind. */
export const fitsLayer = (it: Item, l: Layer) => (it.kind === "image") === (l.mode === "image");

/** Move the selected objects that suit the layer onto it (others stay put). */
export function moveSelectionToLayer(layerId: string) {
  const st = getState();
  const l = st.doc.layers.find((x) => x.id === layerId);
  if (!l) return;
  const ids = new Set(st.doc.items.filter((it) => st.selection.includes(it.id) && fitsLayer(it, l)).map((it) => it.id));
  if (!ids.size) return;
  commit({ ...st.doc, items: st.doc.items.map((it) => (ids.has(it.id) ? { ...it, layerId } : it)) }, { activeLayerId: layerId });
}
export function copySelection() {
  clipboard = selectedItems().map((i) => structuredClone(i));
}
export function cutSelection() {
  copySelection();
  deleteSelection();
}
export function pasteClipboard() {
  if (!clipboard.length) return;
  const items = cloneWithNewGroups(clipboard, 10, 10);
  clipboard = items.map((i) => structuredClone(i));
  addItems(items);
}

export function align(how: string) {
  const items = selectedItems();
  const m = getState().machine;
  if (!items.length) return;
  const all = unionBox(items)!;
  const target = how === "centerBed" && m ? { minX: 0, minY: 0, maxX: m.bedW, maxY: m.bedH } : all;
  const ids = new Set(items.map((i) => i.id));
  const moved = getState().doc.items.map((it) => {
    if (!ids.has(it.id)) return it;
    const b = how === "centerBed" ? all : itemBox(it);
    let dx = 0, dy = 0;
    if (how === "alignLeft") dx = target.minX - b.minX;
    if (how === "alignRight") dx = target.maxX - b.maxX;
    if (how === "alignHCenter" || how === "centerBed") dx = (target.minX + target.maxX) / 2 - (b.minX + b.maxX) / 2;
    if (how === "alignTop") dy = target.minY - b.minY;
    if (how === "alignBottom") dy = target.maxY - b.maxY;
    if (how === "alignVCenter" || how === "centerBed") dy = (target.minY + target.maxY) / 2 - (b.minY + b.maxY) / 2;
    return translate(it, dx, dy);
  });
  commit({ ...getState().doc, items: moved });
}

export function flip(horizontal: boolean) {
  const items = selectedItems();
  const b = unionBox(items);
  if (!b) return;
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  updateItems(items.map((i) => i.id), (it) =>
    mapItem(it, (p) => (horizontal ? { x: 2 * cx - p.x, y: p.y } : { x: p.x, y: 2 * cy - p.y })),
  );
}

export function rotateSelection(deg: number) {
  const items = selectedItems();
  const b = unionBox(items);
  if (!b) return;
  updateItems(items.map((i) => i.id), (it) => rotateAbout(it, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, deg));
}

export async function traceSelection(smooth = true, centreline = false) {
  const imgs = selectedItems().filter((i): i is ImageItem => i.kind === "image");
  if (!imgs.length) return toast("Select a bitmap image to trace.", "error");
  const made: Item[] = [];
  for (const im of imgs) {
    // centreline: one line down the middle of each stroke (branches under 1 mm are dropped)
    let raw = centreline
      ? await api.traceCenterline(im.imageId, im.x, im.y, im.w, im.h, 0.5, 1)
      : await api.traceImage(im.imageId, im.x, im.y, im.w, im.h, 0.5);
    if (smooth) {
      // tolerance ≈ one source pixel, so curves follow the picture but not its staircase
      const info = imageCache.get(im.imageId)?.el;
      const px = info?.naturalWidth ? im.w / info.naturalWidth : 0.1;
      raw = await api.fitCurves(raw, Math.min(0.25, Math.max(0.02, px)), 50);
    }
    // the tracer works in the unrotated picture; place outlines where the image actually is
    const toWorld = imageToWorld(im);
    const traced: Item = { kind: "vector", id: newId(), layerId: layerFor("line"), name: `${centreline ? "Centreline" : "Trace"} of ${im.name}`, paths: raw };
    made.push(im.rotation || im.flipX || im.flipY ? mapItem(traced, toWorld) : traced);
  }
  addItems(made);
  const n = made.reduce((t, m) => t + (m.kind === "vector" ? m.paths.length : 0), 0);
  toast(centreline ? `Traced ${n} centre lines — put them on a line layer to engrave each stroke once.` : `Traced ${n} outlines`);
}

/** Power × speed grid. Each cell gets its own layer so settings can differ. */
/** Tools ▸ Material Test…: open the generator. */
export function materialTest() {
  setState({ materialTestOpen: true });
}

/**
 * Build a test grid: one layer per cell (so each burns with its own values),
 * labels engraved on their own layer, the whole lot grouped so it moves as one.
 */
export async function materialTestGrid(spec: TestSpec) {
  const m = getState().machine;
  const galvo = m?.motion === "galvo";
  const plan = planTest(spec, defaultSpeedUnit(getState().units));
  const doc = getState().doc;
  const layers = [...doc.layers];
  const gid = newId("g");
  const items: Item[] = [];
  for (const c of plan.cells) {
    const l = makeLayer(layers.length, { ...c.settings, name: c.name });
    layers.push(l);
    items.push({ kind: "vector", id: newId(), layerId: l.id, name: c.name, paths: [rectPath(c.x, c.y, spec.cell, spec.cell)], groupId: gid });
  }
  if (plan.labels.length) {
    const lab = makeLayer(layers.length, { name: "Test labels", mode: "fill", speed: galvo ? 1000 : Math.max(spec.base.speed, 100), powerMax: 30, interval: galvo ? 0.03 : 0.1, color: "#9aa3ad" });
    layers.push(lab);
    for (const t of plan.labels) {
      try {
        const ts: TextSpec = { content: t.text, font: "Helvetica", size: spec.labelSize, bold: true, italic: false };
        const paths = await textToPaths(ts, t.x, t.y);
        items.push({ kind: "vector", id: newId(), layerId: lab.id, name: `Label ${t.text}`, paths, groupId: gid });
      } catch {
        /* a missing label isn't worth failing the grid for */
      }
    }
  }
  commit({ ...getState().doc, layers, items: [...getState().doc.items, ...items] }, { selection: items.map((i) => i.id) });
  const r = PARAM_INFO[spec.rows.param].label.toLowerCase(), c = PARAM_INFO[spec.cols.param].label.toLowerCase();
  toast(`Added a ${spec.rows.count}×${spec.cols.count} test: rows = ${r}, columns = ${c}${plan.labels.length ? ", labels on their own layer" : ""}.`);
}

// ---------------------------------------------------------------- laser

/** The USB port a serial laser is on: the one it used last if it's still there, otherwise the first
 *  USB serial adapter plugged in (no port list to pick from; LightBurn-style "it just finds it").
 *  Only USB adapters count: built-in ports (macOS's debug console…) are never a laser. */
async function findSerialPort(saved: string): Promise<string> {
  const ports = (await api.listPorts().catch(() => [])).filter((p) => p.desc);
  if (saved && ports.some((p) => p.name === saved)) return saved;
  const port = ports[0];
  if (!port) throw new Error("No laser found on USB. Check the cable and that the laser is switched on.");
  log({ dir: "info", text: `Using USB port ${port.name}${port.desc ? ` (${port.desc})` : ""}.` });
  return port.name;
}

export async function connectLaser() {
  const s = getState();
  if (!s.machine) return;
  if (s.connKind === "file") return exportMachineFile();
  try {
    let address = s.address;
    if (s.connKind === "serial") {
      address = await findSerialPort(s.address);
      if (address !== s.address) {
        setState({ address });
        patchMachine({ connKind: "serial", address });
      }
    }
    await api.setSimSpeed(s.simSpeed);
    await api.connect(s.connKind, address, s.machine);
    setState({ connected: true, status: null, progress: null });
    // the virtual laser is watched in the Virtual Laser window
    if (s.connKind === "virtual") openSimWindow().catch(() => {});
    // lasers set to home when connected (not the virtual one, unless asked)
    if (s.machine.homeOnConnect && s.connKind !== "virtual") home();
  } catch (e) {
    toast(String(e), "error");
  }
}

/** At launch: connect to the last-used laser the way it connected before.
 * Quiet when it can't be reached (a note in the console, no error pop-up). */
export async function autoConnect() {
  const s = getState();
  const m = s.machine;
  if (!m || s.connected || !getPrefs().connectOnStart) return;
  const k = m.connKind;
  if (!k || k === "file" || m.fileOnly) return;
  if (k !== "virtual" && k !== "serial" && !m.address) return; // never connected anywhere yet
  setState({ connKind: k, address: m.address ?? "" });
  try {
    const address = k === "serial" ? await findSerialPort(m.address ?? "") : m.address ?? "";
    if (address !== (m.address ?? "")) { setState({ address }); patchMachine({ address }); }
    await api.setSimSpeed(s.simSpeed);
    await api.connect(k, address, m);
    setState({ connected: true, status: null, progress: null });
    if (k === "virtual") openSimWindow().catch(() => {});
    log({ dir: "info", text: `Connected to ${m.name} automatically.` });
    if (m.homeOnConnect && k !== "virtual") home();
  } catch (e) {
    log({ dir: "info", text: `Couldn't connect to ${m.name} automatically (${e}). Press Connect when it's ready.` });
  }
}

export async function disconnectLaser() {
  await api.disconnect();
  // the Virtual Laser window goes with the virtual laser (it comes back, burns and all, on Connect)
  if (getState().connKind === "virtual") hideSimWindow();
  setState({ connected: false, status: null });
}

/** Lasers that take the whole job as a file (xTool over the network): Start uploads it first. */
const UPLOADS = new Set(["xtool-v2", "xtool-wifi"]);

export async function startJob() {
  const s = getState();
  if (s.upload) return toast("The job is still on its way to the laser.", "info");
  if (s.connKind === "file" && !s.connected) return exportMachineFile();
  if (!s.connected) return toast("Connect to a laser (or a virtual laser) first.", "error");
  if (s.machine?.startFrom?.mode === "current" && !s.status?.hasPos)
    return toast("Start From is set to Current position, but the laser hasn't reported where the head is yet.", "error");
  if (hasVariableText()) await refreshVariableText(); // dates / times are "now"
  const out = await generateNow();
  if (!out) return;
  if (!out.stats.moves) return toast("Nothing to burn — add shapes and enable a layer.", "error");
  if (s.connKind === "virtual") await openSimWindow(); // watch it burn, from the first move
  // "Sending the job to the laser…" from here until the laser has the file (or it fails)
  const uploads = !!s.connKind && UPLOADS.has(s.connKind);
  if (uploads) setState({ upload: { state: "preparing", since: Date.now() } });
  try {
  if (s.machine && ((s.machine.controller === "xtool" && s.machine.family === "xtool-v2" && s.connKind === "xtool-v2") || s.connKind === "usb-galvo")) {
    // xTool V2 (X1, M2, …): send the prepared job file; the machine pairs and runs it on a button press.
    // Galvo cards on USB (BSL): the same planned job; the session turns it into the card's moves.
    const only = s.cutSelected && s.selection.length ? withGroups(s.selection, s.doc.items) : null;
    const jobDoc = only ? { ...s.doc, items: s.doc.items.filter((i) => only.includes(i.id)) } : s.doc;
    await api.sendXtoolV2Job(jobDoc, placedMachine(s.machine), s.materialHeight);
  } else {
    await api.startJob(out.gcode);
  }
  } catch (e) {
    if (uploads) setState({ upload: null });
    throw e;
  }
  const st = getState();
  setState({ series: onStart(st.series, st.seriesCfg) });
  jobStarted({
    project: st.projectPath ? st.projectPath.split(/[\\/]/).pop()!.replace(/\.(pilight|smeb)$/, "") : "Untitled",
    machine: st.machine?.name ?? "",
    connection: st.connKind,
    layers: out.layerIds.map((id) => st.doc.layers.find((l) => l.id === id)?.name ?? id),
    estimateS: out.stats.timeS,
    cutMm: out.stats.cutMm,
  });
  await advanceVars();
}

/** What Frame traces: the job, plus tool layers (never burned, but framed: guides and jigs show where the
 * work goes). With output-on tool layers the frame is planned from a copy where they're plain line layers. */
async function frameOutput() {
  const s = getState();
  if (!s.machine) return null;
  if (!s.doc.layers.some((l) => l.mode === "tool" && l.enabled)) return generateNow();
  const only = s.cutSelected && s.selection.length ? withGroups(s.selection, s.doc.items) : null;
  const doc = {
    ...s.doc,
    items: only ? s.doc.items.filter((i) => only.includes(i.id)) : s.doc.items,
    layers: s.doc.layers.map((l) => (l.mode === "tool" ? { ...l, mode: "line" as const, passes: 1 } : l)),
  };
  try {
    return await api.generate(doc, placedMachine(s.machine));
  } catch (e) {
    toast(String(e), "error");
    return null;
  }
}

export async function frameJob() {
  const s = getState();
  if (!s.connected) return toast("Connect to a laser (or a virtual laser) first.", "error");
  const out = await frameOutput();
  if (!out || !s.machine) return;
  const b = out.stats.bbox;
  // An empty job's bbox comes back as Infinity, which JSON turns into null —
  // and isFinite(null) is true, so guard on the move count and real numbers.
  const finite = (v: number | null | undefined) => typeof v === "number" && isFinite(v);
  if (!out.stats.moves || !finite(b.minX) || !finite(b.minY) || !finite(b.maxX) || !finite(b.maxY) || b.maxX < b.minX) {
    return toast("Nothing to frame — add a shape on a layer with its output on.", "error");
  }
  const m = s.machine;
  if ((m.controller === "xtool" && m.family === "xtool-v2" && s.connKind === "xtool-v2") || s.connKind === "usb-galvo") {
    // xTool V2 (X1…): the machine traces the outline with its red dot, started on its button;
    // galvo cards on USB (BSL): the session traces it laser-off until Stop
    const loop: [number, number][] =
      s.frameMode === "outline" && out.hull && out.hull.length >= 3
        ? out.hull.map(([x, y]) => [x, y] as [number, number])
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]];
    return api.frameXtoolV2([...loop, loop[0]], placedMachine(m), s.materialHeight).catch((e) => toast(String(e), "error"));
  }
  const tm = (x: number, y: number) => {
    if (m.origin === "frontLeft") return [x, m.bedH - y];
    if (m.origin === "center") return [x - m.bedW / 2, m.bedH / 2 - y];
    return [x, y];
  };
  const f = Math.min(m.maxRate, 3000);
  const st = getState().status;
  const hull = out.hull;
  let moves: string[];
  const r = m.rotary;
  if (r?.enabled && m.motion === "gantry") {
    // same surface → rotation mapping as the job (top edge stays put)
    const corners =
      s.frameMode === "outline" && hull && hull.length >= 3
        ? [...hull, hull[0]]
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY], [b.minX, b.minY]];
    const surf = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
    const k = (r.axis === "y" ? r.stepsPerRotation / r.yStepsPerMm : 360) / surf;
    const sign = r.reverse ? -1 : 1;
    moves = corners.map(([x, y]) => {
      const d = sign * k * (y - b.minY);
      if (r.axis === "a") {
        const [mx] = tm(x, b.minY);
        return `G1 X${mx.toFixed(3)} A${d.toFixed(3)} F${f}`;
      }
      const [mx, my] = tm(x, b.minY + d);
      return `G1 X${mx.toFixed(3)} Y${my.toFixed(3)} F${f}`;
    });
  } else {
    // Trace the loop starting at the point nearest the head, so each side is
    // drawn once and the head finishes exactly where it began (in
    // Current-position mode that point is the job's anchor — no doubled side).
    const loop = (
      s.frameMode === "outline" && hull && hull.length >= 3
        ? hull
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]]
    ).map(([x, y]) => tm(x, y));
    let start = 0;
    if (st?.hasPos) {
      let best = Infinity;
      loop.forEach(([x, y], i) => {
        const d = (x - st.mx) ** 2 + (y - st.my) ** 2;
        if (d < best) {
          best = d;
          start = i;
        }
      });
    }
    const path = loop.map((_, i) => loop[(start + i) % loop.length]);
    path.push(path[0]); // close the loop back to the start point
    moves = path.map(([x, y]) => `G1 X${x.toFixed(3)} Y${y.toFixed(3)} F${f}`);
  }
  // xTool jobs start with G92 X0 Y0 at the head's position, so a frame must
  // use the same origin and return there, or the next job would shift.
  const lines =
    m.controller === "xtool"
      ? [...(m.homeFirst ? ["M28"] : []), "G92 X0 Y0", "G90", "M5", ...moves, `G0 X0 Y0 F${f}`]
      : ["G90", "M5", ...moves];
  await api.frameJob(lines.join("\n"));
}

let paused = false;
export async function pauseResume() {
  paused = !paused;
  await api.realtime(paused ? 0x21 : 0x7e);
}

/** Galvo lasers on USB with auto focus (ComMarker COX): the head finds the best height with its sensor. */
export function canAutoFocus(s = getState()) {
  return s.connKind === "usb-galvo" && s.machine?.controller === "bsl" && !!s.machine.autoFocus;
}

export async function focusLaser() {
  const s = getState();
  if (!s.connected || !s.machine) return toast("Connect to the laser first.", "error");
  setState({ measuring: true });
  try {
    await api.measureXtoolHeight({ x: 0, y: 0 }, placedMachine(s.machine), 0);
  } catch (e) {
    setState({ measuring: false });
    toast(String(e), "error");
  }
}

export async function stopLaser() {
  paused = false;
  jobStopping();
  setState({ series: { kind: "idle" } });
  await api.stopJob().catch(() => {});
}

export const home = () => api.sendLine("$H").catch((e) => toast(String(e), "error"));

export function jog(dx: number, dy: number, step: number, feed: number) {
  // design Y is down; machine Y direction depends on origin
  const m = getState().machine;
  const ySign = m?.origin === "rearLeft" ? 1 : -1;
  api.sendLine(`$J=G91 G21 X${(dx * step).toFixed(3)} Y${(dy * step * ySign).toFixed(3)} F${feed}`).catch((e) => toast(String(e), "error"));
}

// ---------------------------------------------------------------- design tools

/** Expand a set of ids to include every member of any group they belong to. */
export function withGroups(ids: string[], items = getState().doc.items): string[] {
  const groups = new Set(items.filter((i) => ids.includes(i.id) && i.groupId).map((i) => i.groupId));
  return items.filter((i) => ids.includes(i.id) || (i.groupId && groups.has(i.groupId))).map((i) => i.id);
}

export function groupSelection() {
  const sel = getState().selection;
  if (sel.length < 2) return toast("Select two or more objects to group.");
  const gid = newId("g");
  updateItems(sel, (it) => ({ ...it, groupId: gid }));
}

export function ungroupSelection() {
  const sel = getState().selection;
  updateItems(sel, (it) => {
    const { groupId: _g, ...rest } = it;
    return rest as Item;
  });
}

export function distribute(horizontal: boolean) {
  const items = selectedItems();
  if (items.length < 3) return toast("Select three or more objects to distribute.");
  const boxes = items.map((it) => ({ it, b: itemBox(it) }));
  const key = (b: ReturnType<typeof itemBox>) => (horizontal ? (b.minX + b.maxX) / 2 : (b.minY + b.maxY) / 2);
  boxes.sort((a, c) => key(a.b) - key(c.b));
  const first = key(boxes[0].b), last = key(boxes[boxes.length - 1].b);
  const step = (last - first) / (boxes.length - 1);
  const moves = new Map(boxes.map(({ it, b }, i) => [it.id, first + i * step - key(b)]));
  commit({
    ...getState().doc,
    items: getState().doc.items.map((it) => {
      const d = moves.get(it.id);
      return d == null ? it : translate(it, horizontal ? d : 0, horizontal ? 0 : d);
    }),
  });
}

const OP_NAMES = { union: "Weld", subtract: "Subtract", intersect: "Intersect", exclude: "Exclude" } as const;

export async function booleanSelection(op: keyof typeof OP_NAMES) {
  const s = getState();
  // keep click order so "subtract" removes later picks from the first one
  const items = s.selection.map((id) => s.doc.items.find((i) => i.id === id)).filter((i): i is VectorItem => i?.kind === "vector");
  if (items.length < 2) return toast(`${OP_NAMES[op]} needs two or more closed vector shapes selected.`);
  try {
    const paths = await api.booleanOp(items.map((i) => i.paths), op);
    if (!paths.length) return toast("The result is empty — the shapes don't overlap that way.", "error");
    const it: VectorItem = { kind: "vector", id: newId(), layerId: items[0].layerId, name: `${OP_NAMES[op]} result`, paths };
    const remove = new Set(items.map((i) => i.id));
    commit({ ...s.doc, items: [...s.doc.items.filter((i) => !remove.has(i.id)), it] }, { selection: [it.id] });
  } catch (e) {
    toast(String(e), "error");
  }
}

export async function offsetSelection(distance: number, round: boolean, keepOriginal: boolean) {
  const s = getState();
  const items = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  if (!items.length) return toast("Select closed vector shapes to offset.");
  try {
    const made: VectorItem[] = [];
    for (const it of items) {
      const paths = await api.offsetPaths(it.paths, distance, round);
      if (paths.length) made.push({ kind: "vector", id: newId(), layerId: it.layerId, name: `${it.name} ${distance > 0 ? "outset" : "inset"} ${fmtLen(Math.abs(distance), getState().units)}`, paths });
    }
    if (!made.length) return toast("Nothing left — the inset is larger than the shape.", "error");
    const remove = keepOriginal ? new Set<string>() : new Set(items.map((i) => i.id));
    commit({ ...s.doc, items: [...s.doc.items.filter((i) => !remove.has(i.id)), ...made] }, { selection: made.map((m) => m.id) });
  } catch (e) {
    toast(String(e), "error");
  }
}

/** Give each copy of a multi-object selection its own group so copies move as units. */
function asCopy(items: Item[], f: (it: Item) => Item): Item[] {
  const gid = items.length > 1 ? newId("g") : undefined;
  return items.map((it) => {
    const c = { ...f(it), id: newId() } as Item;
    if (gid) c.groupId = gid;
    else delete c.groupId;
    return c;
  });
}

/** Copies for a grid array (the selection itself is the first cell). */
export function gridCopies(items: Item[], cols: number, rows: number, gapX: number, gapY: number): Item[] {
  const b = unionBox(items);
  if (!b) return [];
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  const out: Item[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) if (r || c) out.push(...asCopy(items, (it) => translate(it, c * (w + gapX), r * (h + gapY))));
  return out;
}

export interface CircularOpts {
  count: number;
  /** centre of the ring, mm */
  cx: number;
  cy: number;
  /** angle to fill, degrees: 360 = evenly round the full circle, less = an arc including both ends */
  span: number;
  clockwise: boolean;
  /** turn each copy to keep facing the centre (spokes); otherwise copies keep their orientation */
  rotateCopies: boolean;
}

/** Default ring centre: directly below the selection, so the original sits at 12 o'clock. */
export function defaultRingCentre(items: Item[], radius: number) {
  const b = unionBox(items)!;
  return { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2 + radius };
}

/** Copies for a circular array (the selection itself is the first position). */
export function circularCopies(items: Item[], o: CircularOpts): Item[] {
  const b = unionBox(items);
  if (!b || o.count < 2) return [];
  const sx = (b.minX + b.maxX) / 2, sy = (b.minY + b.maxY) / 2;
  const full = o.span >= 360 - 1e-9;
  const step = (full ? 360 / o.count : o.span / (o.count - 1)) * (o.clockwise ? 1 : -1);
  const out: Item[] = [];
  for (let k = 1; k < o.count; k++) {
    const deg = step * k;
    if (o.rotateCopies) {
      out.push(...asCopy(items, (it) => rotateAbout(it, o.cx, o.cy, deg)));
    } else {
      const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      const nx = o.cx + (sx - o.cx) * c - (sy - o.cy) * s, ny = o.cy + (sx - o.cx) * s + (sy - o.cy) * c;
      out.push(...asCopy(items, (it) => translate(it, nx - sx, ny - sy)));
    }
  }
  return out;
}

/**
 * Copies along a path: the last item picked is the guide; the rest are copied
 * so their centre sits on it, evenly spaced (and turned to follow it, if asked).
 */
export function pathGuide(items: Item[], selection: string[]): { guide: Path; objects: Item[] } | null {
  if (items.length < 2) return null;
  const lastId = [...selection].reverse().find((id) => items.some((i) => i.id === id));
  const g = items.find((i) => i.id === lastId);
  if (!g || g.kind !== "vector" || !g.paths.length) return null;
  const guide = g.paths.reduce((a, b) => (pathLen(b) > pathLen(a) ? b : a));
  return { guide, objects: items.filter((i) => i.id !== g.id && !(g.groupId && i.groupId === g.groupId)) };
}
const pathLen = (p: Path) => p.pts.reduce((t, q, i) => (i ? t + Math.hypot(q.x - p.pts[i - 1].x, q.y - p.pts[i - 1].y) : 0), 0) + (p.closed && p.pts.length > 1 ? Math.hypot(p.pts[0].x - p.pts[p.pts.length - 1].x, p.pts[0].y - p.pts[p.pts.length - 1].y) : 0);

export function alongPathCopies(objects: Item[], guide: Path, o: AlongPath): Item[] {
  const b = unionBox(objects);
  if (!b) return [];
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  return alongPathPlacements(guide, o).flatMap((p) =>
    asCopy(objects, (it) => translate(p.deg ? rotateAbout(it, cx, cy, p.deg) : it, p.x - cx, p.y - cy)),
  );
}

/** Add array copies to the design and select the whole set. */
export function commitCopies(copies: Item[]) {
  if (!copies.length) return;
  const s = getState();
  commit({ ...s.doc, items: [...s.doc.items, ...copies] }, { selection: [...s.selection, ...copies.map((m) => m.id)], ghosts: [] });
  toast(`Added ${copies.length} cop${copies.length === 1 ? "y" : "ies"}.`);
}

export function gridArray(cols: number, rows: number, gapX: number, gapY: number) {
  const items = selectedItems();
  if (!items.length) return toast("Select something to array.");
  commitCopies(gridCopies(items, cols, rows, gapX, gapY));
}

export function updateShape(id: string, patch: Partial<ShapeSpec>) {
  updateItems([id], (it) => {
    if (it.kind !== "vector" || !it.shape) return it;
    const shape = { ...it.shape, ...patch };
    shape.radius = Math.max(0, shape.type === "rect" ? Math.min(shape.radius, shape.w / 2, shape.h / 2) : shape.radius);
    return { ...it, shape, paths: shapePaths(shape) };
  });
}

// ---------------------------------------------------------------- node editing
// Node ops work on Bézier nodes. Plain polylines are treated as corner nodes
// and stay plain polylines unless a handle is added.

export const nodeKey = (pi: number, ki: number) => `${pi}:${ki}`;
export const parseKey = (k: string) => k.split(":").map(Number) as [number, number];

/** Path from nodes: keeps curves when there are handles, else a plain polyline. */
export function fromNodes(nodes: CurveNode[], closed: boolean): Path {
  return nodes.some(hasHandles) ? withNodes(nodes, closed) : { closed, pts: nodes.map((n) => ({ x: n.x, y: n.y })) };
}

/** Replace an item's paths, turning editable shapes / text into plain paths. */
export function setPaths(id: string, paths: Path[], extra: Partial<import("./store").AppState> = {}) {
  const doc = getState().doc;
  commit(
    {
      ...doc,
      items: doc.items.map((it) => {
        if (it.id !== id || it.kind !== "vector") return it;
        const { shape: _s, text: _t, ...rest } = it;
        return { ...rest, paths };
      }),
    },
    extra,
  );
}

const editTarget = () => {
  const s = getState();
  const it = s.doc.items.find((i) => i.id === s.selection[0]);
  return it?.kind === "vector" ? it : null;
};

/** Group selected node keys by path index (sorted). */
function keysByPath(keys: string[]) {
  const m = new Map<number, number[]>();
  for (const k of keys) {
    const [pi, ki] = parseKey(k);
    m.set(pi, [...(m.get(pi) ?? []), ki].sort((a, b) => a - b));
  }
  return m;
}

/** Apply fn to the nodes of every path that has selected nodes (or all paths). */
function editNodes(fn: (nodes: CurveNode[], sel: Set<number>, p: Path) => Path[] | Path | null, allIfNone = false, extra = {}) {
  const it = editTarget();
  if (!it) return;
  const by = keysByPath(getState().nodeSel);
  const out: Path[] = [];
  it.paths.forEach((p, pi) => {
    const ks = by.get(pi);
    if (!ks && !(allIfNone && by.size === 0)) return out.push(p);
    const r = fn(nodesOf(p), new Set(ks ?? []), p);
    if (r) Array.isArray(r) ? out.push(...r) : out.push(r);
  });
  const kept = out.filter((p) => (p.nodes ?? p.pts).length >= 2);
  if (!kept.length) {
    commit({ ...getState().doc, items: getState().doc.items.filter((i) => i.id !== it.id) }, { selection: [], nodeSel: [] });
    return;
  }
  setPaths(it.id, kept, extra);
}

export function deleteNodes() {
  if (!getState().nodeSel.length) return;
  editNodes((nodes, sel, p) => {
    const left = nodes.filter((_, i) => !sel.has(i));
    return fromNodes(left, p.closed && left.length >= 3);
  }, false, { nodeSel: [] });
}

/** Open a closed path at the node, or split an open path in two there. */
export function breakAtNode() {
  if (!getState().nodeSel.length) return toast("Select a node to break the path at.");
  editNodes((nodes, sel, p) => {
    const k = Math.min(...sel);
    if (p.closed) {
      const first = { ...nodes[k], in: undefined };
      const last = { ...nodes[k], out: undefined };
      return fromNodes([first, ...nodes.slice(k + 1), ...nodes.slice(0, k), last], false);
    }
    if (k > 0 && k < nodes.length - 1)
      return [fromNodes([...nodes.slice(0, k), { ...nodes[k], out: undefined }], false), fromNodes([{ ...nodes[k], in: undefined }, ...nodes.slice(k + 1)], false)];
    return fromNodes(nodes, false);
  }, false, { nodeSel: [] });
}

/** Close open paths (or open closed ones) that contain a selected node — all paths if none selected. */
export function toggleClosed() {
  editNodes((nodes, _sel, p) => fromNodes(nodes, nodes.length >= 3 ? !p.closed : p.closed), true);
}

const reverseNodes = (ns: CurveNode[]) => [...ns].reverse().map((n) => ({ ...n, in: n.out, out: n.in }));

/** Join the two selected end nodes of open paths into one path. */
export function joinEnds() {
  const it = editTarget();
  const keys = getState().nodeSel.map(parseKey);
  if (!it || keys.length !== 2) return toast("Select exactly two end nodes to join.");
  const [[pa, ka], [pb, kb]] = keys;
  const A = it.paths[pa], B = it.paths[pb];
  const na = nodesOf(A), nb = nodesOf(B);
  const isEnd = (p: Path, n: CurveNode[], k: number) => !p.closed && (k === 0 || k === n.length - 1);
  if (!isEnd(A, na, ka) || !isEnd(B, nb, kb)) return toast("Both nodes must be ends of open paths.");
  if (pa === pb) return setPaths(it.id, it.paths.map((p, i) => (i === pa ? fromNodes(na, true) : p)), { nodeSel: [] });
  const a = ka === 0 ? reverseNodes(na) : na; // a ends at the picked node
  const b = kb === 0 ? nb : reverseNodes(nb); // b starts at the picked node
  setPaths(it.id, [...it.paths.filter((_, i) => i !== pa && i !== pb), fromNodes([...a, ...b], false)], { nodeSel: [] });
}

/** Remove near-collinear nodes. Paths that already have curves are left alone. */
export function simplifyNodes(tol: number) {
  const it = editTarget();
  if (!it) return;
  let before = 0, after = 0, skipped = 0;
  const paths = it.paths.map((p) => {
    if (pathHasCurves(p)) { skipped++; return p; }
    before += p.pts.length;
    const pts = simplifyPts(p.pts, tol, p.closed);
    after += pts.length;
    return { closed: p.closed, pts };
  });
  setPaths(it.id, paths, { nodeSel: [] });
  toast(`Simplified ${before.toLocaleString()} → ${after.toLocaleString()} nodes${skipped ? ` (${skipped} curved path(s) left as is)` : ""}`);
}

export function insertNodeAt(pi: number, seg: number, t: number) {
  const it = editTarget();
  if (!it) return;
  const paths = it.paths.map((p, i) => (i === pi ? fromNodes(insertAt(nodesOf(p), seg, t), p.closed) : p));
  setPaths(it.id, paths, { nodeSel: [nodeKey(pi, seg + 1)] });
}

export function nudgeNodes(dx: number, dy: number) {
  if (!getState().nodeSel.length) return;
  const mv = (q?: Pt) => q && { x: q.x + dx, y: q.y + dy };
  editNodes((nodes, sel, p) => fromNodes(nodes.map((n, i) => (sel.has(i) ? { ...n, x: n.x + dx, y: n.y + dy, in: mv(n.in), out: mv(n.out) } : n)), p.closed));
}

/** Smooth: give selected nodes (or all) smooth handles. Corner: remove their handles. */
export function setNodeKind(kind: "smooth" | "corner") {
  editNodes((nodes, sel, p) => {
    const all = sel.size === 0;
    const out = nodes.map((n, i) => {
      if (!all && !sel.has(i)) return n;
      if (kind === "corner") return { x: n.x, y: n.y };
      return autoSmooth(nodes, i, p.closed);
    });
    return fromNodes(out, p.closed);
  }, true);
}

/** Set an exact node position (moves its handles with it). */
export function moveNodeTo(pi: number, ki: number, x: number, y: number) {
  const it = editTarget();
  if (!it) return;
  const ns = nodesOf(it.paths[pi]);
  const n = ns[ki];
  const dx = x - n.x, dy = y - n.y;
  const mv = (q?: Pt) => q && { x: q.x + dx, y: q.y + dy };
  ns[ki] = { ...n, x, y, in: mv(n.in), out: mv(n.out) };
  setPaths(it.id, it.paths.map((p, i) => (i === pi ? fromNodes(ns, p.closed) : p)));
}

/** Can this item take a corner radius? (closed vector shapes, not ellipses or text) */
export function canRound(it: Item): boolean {
  if (it.kind !== "vector" || it.text) return false;
  if (it.shape) return radiusCapable(it.shape.type);
  // free-form curves keep their own shape; only straight-edged outlines get fillets
  return it.paths.some((p) => p.closed && p.pts.length >= 3) && !it.paths.some(pathHasCurves);
}

export const radiusOf = (it: Item) => (it.kind === "vector" && it.shape ? it.shape.radius : 0);

/** Set the corner radius on every selected item that supports one. */
export function setCornerRadius(radius: number) {
  const r = Math.max(0, radius);
  const ids = new Set(getState().selection);
  const doc = getState().doc;
  let changed = false;
  const items = doc.items.map((it) => {
    if (!ids.has(it.id) || !canRound(it) || it.kind !== "vector") return it;
    const shape = it.shape ?? pathSpec(it.paths);
    if (!shape) return it;
    changed = true;
    const next = { ...shape, radius: shape.type === "rect" ? Math.min(r, shape.w / 2, shape.h / 2) : r };
    return { ...it, shape: next, paths: shapePaths(next) };
  });
  if (changed) commit({ ...doc, items });
}

/** Replace selected vector shapes' outlines with fitted smooth curves. */
export async function smoothSelection(tolerance: number, cornerAngle = 50) {
  const items = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  if (!items.length) return toast("Select vector shapes to smooth.");
  let before = 0, after = 0;
  const done = new Map<string, Path[]>();
  for (const it of items) {
    const fitted = await api.fitCurves(it.paths, tolerance, cornerAngle);
    before += it.paths.reduce((n, p) => n + (p.nodes?.length ?? p.pts.length), 0);
    after += fitted.reduce((n, p) => n + (p.nodes?.length ?? p.pts.length), 0);
    done.set(it.id, fitted);
  }
  const doc = getState().doc;
  commit({
    ...doc,
    items: doc.items.map((it) => {
      const p = done.get(it.id);
      if (!p || it.kind !== "vector") return it;
      const { shape: _s, ...rest } = it;
      return { ...rest, paths: p };
    }),
  });
  toast(`Smoothed: ${before.toLocaleString()} → ${after.toLocaleString()} nodes (within ${fmtLen(tolerance, getState().units)}).`);
}

export const shapePathsOf = (it: Item): Path[] => (it.kind === "vector" ? it.paths : []);

// ---------------------------------------------------------------- menu

export const zoomBus = new Set<(cmd: "in" | "out" | "fit") => void>();

function inTextField() {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable);
}

export function handleMenu(id: string) {
  const map: Record<string, () => unknown> = {
    "file.new": newProject,
    "file.open": openProject,
    "file.save": () => saveProject(false),
    "file.saveAs": () => saveProject(true),
    "file.import": importDialog,
    "file.export": exportMachineFile,
    "app.quit": () => requestClose(),
    "file.exportSvg": exportArtworkSvg,
    "edit.undo": () => (inTextField() ? document.execCommand("undo") : undo()),
    "edit.redo": () => (inTextField() ? document.execCommand("redo") : redo()),
    "edit.duplicate": duplicateSelection,
    // (the Edit menu's own Cut / Copy / Paste are the OS's; these are for the context menu)
    "edit.cut": cutSelection,
    "edit.copy": copySelection,
    "edit.paste": pasteClipboard,
    "edit.delete": deleteSelection,
    "edit.selectAll": () => {
      if (inTextField()) return (document.activeElement as HTMLInputElement).select?.();
      // clicked into the console or the G-code view: select its text, as any app would
      const pane = (document.activeElement as HTMLElement | null)?.closest?.(".console, .gcode-text");
      if (pane) {
        const r = document.createRange();
        r.selectNodeContents(pane);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
        return;
      }
      setState({ selection: getState().doc.items.filter((i) => pickable(i)).map((i) => i.id) });
    },
    "arrange.flipH": () => flip(true),
    "arrange.flipV": () => flip(false),
    "arrange.rotate90": () => rotateSelection(90),
    "tools.trace": traceSelection,
    "tools.union": () => booleanSelection("union"),
    "tools.subtract": () => booleanSelection("subtract"),
    "tools.intersect": () => booleanSelection("intersect"),
    "tools.exclude": () => booleanSelection("exclude"),
    "tools.offset": () => (getState().selection.length ? setState({ view: "design" }) : toast("Select shapes, then use Offset in the Object panel.")),
    "tools.array": () => (getState().selection.length ? setState({ view: "design" }) : toast("Select objects, then use Grid array or Circular array in the Object panel.")),
    "arrange.group": groupSelection,
    "arrange.nest": () => nestSelection(),
    "arrange.ungroup": ungroupSelection,
    "arrange.distH": () => distribute(true),
    "arrange.distV": () => distribute(false),
    "tools.materialTest": materialTest,
    "tools.boxMaker": () => setState({ boxMakerOpen: true }),
    "tools.barcode": () => setState({ barcodeOpen: true }),
    "tools.join": () => cleanUp("join"),
    "tools.mask": maskImage,
    "tools.artLibrary": () => setState({ artLibraryOpen: true }),
    "arrange.breakApart": breakApart,
    "arrange.combine": combineSelection,
    "arrange.toPath": convertToPath,
    "tools.dedupe": () => cleanUp("dedupe"),
    "tools.library": () => setState({ libraryOpen: true }),
    "laser.add": () => setState({ addLaserOpen: true }),
    "laser.connect": () => (getState().connected ? null : connectLaser()),
    "laser.disconnect": disconnectLaser,
    "laser.home": home,
    "laser.frame": frameJob,
    "laser.start": startJob,
    "laser.pause": pauseResume,
    "laser.stop": stopLaser,
    "view.design": () => setState({ view: "design" }),
    "view.units": () => setUnits(getState().units === "mm" ? "in" : "mm"),
    "view.sim": () => { openSimWindow().catch((e) => toast(String(e), "error")); },
    "view.gcode": () => setState({ view: "gcode" }),
    "view.zoomIn": () => zoomBus.forEach((f) => f("in")),
    "view.zoomOut": () => zoomBus.forEach((f) => f("out")),
    "view.zoomFit": () => zoomBus.forEach((f) => f("fit")),
    "app.prefs": () => setState({ prefsOpen: true }),
    "app.about": () => setState({ aboutOpen: true }),
    "app.settings": () => {
      const m = getState().machine;
      if (m) setState({ machineDraft: m });
    },
    "help.shortcuts": () => setState({ helpOpen: "shortcuts" }),
    "help.start": () => setState({ helpOpen: "start" }),
    "help.report": () => reportIssue("bug"),
    "help.connection": () => openLaserTest(),
    "help.suggest": () => reportIssue("feature"),
    "help.virtualLaser": () => toast("Choose “Virtual” in the Laser panel and Connect. To test other software, run `npm run virtual-laser` and connect to TCP port 2323."),
    "sim.clear": clearSim,
  };
  if (id.startsWith("arrange.align") || id === "arrange.centerBed") return align(id.split(".")[1]);
  // View ▸ Panels toggles: show a hidden pane, or close a shown one.
  if (id.startsWith("view.panel.")) {
    const pane = id.slice("view.panel.".length) as PaneId;
    return placeOf(getLayout(), pane) ? closePane(pane) : showPane(pane);
  }
  map[id]?.();
}

/** This laser can measure the material with its red dot (a measured catalogue profile). */
export function canMeasureHeight(s = getState()) {
  return setsOwnFocus(s) && (!!xtoolProfileFor(s.machine) || s.machine?.motion === "galvo" || isPSeries(s));
}

/** xTool's P-series CO2 lasers (P2, P2S, P3) measure with their head's distance sensor; known once connected. */
export function isPSeries(s = getState()) {
  return /^P(2|2S|3)$/i.test(s.laserModel || s.machine?.model || "");
}

/** xTool galvos (F2 Ultra): the lift position its auto-focus reports on the bare bed, mm; material
 * height = reported z − this. The user's F2 Ultra, 2026-12-01: bare bed 7.62, a 5.94 mm jig plate 13.56. */
const GS_BED_Z = 7.62;

/** Lasers that set their own focus height from the material height (xTool X1 and kin, over the network). */
export function setsOwnFocus(s = getState()) {
  return !!s.machine && s.machine.controller === "xtool" && s.machine.family === "xtool-v2";
}

export function setMaterialHeight(h: number) {
  const v = Math.max(0, Math.round(h * 10) / 10);
  setState({ materialHeight: v });
  try {
    localStorage.setItem("pilight.materialHeight", String(v));
  } catch {
    /* not saved; fine */
  }
}

/** Show the material-height target so it can be placed (then "Measure here" measures). */
export function startHeightPick() {
  const s = getState();
  if (!s.machine || !s.connected || s.connKind !== "xtool-v2") return toast("Connect to the laser over the network first.", "error");
  // a galvo (F2 Ultra) measures at the field's centre: no target to place
  if (s.machine.motion === "galvo") return void measureMaterial();
  setState({ heightPicking: true });
}

export const cancelHeightPick = () => setState({ heightPicking: false });

/** Measure the material height with the laser's red dot, at the target on the canvas. */
export async function measureMaterial() {
  const s = getState();
  if (!s.machine || !s.connected || s.connKind !== "xtool-v2") return toast("Connect to the laser over the network first.", "error");
  setState({ measuring: true });
  try {
    const m = s.machine;
    if (m.motion === "galvo") {
      // F2 Ultra: its own auto-focus at the centre; it focuses itself and reports the height
      await api.measureXtoolHeight({ x: m.bedW / 2, y: m.bedH / 2 }, placedMachine(m), GS_BED_Z);
      return;
    }
    if (isPSeries(s)) {
      // P3: its own distance sensor at the target; the bed moves to focus
      const at = s.heightTarget ?? { x: m.bedW / 2, y: m.bedH / 2 };
      await api.measureXtoolHeight(at, placedMachine(m), 0);
      return;
    }
    const profile = xtoolProfileFor(m);
    if (!profile) {
      setState({ measuring: false, heightPicking: false });
      return toast("PiLight hasn't been set up to measure with this model yet — type the material height instead.", "error");
    }
    const at = s.heightTarget ?? { x: m.bedW / 2, y: m.bedH / 2 };
    await api.measureXtoolHeight(at, placedMachine(m), profile.bedBelowFocus);
  } catch (e) {
    setState({ measuring: false, heightPicking: false });
    toast(String(e), "error");
  }
}

// ---------------------------------------------------------------- bug reports

/** Public repository where people report problems and suggest features. */
export const ISSUES_REPO = "https://github.com/stevemakeseverything/PiLight-issues";
const CONNECTION: Record<string, string> = {
  serial: "USB", tcp: "Wi-Fi / network", "xtool-wifi": "Wi-Fi / network", "xtool-v2": "Wi-Fi / network",
  file: "Not connected / saving files", virtual: "Virtual laser",
};

/** Open a new report in the browser with PiLight's version, the computer and the laser filled in. */
/** Laser test: walk through connecting, framing, a tiny burn, Measure and the camera, and send a report.
 *  For the given laser (just added), or the one picked in the Laser pane. */
export function openLaserTest(m?: Machine) {
  const s = getState();
  const machine = m ?? (s.machine ? { ...s.machine, connKind: s.connKind, address: s.address } : null);
  if (!machine) return toast("Add a laser first (Laser pane ▸ Add laser…).", "error");
  if (s.connected && m && s.machine?.id !== m.id) disconnectLaser();
  setState({ laserTest: machine });
}

export async function reportIssue(kind: "bug" | "feature") {
  const q = new URLSearchParams({ template: `${kind}.yml` });
  const m = getState().machine;
  const laser = m ? (m.maker && m.model ? `${m.maker} ${m.model}` : m.name) : "none";
  if (kind === "bug") {
    const [version, os] = await Promise.all([
      import("@tauri-apps/api/app").then((a) => a.getVersion()).catch(() => ""),
      api.osVersion().catch(() => ""),
    ]);
    if (version) q.set("version", version);
    if (os) {
      q.set("os", os.startsWith("macOS") ? "macOS" : os.startsWith("Windows") ? "Windows" : "Linux");
      q.set("os_version", os);
    }
    q.set("laser", laser);
    const conn = CONNECTION[getState().connKind];
    if (conn) q.set("connection", conn);
  } else if (m) {
    q.set("laser", laser);
  }
  const url = `${ISSUES_REPO}/issues/new?${q}`;
  try {
    await api.openUrl(url);
  } catch (e) {
    toast(`Couldn't open your browser: ${e}`, "error");
  }
}
