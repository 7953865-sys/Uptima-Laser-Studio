import { useSyncExternalStore } from "react";
import type { ConsoleMsg, Doc, DriverInfo, Item, Layer, LaserStatus, Machine, Output, Progress } from "./types";
import { freeLayerColor, NEW_LAYER_ORDER, withUniqueColors } from "./layerColors";
import { getPrefs } from "./prefs";
import { loadAnchor } from "./anchor";

// The app was called SME-Burn: carry its saved preferences over to the new names, once.
try {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith("smeburn.")) {
      const nk = "pilight." + k.slice("smeburn.".length);
      if (localStorage.getItem(nk) == null) localStorage.setItem(nk, localStorage.getItem(k)!);
    }
  }
} catch {
  /* no storage: nothing to carry over */
}

export type Tool = "select" | "node" | "pen" | "shape" | "rect" | "ellipse" | "polygon" | "star" | "line" | "text" | "pan" | "measure";
export type View = "design" | "sim" | "gcode";
/** usb-galvo: a galvo card on raw USB (BSL, EZCAD), found by PiLight — no port to pick */
export type ConnKind = "virtual" | "serial" | "tcp" | "xtool-wifi" | "xtool-v2" | "usb-galvo" | "file";

/** A workspace page. The active page's design is `AppState.doc`; its `doc` here is only up to date for the other pages. */
export interface Page {
  id: string;
  name: string;
  doc: Doc;
}

export interface AppState {
  doc: Doc;
  /** every page in the project, in tab order */
  pages: Page[];
  /** the page being edited */
  pageId: string;
  selection: string[];
  activeLayerId: string;
  tool: Tool;
  view: View;
  machine: Machine | null;
  machines: Machine[];
  drivers: DriverInfo[];
  output: Output | null;
  outputFor: Doc | null;
  generating: boolean;
  genError: string | null;
  projectPath: string | null;
  dirty: boolean;
  connected: boolean;
  connKind: ConnKind;
  address: string;
  status: LaserStatus | null;
  progress: Progress | null;
  console: ConsoleMsg[];
  simSpeed: number;
  /** run / frame / preview only the selected graphics */
  cutSelected: boolean;
  /** Frame traces the bounding box, or the outline round what burns */
  frameMode: "box" | "outline";
  /** a frame that loops until stopped is running (galvo lasers): the Frame button reads "Framing…" and stops it */
  framing: boolean;
  /** this laser's connection number (`newSessionId`): laser commands go to it, and only its events count here
   *  (an older connection closing doesn't disconnect the UI); 0 = never connected */
  session: number;
  /** material height (mm) for lasers that set their own focus (xTool X1 …) */
  materialHeight: number;
  /** where the material height came from: the laser it's for, measured or typed, when (saved with it) */
  heightSet: { machineId: string; how: "measured" | "typed"; at: number } | null;
  /** the height was measured or typed since the last Start: Start doesn't ask about it */
  heightOk: boolean;
  /** a red-dot height measurement is running */
  measuring: boolean;
  /** the material-height target is shown on the canvas to be placed (Measure pressed) */
  heightPicking: boolean;
  /** the head (close-up) camera window: open, its latest photo (data URL), busy taking one, picking a spot */
  headCam: { open: boolean; src: string | null; busy: boolean; picking: boolean; at: string };
  /** where on the bed to measure the material height (design mm); null = middle of the bed */
  heightTarget: { x: number; y: number } | null;
  /** the model the connected laser reports about itself ("P3"…), when it says; "" otherwise */
  laserModel: string;
  /** a job file on its way to the laser (lasers that take a whole file): preparing it, then sending
   * (size in KB); null when there's none. Shows "Sending the job…" and holds Start. */
  upload: { state: "preparing" | "sending"; kb?: number; since: number } | null;
  toast: { text: string; kind: "info" | "error" } | null;
  polygonSides: number;
  /** corner radius for new shapes, mm */
  cornerRadius: number;
  boxMakerOpen: boolean;
  barcodeOpen: boolean;
  /** the main menu's keys by command id, for the current shortcut style (App sets it after set_shortcut_style) */
  menuKeys: Record<string, string>;
  /** which help window is open */
  helpOpen: "shortcuts" | "start" | "assistant" | "feedback" | null;
  /** Preferences dialog */
  prefsOpen: boolean;
  /** About box */
  aboutOpen: boolean;
  /** Help ▸ Check for Updates (or a new version found at start-up) */
  updateOpen: boolean;
  /** Add Laser wizard */
  addLaserOpen: boolean;
  /** theme id open in the theme editor (null = closed) */
  themeEditor: string | null;
  /** production runs: repeat settings and where the series is */
  seriesCfg: import("./series").SeriesSettings;
  series: import("./series").SeriesState;
  artLibraryOpen: boolean;
  /** image open in the Adjust Image dialog (null = closed) */
  imageAdjustId: string | null;
  /** text, shape or barcode open in the Edit… dialog (null = closed) */
  editItemId: string | null;
  /** text being typed into on the design (null = none) */
  textEditId: string | null;
  /** the laser being tested in the Laser test wizard (null = closed) */
  laserTest: Machine | null;
  materialTestOpen: boolean;
  /** Help ▸ Set Up My Laser… (galvo-card lasers: in Laser Settings ▸ Advanced) */
  setupOpen: boolean;
  /** Tools ▸ Offset Shapes… dialog */
  offsetOpen: boolean;
  /** bumped by Tools ▸ Grid / Circular Array… to open the Array pop-up */
  arrayAsk: number;
  /** the machine being edited in Machine Settings (null = closed) */
  machineDraft: Machine | null;
  /** the Laser Device Editor on its own (Laser Settings ▸ Edit Device…): what it starts from */
  deviceEditor: { start: { json: any; files: Record<string, unknown> } | null } | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** the Laser Devices window is open (nothing opens it since File ▸ Laser Devices… was removed, 2026-12-07) */
  deviceList: boolean;
  /** Look Online… (PiLight's online list of laser devices) is open */
  deviceOnline: boolean;
  library: import("./library").Library;
  libraryOpen: boolean;
  /** camera calibrations, keyed by machine id */
  cameraCalibs: Record<string, import("./camera").CameraCalib>;
  cameraDevice: string;
  cameraOverlay: boolean;
  cameraOpacity: number;
  cameraLive: boolean;
  cameraAlignOpen: boolean;
  /** bumps whenever a new overlay image is ready */
  cameraFrameSeq: number;
  /** preview outlines (e.g. array copies) drawn dashed on the canvas */
  ghosts: import("./types").Item[];
  /** open the page picker for a multi-page PDF / AI file */
  pdfPicker: { path: string; name: string; count: number } | null;
  /** shape drawn by the Shapes tool */
  libShape: import("./shapeLibrary").LibType;
  /** selected nodes while editing nodes: "pathIndex:pointIndex" */
  nodeSel: string[];
  snapGrid: boolean;
  /** display units (documents are always mm) */
  units: import("./units").Units;
  snapObjects: boolean;
}

/** A new laser connection's number: never reused while the app runs (nor after the window reloads), so every laser
 *  event can be told apart by the connection it's from (several lasers can be connected at once). */
let sessionSeq = Date.now();
export const newSessionId = () => ++sessionSeq;

let uid = Date.now() % 100000;
export const newId = (p = "i") => `${p}${(uid++).toString(36)}`;

/** "Layer 01", "Layer 02"… for the `i`th layer (counting from 0). */
export const layerName = (i: number) => `Layer ${String(i + 1).padStart(2, "0")}`;

export function makeLayer(i: number, over: Partial<Layer> = {}): Layer {
  return {
    id: newId("L"),
    name: layerName(i),
    color: NEW_LAYER_ORDER[i % NEW_LAYER_ORDER.length],
    mode: "line",
    speed: 10,
    powerMax: 80,
    powerMin: 0,
    passes: 1,
    interval: 0.1,
    scanAngle: 0,
    dither: "jarvis",
    bidir: true,
    overscan: 2.5,
    overscanPct: 2.5,
    overscanAuto: false,
    airAssist: true,
    airLevel: 100,
    enabled: true,
    frequencyKhz: 30,
    pulseNs: 200,
    wobble: false,
    wobbleSize: 0.3,
    wobbleStep: 0.1,
    tabs: false,
    tabCount: 4,
    tabSize: 0.5,
    tabsSkipInner: true,
    crosshatch: false,
    offsetFill: false,
    score: false,
    angleStep: 0,
    fillIndividually: false,
    zOffset: 0,
    zStep: 0,
    outline: false,
    outlineSpeed: 20,
    outlinePower: 40,
    ramp: false,
    rampLength: 1,
    rampMin: 0,
    dotWidth: 0,
    halftoneCell: 0.8,
    halftoneAngle: 45,
    overcut: 0,
    startAtCorners: false,
    cutDirection: "any",
    leadIn: 0,
    leadOut: true,
    perforate: false,
    perfCut: 2,
    perfSkip: 1,
    ...over,
  };
}

export function defaultDoc(): Doc {
  return {
    layers: [
      // one layer to start; the user renames it or adds more
      makeLayer(0),
    ],
    items: [],
  };
}

const initialDoc = defaultDoc();

let state: AppState = {
  doc: initialDoc,
  pages: [{ id: "page1", name: "Page 1", doc: initialDoc }],
  pageId: "page1",
  selection: [],
  activeLayerId: initialDoc.layers[0].id,
  tool: "select",
  view: "design",
  machine: null,
  machines: [],
  drivers: [],
  output: null,
  outputFor: null,
  generating: false,
  genError: null,
  projectPath: null,
  dirty: false,
  connected: false,
  connKind: "virtual",
  address: "",
  status: null,
  progress: null,
  console: [],
  simSpeed: 10,
  cutSelected: getPrefs().cutSelectedDefault,
  frameMode: "box",
  framing: false,
  session: 0,
  materialHeight: (() => {
    try {
      const v = Number(localStorage.getItem("pilight.materialHeight"));
      return Number.isFinite(v) && v >= 0 ? v : 0;
    } catch {
      return 0;
    }
  })(),
  heightSet: (() => {
    try {
      const v = JSON.parse(localStorage.getItem("pilight.materialHeightSet") ?? "null");
      return v && typeof v.machineId === "string" && typeof v.at === "number" ? v : null;
    } catch {
      return null;
    }
  })(),
  heightOk: false,
  measuring: false,
  heightPicking: false,
  headCam: { open: false, src: null, busy: false, picking: false, at: "" },
  heightTarget: null,
  laserModel: "",
  upload: null,
  toast: null,
  polygonSides: 6,
  cornerRadius: 0,
  boxMakerOpen: false,
  barcodeOpen: false,
  menuKeys: {},
  helpOpen: null,
  seriesCfg: { count: 1, waitForUser: true, delayS: 5 },
  series: { kind: "idle" },
  artLibraryOpen: false,
  imageAdjustId: null,
  editItemId: null,
  textEditId: null,
  laserTest: null,
  materialTestOpen: false,
  setupOpen: false,
  offsetOpen: false,
  arrayAsk: 0,
  machineDraft: null,
  deviceEditor: null,
  deviceList: false,
  deviceOnline: false,
  library: { version: 1, entries: [] },
  libraryOpen: false,
  cameraCalibs: {},
  cameraDevice: "",
  cameraOverlay: true,
  cameraOpacity: 0.85,
  cameraLive: false,
  cameraAlignOpen: false,
  cameraFrameSeq: 0,
  ghosts: [],
  pdfPicker: null,
  libShape: "heart",
  nodeSel: [],
  snapGrid: getPrefs().snapGridDefault,
  units: (() => {
    try {
      return localStorage.getItem("pilight.units") === "in" ? "in" : "mm";
    } catch {
      return "mm";
    }
  })(),
  snapObjects: getPrefs().snapObjectsDefault,
  prefsOpen: false,
  aboutOpen: false,
  updateOpen: false,
  addLaserOpen: false,
  themeEditor: null,
};

const subs = new Set<() => void>();
export const getState = () => state;
export function setState(p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const patch = typeof p === "function" ? p(state) : p;
  state = { ...state, ...patch };
  subs.forEach((f) => f());
}
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};
/** Run `f` after every state change (outside React); returns the unsubscribe. */
export const subscribeStore = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export function useStore<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state));
}

// ---------------------------------------------------------------- history

const undoStack: Doc[] = [];
const redoStack: Doc[] = [];

/** Replace the document, recording undo history. */
export function commit(doc: Doc, extra: Partial<AppState> = {}) {
  doc = withUniqueColors(doc); // no two layers on a page share a color
  undoStack.push(state.doc);
  if (undoStack.length > 200) undoStack.shift();
  redoStack.length = 0;
  setState({ doc, dirty: true, ...extra });
}

/** Live update without a history entry (used while dragging). */
export function preview(doc: Doc) {
  setState({ doc });
}

/** Push the doc as it was before a live drag began. */
export function pushHistory(before: Doc) {
  undoStack.push(before);
  redoStack.length = 0;
  setState({ dirty: true });
}

export function undo() {
  const d = undoStack.pop();
  if (!d) return;
  redoStack.push(state.doc);
  setState({ doc: d, selection: state.selection.filter((id) => d.items.some((i) => i.id === id)) });
}

export function redo() {
  const d = redoStack.pop();
  if (!d) return;
  undoStack.push(state.doc);
  setState({ doc: d });
}

export function resetHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
  histories.clear();
}

// ---------------------------------------------------------------- pages
// Each page is a design of its own (shapes, layers and their settings, undo
// history). Only the page being edited is in `doc`; switching stores it back.

const histories = new Map<string, { u: Doc[]; r: Doc[] }>();
let pageSeq = 1;
export const newPageId = () => `page${Date.now().toString(36)}${(pageSeq++).toString(36)}`;

/** Every page with its current design (the active one taken from `doc`). */
export const allPages = (): Page[] => state.pages.map((p) => (p.id === state.pageId ? { ...p, doc: state.doc } : p));

export function switchPage(id: string) {
  const target = state.pages.find((p) => p.id === id);
  if (!target || id === state.pageId) return;
  histories.set(state.pageId, { u: [...undoStack], r: [...redoStack] });
  const h = histories.get(id) ?? { u: [], r: [] };
  undoStack.splice(0, undoStack.length, ...h.u);
  redoStack.splice(0, redoStack.length, ...h.r);
  setState({
    pages: allPages(), pageId: id, doc: target.doc,
    selection: [], nodeSel: [], ghosts: [], activeLayerId: target.doc.layers[0]?.id ?? "", output: null,
  });
}

/** Add a page after the current one and go to it. */
export function addPage(name: string, doc: Doc) {
  const id = newPageId();
  const pages = allPages();
  const at = pages.findIndex((p) => p.id === state.pageId) + 1;
  pages.splice(at, 0, { id, name, doc: withUniqueColors(doc) });
  setState({ pages, dirty: true });
  switchPage(id);
}

export function renamePage(id: string, name: string) {
  setState({ pages: state.pages.map((p) => (p.id === id ? { ...p, name } : p)), dirty: true });
}

/** Remove a page (never the last one); a neighbor becomes current if it was. */
export function removePage(id: string) {
  if (state.pages.length < 2) return;
  const i = state.pages.findIndex((p) => p.id === id);
  if (i < 0) return;
  if (id === state.pageId) switchPage(state.pages[i + 1]?.id ?? state.pages[i - 1].id);
  histories.delete(id);
  setState({ pages: state.pages.filter((p) => p.id !== id), dirty: true });
}

/** Replace all pages (a new or opened project). History is reset by the caller. */
export function setPages(pages: Page[], activeId: string) {
  pages = pages.map((p) => ({ ...p, doc: withUniqueColors(p.doc) }));
  const active = pages.find((p) => p.id === activeId) ?? pages[0];
  histories.clear();
  setState({ pages, pageId: active.id, doc: active.doc, selection: [], nodeSel: [], activeLayerId: active.doc.layers[0]?.id ?? "", output: null });
}

// ---------------------------------------------------------------- helpers

export function updateItems(ids: string[], f: (it: Item) => Item) {
  const set = new Set(ids);
  commit({ ...state.doc, items: state.doc.items.map((it) => (set.has(it.id) ? f(it) : it)) });
}

export function updateLayer(id: string, patch: Partial<Layer>) {
  commit({ ...state.doc, layers: state.doc.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) });
}

export function addItems(items: Item[]) {
  // new items take the current default anchor unless they bring their own (pasted copies, imported images)
  const a = loadAnchor();
  items = items.map((it) => (it.anchor ? it : { ...it, anchor: a }));
  commit({ ...state.doc, items: [...state.doc.items, ...items] }, { selection: items.map((i) => i.id) });
}

/** Can this item be clicked, selected or moved? (not on a hidden or locked layer) */
export function pickable(it: Item, doc: Doc = state.doc): boolean {
  const l = doc.layers.find((x) => x.id === it.layerId);
  return !l?.hidden && !l?.locked;
}
/** Is this item drawn on the canvas? */
export function shown(it: Item, doc: Doc = state.doc): boolean {
  return !doc.layers.find((x) => x.id === it.layerId)?.hidden;
}

export function selectedItems(s = state): Item[] {
  const set = new Set(s.selection);
  return s.doc.items.filter((i) => set.has(i.id));
}

export function layerFor(mode: "line" | "fill" | "image"): string {
  const active = state.doc.layers.find((l) => l.id === state.activeLayerId);
  if (mode === "image") {
    if (active?.mode === "image") return active.id;
    const l = state.doc.layers.find((x) => x.mode === "image");
    if (l) return l.id;
    const nl = makeLayer(state.doc.layers.length, { name: "Image", mode: "image", speed: 150, powerMax: 50, color: freeLayerColor(state.doc.layers) });
    setState({ doc: { ...state.doc, layers: [...state.doc.layers, nl] } });
    return nl.id;
  }
  if (active && active.mode !== "image") return active.id;
  const l = state.doc.layers.find((x) => x.mode !== "image");
  if (l) return l.id;
  const nl = makeLayer(state.doc.layers.length, { color: freeLayerColor(state.doc.layers) });
  setState({ doc: { ...state.doc, layers: [...state.doc.layers, nl] } });
  return nl.id;
}

export function toast(text: string, kind: "info" | "error" = "info") {
  setState({ toast: { text, kind } });
  const t = state.toast;
  setTimeout(() => {
    if (state.toast === t) setState({ toast: null });
  }, kind === "error" ? 6000 : 3000);
}

export function log(m: ConsoleMsg) {
  setState((s) => ({ console: [...s.console.slice(-499), m] }));
}

export function clearConsole() {
  setState({ console: [] });
}

// Burn listeners (virtual laser) — kept out of React state for speed.
export const burnBus = new Set<(segs: number[][]) => void>();
export const clearBus = new Set<() => void>();
