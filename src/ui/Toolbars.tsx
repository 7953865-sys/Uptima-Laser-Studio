// The toolbars under the title bar: commands (file, edit, zoom, arrange,
// shape tools), Position & Size, and Text. Each has a grip on its left: drag
// it to reorder, move it to another row, or start a new row. Right-click the
// toolbar area to show or hide toolbars.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Menu } from "@tauri-apps/api/menu";
import { addPage, getState, removePage, type Page, renamePage, selectedItems, setState, switchPage, updateItems, useStore, type View } from "../lib/store";
import { ask } from "@tauri-apps/plugin-dialog";
import { scaleAbout, translate, unionBox } from "../lib/geom";
import {
  booleanSelection, breakApart, cleanUp, combineSelection, convertToPath, editText, handleMenu, maskImage, maskPair, offsetSelection, putTextOnPath, rotateSelection,
  smoothSelection, textAndGuide,
} from "../lib/actions";
import {
  TOOLBARS, TOOLBAR_IDS, getToolbars, isShown, placeToolbar, resetToolbars, setToolbars, toggleToolbar, useToolbars, type ToolbarId,
} from "../lib/toolbars";
import { Num, Toggle } from "./fields";
import { MenuIcon } from "./MenuIcon";
import { PageThumb } from "./PageThumb";
import { upY } from "../lib/coords";
import { FontPicker } from "./FontPicker";
import type { TextSpec, VectorItem } from "../lib/types";
import { fmtLen } from "../lib/units";

// ---------------------------------------------------------------- icons


const I = ({ d, fill }: { d: string; fill?: string }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
    {fill && <path d={fill} fill="currentColor" stroke="none" />}
  </svg>
);
type Cmd = { id: string; title: string; needs?: "sel" | "two" | "three" | "vec2" };
const CMDS: Partial<Record<ToolbarId, Cmd[]>> = {
  file: [
    { id: "file.new", title: "New (⌘N)" },
    { id: "file.open", title: "Open… (⌘O)" },
    { id: "file.save", title: "Save (⌘S)" },
    { id: "file.import", title: "Import artwork… (⌘I)" },
    { id: "file.export", title: "Save machine code… (⌘E)" },
  ],
  edit: [
    { id: "edit.undo", title: "Undo (⌘Z)" },
    { id: "edit.redo", title: "Redo (⇧⌘Z)" },
    { id: "edit.cut", title: "Cut (⌘X)", needs: "sel" },
    { id: "edit.copy", title: "Copy (⌘C)", needs: "sel" },
    { id: "edit.paste", title: "Paste (⌘V)" },
    { id: "edit.delete", title: "Delete (⌫)", needs: "sel" },
  ],
  settings: [
    { id: "app.prefs", title: "Preferences… (⌘,)" },
    { id: "app.settings", title: "Device Settings… (⇧⌘,): work area, origin, power and speed limits" },
  ],
  view: [
    { id: "view.zoomIn", title: "Zoom in (⌘=)" },
    { id: "view.zoomOut", title: "Zoom out (⌘-)" },
    { id: "view.zoomFit", title: "Zoom to the work area (⌘0)" },
  ],
  arrange: [
    { id: "arrange.group", title: "Group (⌘G)", needs: "two" },
    { id: "arrange.ungroup", title: "Ungroup (⇧⌘G)", needs: "sel" },
    { id: "arrange.flipH", title: "Flip horizontal", needs: "sel" },
    { id: "arrange.flipV", title: "Flip vertical", needs: "sel" },
    { id: "arrange.rotate90", title: "Rotate 90° clockwise", needs: "sel" },
    { id: "arrange.alignLeft", title: "Align left edges", needs: "two" },
    { id: "arrange.alignHCenter", title: "Align centres horizontally", needs: "two" },
    { id: "arrange.alignRight", title: "Align right edges", needs: "two" },
    { id: "arrange.alignTop", title: "Align top edges", needs: "two" },
    { id: "arrange.alignVCenter", title: "Align centres vertically", needs: "two" },
    { id: "arrange.alignBottom", title: "Align bottom edges", needs: "two" },
    { id: "arrange.distH", title: "Space evenly across", needs: "three" },
    { id: "arrange.distV", title: "Space evenly down", needs: "three" },
    { id: "arrange.centerBed", title: "Centre on the work area", needs: "sel" },
  ],
};

function enabledFor(needs: Cmd["needs"], n: number, vecs: number) {
  if (!needs) return true;
  if (needs === "sel") return n > 0;
  if (needs === "two") return n > 1;
  if (needs === "three") return n > 2;
  return vecs > 1;
}

function CommandBar({ id }: { id: ToolbarId }) {
  const sel = useStore((s) => s.selection);
  const items = useStore((s) => s.doc.items);
  const picked = items.filter((i) => sel.includes(i.id));
  const vecs = picked.filter((i) => i.kind === "vector").length;
  return (
    <>
      {CMDS[id]!.map((c) => (
        <button key={c.id} className="tb-btn" title={c.title} disabled={!enabledFor(c.needs, picked.length, vecs)} onClick={() => handleMenu(c.id)}>
          <MenuIcon id={c.id} />
        </button>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- design / preview
// (the Virtual Laser has a window of its own: ⌘2, or connecting the virtual laser)

const MODES: [View, string][] = [
  ["design", "Design: draw and arrange the job (⌘1)"],
  ["gcode", "Preview & machine code: the planned moves, times and the code sent to the laser (⌘3)"],
];
function ModesBar() {
  const view = useStore((s) => s.view);
  return (
    <>
      {MODES.map(([v, title]) => (
        <button key={v} className={`tb-btn ${view === v ? "on" : ""}`} title={title} onClick={() => setState({ view: v })}>
          <MenuIcon id={`view.${v}`} />
        </button>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- pages

/** Workspace pages: a pulldown of pages with thumbnails, then add / duplicate / remove. */
function PagesBar() {
  const pages = useStore((s) => s.pages);
  const pageId = useStore((s) => s.pageId);
  const [naming, setNaming] = useState<null | { mode: "add" | "duplicate" | "rename"; id: string; name: string }>(null);
  const current = pages.find((p) => p.id === pageId)!;
  const liveDoc = useStore((s) => s.doc);
  const machine = useStore((s) => s.machine);
  const [bedW, bedH] = [machine?.bedW ?? 400, machine?.bedH ?? 400];
  // the open page's design is the live one; the others are stored on their page
  const docOf = (p: Page) => (p.id === pageId ? liveDoc : p.doc);
  const [listOpen, setListOpen] = useState(false);
  const pickRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!listOpen) return;
    const close = (e: MouseEvent) => { if (!pickRef.current?.contains(e.target as Node)) setListOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setListOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [listOpen]);
  const unique = (base: string) => {
    if (!pages.some((p) => p.name === base)) return base;
    for (let n = 2; ; n++) if (!pages.some((p) => p.name === `${base} ${n}`)) return `${base} ${n}`;
  };
  const nextName = () => {
    for (let n = pages.length + 1; ; n++) if (!pages.some((p) => p.name === `Page ${n}`)) return `Page ${n}`;
  };
  const finish = () => {
    if (!naming) return;
    const name = naming.name.trim();
    if (!name) return;
    const doc = getState().doc;
    if (naming.mode === "add") addPage(name, { layers: structuredClone(doc.layers), items: [] }); // same layer settings, empty page
    else if (naming.mode === "duplicate") addPage(name, structuredClone(doc));
    else renamePage(naming.id, name);
    setNaming(null);
  };
  const remove = async () => {
    if (pages.length < 2) return;
    const empty = !getState().doc.items.length;
    if (!empty && !(await ask(`Remove “${current.name}” and everything on it?`, { title: "Remove page", kind: "warning" }))) return;
    removePage(pageId);
  };
  return (
    <div className="tb-pages">
      <div className="page-pick" ref={pickRef}>
        <button
          className={`page-current ${listOpen ? "on" : ""}`}
          title="Pages: click to pick a page · double-click to rename this one"
          onClick={() => setListOpen(!listOpen)}
          onDoubleClick={() => { setListOpen(false); setNaming({ mode: "rename", id: current.id, name: current.name }); }}
        >
          <PageThumb doc={docOf(current)} bedW={bedW} bedH={bedH} size={26} />
          <span className="page-name">{current.name}</span>
          <span className="page-count">{pages.indexOf(current) + 1}/{pages.length}</span>
          <span className="caret">▾</span>
        </button>
        {listOpen && (
          <div className="page-list">
            {pages.map((p, i) => (
              <div
                key={p.id}
                role="button"
                className={`page-row ${p.id === pageId ? "on" : ""}`}
                title="Click to edit this page · double-click to rename"
                onClick={() => { switchPage(p.id); setListOpen(false); }}
                onDoubleClick={() => { setListOpen(false); setNaming({ mode: "rename", id: p.id, name: p.name }); }}
              >
                <PageThumb doc={docOf(p)} bedW={bedW} bedH={bedH} size={44} />
                <span className="page-row-text">
                  <b>{p.name}</b>
                  <em>Page {i + 1} · {docOf(p).items.length} object{docOf(p).items.length === 1 ? "" : "s"}</em>
                </span>
                <button
                  className="page-rename"
                  title="Rename"
                  onClick={(e) => { e.stopPropagation(); setListOpen(false); setNaming({ mode: "rename", id: p.id, name: p.name }); }}
                >
                  ✎
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      <span className="tb-sep" />
      <button className="tb-btn" title="Rename this page" onClick={() => setNaming({ mode: "rename", id: current.id, name: current.name })}>
        <I d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" />
      </button>
      <button className="tb-btn" title="Add a page (named; it starts with this page's layer settings)" onClick={() => setNaming({ mode: "add", id: "", name: nextName() })}>
        <I d="M6 3h8l4 4v14H6zM14 3v4h4M12 10v7M8.5 13.5h7" />
      </button>
      <button className="tb-btn" title="Duplicate this page" onClick={() => setNaming({ mode: "duplicate", id: "", name: unique(`${current.name} copy`) })}>
        <I d="M9 7h7l3 3v11H9zM16 7v3h3M5 17V3h8" />
      </button>
      <button className="tb-btn" title={pages.length < 2 ? "The last page can't be removed" : "Remove this page"} disabled={pages.length < 2} onClick={remove}>
        <I d="M6 3h8l4 4v14H6zM14 3v4h4M8.5 13.5h7" />
      </button>
      {naming && (
        <div className="tb-pop tb-name" onKeyDown={(e) => { if (e.key === "Escape") setNaming(null); }}>
          <label className="field">
            <span className="field-label">{naming.mode === "rename" ? "Rename page" : naming.mode === "duplicate" ? "Name for the copy" : "Name for the new page"}</span>
            <span className="field-input">
              <input autoFocus value={naming.name} onFocus={(e) => e.target.select()} onChange={(e) => setNaming({ ...naming, name: e.target.value })} onKeyDown={(e) => e.key === "Enter" && finish()} />
            </span>
          </label>
          <div className="row">
            <span className="spacer" />
            <button className="btn small" onClick={() => setNaming(null)}>Cancel</button>
            <button className="btn small primary" disabled={!naming.name.trim()} onClick={finish}>OK</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- shape tools

/** A toolbar button that opens a small panel of options underneath it. */
function PopButton({ title, icon, disabled, children }: { title: string; icon: ReactNode; disabled?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="tb-popwrap" ref={ref}>
      <button className={`tb-btn ${open ? "on" : ""}`} title={title} disabled={disabled} onClick={() => setOpen(!open)}>
        {icon}
        <span className="tb-more">▾</span>
      </button>
      {open && <div className="tb-pop">{children(() => setOpen(false))}</div>}
    </div>
  );
}

function ShapeBar() {
  const sel = useStore((s) => s.selection);
  const items = useStore((s) => s.doc.items);
  const picked = items.filter((i) => sel.includes(i.id));
  const vecs = picked.filter((i) => i.kind === "vector").length;
  const canMask = !!maskPair(picked);
  const canOnPath = !!textAndGuide(picked);
  const [dist, setDist] = useState(1);
  const [inward, setInward] = useState(false);
  const [round, setRound] = useState(true);
  const [keep, setKeep] = useState(true);
  const [tol, setTol] = useState(0.05);
  const btn = (title: string, icon: ReactNode, onClick: () => void, enabled: boolean) => (
    <button className="tb-btn" title={title} disabled={!enabled} onClick={onClick}>{icon}</button>
  );
  return (
    <>
      {btn("Weld: merge into one outline", <MenuIcon id="tools.union" />, () => booleanSelection("union"), vecs > 1)}
      {btn("Subtract: cut later picks out of the first one you selected", <MenuIcon id="tools.subtract" />, () => booleanSelection("subtract"), vecs > 1)}
      {btn("Intersect: keep only the overlap", <MenuIcon id="tools.intersect" />, () => booleanSelection("intersect"), vecs > 1)}
      {btn("Exclude: keep everything except the overlap", <MenuIcon id="tools.exclude" />, () => booleanSelection("exclude"), vecs > 1)}
      <span className="tb-sep" />
      {btn("Break apart: one object per outline, holes stay with their shape (⌥⌘B)", <MenuIcon id="arrange.breakApart" />, breakApart, vecs > 0)}
      {btn("Combine: one object, so inner shapes act as holes (⌥⌘C)", <MenuIcon id="arrange.combine" />, combineSelection, vecs > 1)}
      {btn("Convert to path: text, barcodes and editable shapes become node-editable outlines (⇧⌘P)", <MenuIcon id="arrange.toPath" />, convertToPath, vecs > 0)}
      <span className="tb-sep" />
      {btn(`Auto-join: weld open lines whose ends touch (within ${fmtLen(0.1, getState().units)}) into continuous outlines — fixes broken DXF / SVG imports`, <MenuIcon id="tools.join" />, () => cleanUp("join"), vecs > 0)}
      {btn("Delete duplicates: remove shapes and lines lying on top of each other, so nothing is cut twice", <MenuIcon id="tools.dedupe" />, () => cleanUp("dedupe"), vecs > 0)}
      <span className="tb-sep" />
      <PopButton title="Offset: draw a copy of the outline further out or in" disabled={vecs < 1} icon={<MenuIcon id="tools.offset" />}>
        {(close) => (
          <>
            <Num label="Distance" unit="mm" value={dist} min={0.01} step={0.5} onChange={setDist} />
            <Toggle label="Inward" value={inward} onChange={setInward} />
            <Toggle label="Round corners" value={round} onChange={setRound} />
            <Toggle label="Keep original" value={keep} onChange={setKeep} />
            <button className="btn small primary" onClick={() => { offsetSelection(inward ? -dist : dist, round, keep); close(); }}>Offset</button>
          </>
        )}
      </PopButton>
      <PopButton title="Smooth to curves: turn jagged outlines (traced images, offsets, polylines) into smooth curves; sharp corners stay sharp" disabled={vecs < 1} icon={<MenuIcon id="tools.smooth" />}>
        {(close) => (
          <>
            <Num label="Tolerance" unit="mm" value={tol} min={0.005} step={0.01} onChange={setTol} hint="How far the curve may stray from the current outline. Bigger = fewer nodes, smoother." />
            <button className="btn small primary" onClick={() => { smoothSelection(tol); close(); }}>Smooth</button>
          </>
        )}
      </PopButton>
      <span className="tb-sep" />
      {btn("Mask image to shape: engrave the selected image only inside the selected shape", <MenuIcon id="tools.mask" />, maskImage, canMask)}
      {btn("Put text on path: lay the text along the other selected shape", <MenuIcon id="tools.textOnPath" />, putTextOnPath, canOnPath)}
    </>
  );
}

// ---------------------------------------------------------------- position & size

type Anchor = [number, number]; // 0 / 0.5 / 1 across, 0 / 0.5 / 1 down
const ANCHOR_KEY = "pilight.anchor";
function loadAnchor(): Anchor {
  try {
    const a = JSON.parse(localStorage.getItem(ANCHOR_KEY) ?? "null");
    if (Array.isArray(a) && a.length === 2) return [a[0], a[1]];
  } catch {
    /* default */
  }
  return [0, 0];
}

function PropsBar() {
  const sel = useStore((s) => s.selection);
  useStore((s) => s.doc);
  const [lock, setLock] = useState(true);
  const [anchor, setAnchorState] = useState<Anchor>(loadAnchor);
  const [rot, setRot] = useState("0");
  const setAnchor = (a: Anchor) => {
    setAnchorState(a);
    try { localStorage.setItem(ANCHOR_KEY, JSON.stringify(a)); } catch { /* fine */ }
  };
  const items = selectedItems();
  const b = unionBox(items);
  const none = !b;
  const w = b ? b.maxX - b.minX : 0, h = b ? b.maxY - b.minY : 0;
  // the anchor is what X / Y report, and what stays put when resizing
  const ax = b ? b.minX + w * anchor[0] : 0, ay = b ? b.minY + h * anchor[1] : 0;
  const ids = sel;
  const scale = (sx: number, sy: number) => updateItems(ids, (it) => scaleAbout(it, ax, ay, sx, sy));
  const setW = (nw: number) => { const s = nw / (w || 1); scale(s, lock ? s : 1); };
  const setH = (nh: number) => { const s = nh / (h || 1); scale(lock ? s : 1, s); };
  const setPctW = (p: number) => { const s = p / 100; scale(s, lock ? s : 1); };
  const setPctH = (p: number) => { const s = p / 100; scale(lock ? s : 1, s); };
  return (
    <div className={`tb-fields ${none ? "off" : ""}`}>
      <div className="tb-col">
        <Num label="X" unit="mm" value={ax} step={1} onChange={(x) => updateItems(ids, (it) => translate(it, x - ax, 0))} hint="Distance of the anchor point from the left edge (see the 3 × 3 grid)" />
        <Num label="Y" unit="mm" value={upY(ay)} step={1} onChange={(y) => updateItems(ids, (it) => translate(it, 0, upY(y) - ay))} hint="Height of the anchor point above the lower-left corner (see the 3 × 3 grid)" />
      </div>
      <button className={`tb-lock ${lock ? "on" : ""}`} title={lock ? "Proportions locked — width and height change together" : "Proportions unlocked"} onClick={() => setLock(!lock)}>
        <I d={lock ? "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" : "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2"} />
      </button>
      <div className="tb-col">
        <Num label="Width" unit="mm" value={w} min={0.01} step={1} onChange={setW} />
        <Num label="Height" unit="mm" value={h} min={0.01} step={1} onChange={setH} />
      </div>
      <div className="tb-col tb-pct">
        <Num key={`pw${w}`} label="" unit="%" value={100} min={0.1} step={10} onChange={setPctW} hint="Scale the width by a percentage" />
        <Num key={`ph${h}`} label="" unit="%" value={100} min={0.1} step={10} onChange={setPctH} hint="Scale the height by a percentage" />
      </div>
      <div className="tb-anchor" title="Anchor: the point X / Y refer to, and that stays put when you resize">
        {[0, 0.5, 1].map((yy) =>
          [0, 0.5, 1].map((xx) => (
            <button key={`${xx}-${yy}`} className={anchor[0] === xx && anchor[1] === yy ? "on" : ""} onClick={() => setAnchor([xx, yy])} />
          )),
        )}
      </div>
      <label className="field tb-rotate" title="Rotate the selection about its centre — positive turns anticlockwise. Press Enter">
        <span className="field-label">Rotate</span>
        <span className="field-input">
          <input
            type="text"
            inputMode="decimal"
            value={rot}
            onChange={(e) => setRot(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const v = parseFloat(rot);
              if (v) rotateSelection(-v); // stored y runs down, so negate for anticlockwise
              setRot("0");
            }}
          />
          <em>°</em>
        </span>
      </label>
    </div>
  );
}

// ---------------------------------------------------------------- text

function TextBar() {
  const sel = useStore((s) => s.selection);
  const items = useStore((s) => s.doc.items);
  const it = sel.length === 1 ? (items.find((i) => i.id === sel[0]) as VectorItem | undefined) : undefined;
  const spec = it?.kind === "vector" ? it.text : undefined;
  const apply = (p: Partial<TextSpec>) => spec && it && editText(it.id, { ...spec, ...p });
  const s: TextSpec = spec ?? { content: "", font: "", size: 10, bold: false, italic: false };
  const al = s.align ?? "left";
  return (
    <div className={`tb-fields ${spec ? "" : "off"}`} title={spec ? undefined : "Select one piece of text to change it here"}>
      <div className="tb-font"><FontPicker value={spec ? s.font : "Font"} disabled={!spec} onChange={(font) => apply({ font })} /></div>
      <div className="tb-col">
        <Num label="Size" unit="mm" value={s.size} min={1} step={1} spin onChange={(size) => apply({ size })} hint="Height of the text" />
        <div className="row tb-toggles">
          <button className={`tb-btn tb-txt ${s.bold ? "on" : ""}`} title="Bold" onClick={() => apply({ bold: !s.bold })}><b>B</b></button>
          <button className={`tb-btn tb-txt ${s.italic ? "on" : ""}`} title="Italic" onClick={() => apply({ italic: !s.italic })}><i>I</i></button>
          {(["left", "center", "right"] as const).map((a) => (
            <button key={a} className={`tb-btn ${al === a ? "on" : ""}`} title={`Align lines ${a === "center" ? "centred" : a}`} onClick={() => apply({ align: a })}>
              <I d={a === "left" ? "M4 6h16M4 10h10M4 14h16M4 18h10" : a === "center" ? "M4 6h16M7 10h10M4 14h16M7 18h10" : "M4 6h16M10 10h10M4 14h16M10 18h10"} />
            </button>
          ))}
        </div>
      </div>
      <div className="tb-col">
        <Num label="Letters" unit="mm" value={s.letterSpacing ?? 0} step={0.1} onChange={(letterSpacing) => apply({ letterSpacing })} hint="Extra space between letters (negative tightens)" />
        <Num label="Lines" value={s.lineSpacing ?? 1.2} min={0.5} max={5} step={0.1} onChange={(lineSpacing) => apply({ lineSpacing })} hint="Distance between lines, as a multiple of the text size" />
      </div>
    </div>
  );
}

const BODY: Record<ToolbarId, () => ReactNode> = {
  file: () => <CommandBar id="file" />,
  edit: () => <CommandBar id="edit" />,
  view: () => <CommandBar id="view" />,
  arrange: () => <CommandBar id="arrange" />,
  shape: () => <ShapeBar />,
  modes: () => <ModesBar />,
  pages: () => <PagesBar />,
  settings: () => <CommandBar id="settings" />,
  props: () => <PropsBar />,
  text: () => <TextBar />,
};

// ---------------------------------------------------------------- layout & dragging

type Target = { row: number; index: number };

/** Row and slot under the pointer; below the last row means a new row. */
function targetAt(area: HTMLElement, x: number, y: number): Target | null {
  const a = area.getBoundingClientRect();
  if (x < a.left || x > a.right || y < a.top - 20 || y > a.bottom + 24) return null;
  const rows = [...area.querySelectorAll<HTMLElement>(".tb-row")];
  for (let r = 0; r < rows.length; r++) {
    const rr = rows[r].getBoundingClientRect();
    if (y > rr.bottom) continue;
    const bars = [...rows[r].querySelectorAll<HTMLElement>(":scope > .tb")];
    let index = bars.findIndex((b) => { const br = b.getBoundingClientRect(); return x < br.left + br.width / 2; });
    if (index < 0) index = bars.length;
    return { row: r, index };
  }
  return { row: rows.length, index: 0 };
}

async function areaMenu() {
  const t = getToolbars();
  const menu = await Menu.new({
    items: [
      ...TOOLBAR_IDS.map((id) => ({ text: `${isShown(t, id) ? "✓ " : "    "}${TOOLBARS[id]}`, action: () => toggleToolbar(id) })),
      { item: "Separator" as const },
      { text: "Reset Toolbars", action: resetToolbars },
    ],
  });
  await menu.popup();
}

// ---------------------------------------------------------------- overflow (» like LightBurn)

/** width of a toolbar's » button, px */
const MORE_W = 18;

/** The buttons / fields of a toolbar body (looking inside a single wrapping flex box). */
function itemsOf(body: HTMLElement): HTMLElement[] {
  let c = body;
  while (c.children.length === 1 && getComputedStyle(c.children[0]).display.includes("flex")) c = c.children[0] as HTMLElement;
  return ([...c.children] as HTMLElement[]).filter((el) => getComputedStyle(el).position !== "absolute");
}
const isSep = (el: HTMLElement | undefined) => !!el?.classList.contains("tb-sep");

/** How many items of each toolbar fit; toolbars at the end of a row give way first. */
function fitRows(area: HTMLElement): Record<string, number> {
  const fit: Record<string, number> = {};
  for (const row of area.querySelectorAll<HTMLElement>(":scope > .tb-row")) {
    const bars = [...row.querySelectorAll<HTMLElement>(":scope > .tb")];
    if (!bars.length) continue;
    // everything showing, to measure natural sizes
    const info = bars.map((tb) => {
      const body = tb.querySelector<HTMLElement>(":scope > .tb-body")!;
      const items = itemsOf(body);
      items.forEach((el) => (el.style.display = ""));
      return { tb, items };
    });
    const cs = getComputedStyle(row);
    const gap = parseFloat(cs.columnGap) || 0;
    let avail = row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    for (const el of row.querySelectorAll<HTMLElement>(":scope > .tb-lead, :scope > .tb-trail")) avail -= el.getBoundingClientRect().width + gap;
    const sizes = info.map(({ tb, items }) => {
      const r = tb.getBoundingClientRect();
      const padR = parseFloat(getComputedStyle(tb).paddingRight) || 0;
      // width with the first k items showing, plus a »
      const upTo = (k: number) => {
        const lastShown = items[k - 1];
        const right = lastShown ? lastShown.getBoundingClientRect().right : tb.querySelector(".tb-grip")!.getBoundingClientRect().right;
        return right - r.left + padR + MORE_W;
      };
      const n = info.find((x) => x.tb === tb)!.items.length;
      // smallest it gets: its first control and a » (LightBurn keeps the first one showing)
      const min = n > 1 ? Math.min(r.width, upTo(1)) : r.width;
      return { id: tb.dataset.id!, full: r.width, upTo, n, min };
    });
    let used = 0;
    sizes.forEach((sz, i) => {
      // leave room for the later toolbars at their smallest, so earlier ones give way for them
      const later = sizes.slice(i + 1).reduce((a, b) => a + b.min + gap, 0);
      const budget = avail - used - later;
      if (sz.full <= budget) {
        used += sz.full + gap;
        return;
      }
      let k = sz.n;
      while (k > 1 && sz.upTo(k) > budget) k--;
      const items = info[i].items;
      while (k > 1 && isSep(items[k - 1])) k--; // no separator just before the »
      if (k >= sz.n) {
        used += sz.full + gap;
        return;
      }
      fit[sz.id] = k;
      used += sz.upTo(k) + gap;
    });
    // hide what didn't fit
    info.forEach(({ tb, items }) => {
      const k = fit[tb.dataset.id!];
      if (k != null) items.forEach((el, j) => { if (j >= k) el.style.display = "none"; });
    });
  }
  return fit;
}

/** The hidden end of a toolbar, dropped down under its ». */
function Overflow({ id, from, onClose }: { id: ToolbarId; from: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!body.current) return;
    const items = itemsOf(body.current);
    let skipSeps = true;
    items.forEach((el, j) => {
      const hide = j < from || (skipSeps && isSep(el));
      if (j >= from && !isSep(el)) skipSeps = false;
      el.style.display = hide ? "none" : "";
    });
  });
  useEffect(() => {
    const close = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!ref.current?.contains(t) && !t.closest?.(".tb-overbtn")) onClose();
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [onClose]);
  return (
    <div className="tb-overflow" ref={ref}>
      <div className="tb-body" ref={body}>{BODY[id]()}</div>
    </div>
  );
}

export function Toolbars({ lead, trail }: { lead?: ReactNode; trail?: ReactNode }) {
  const t = useToolbars();
  const area = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: ToolbarId; x: number; y: number; target: Target | null } | null>(null);
  useEffect(() => () => document.body.classList.remove("dock-dragging"), []);
  const gripDown = (e: React.MouseEvent, id: ToolbarId) => {
    if (e.button !== 0) return;
    e.preventDefault();
    document.body.classList.add("dock-dragging");
    const move = (ev: MouseEvent) => setDrag({ id, x: ev.clientX, y: ev.clientY, target: targetAt(area.current!, ev.clientX, ev.clientY) });
    const up = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("dock-dragging");
      setDrag(null);
      const tg = targetAt(area.current!, ev.clientX, ev.clientY);
      if (tg) setToolbars(placeToolbar(getToolbars(), id, tg.row, tg.index));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const tg = drag?.target;

  // toolbars that don't fit their row shrink from the end and show a »
  const [fit, setFit] = useState<Record<string, number>>({});
  const [over, setOver] = useState<ToolbarId | null>(null);
  const relayout = useRef<() => void>(() => {});
  relayout.current = () => {
    if (!area.current) return;
    const f = fitRows(area.current);
    setFit((old) => (JSON.stringify(old) === JSON.stringify(f) ? old : f));
  };
  useLayoutEffect(() => relayout.current());
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    let raf = 0;
    const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => relayout.current()); };
    const ro = new ResizeObserver(later);
    ro.observe(el);
    // buttons and fields that come and go (selection, pages, fonts)
    const mo = new MutationObserver((list) => { if (list.some((m) => !(m.target as HTMLElement).closest?.(".tb-overflow"))) later(); });
    mo.observe(el, { childList: true, subtree: true });
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); };
  }, []);
  useEffect(() => { if (over && fit[over] == null) setOver(null); }, [fit, over]);

  return (
    <div className="toolbars" ref={area} onContextMenu={(e) => { e.preventDefault(); areaMenu(); }}>
      {t.rows.map((row, r) => (
        <div key={r} className="tb-row">
          {r === 0 && lead && <div className="tb-lead">{lead}</div>}
          {row.map((id, i) => (
            <Fragment key={id}>
              {tg && tg.row === r && tg.index === i && <span className="tb-caret" />}
              <div className={`tb ${drag?.id === id ? "dragging" : ""}`} data-id={id}>
                <span className="tb-grip" title={`${TOOLBARS[id]} — drag to move · right-click to show or hide toolbars`} onMouseDown={(e) => gripDown(e, id)} />
                <div className="tb-body">{BODY[id]()}</div>
                {fit[id] != null && (
                  <button
                    className={`tb-overbtn ${over === id ? "on" : ""}`}
                    title={`More ${TOOLBARS[id]} tools`}
                    onClick={() => setOver(over === id ? null : id)}
                  >
                    »
                  </button>
                )}
                {over === id && fit[id] != null && <Overflow id={id} from={fit[id]} onClose={() => setOver(null)} />}
              </div>
            </Fragment>
          ))}
          {tg && tg.row === r && tg.index === row.length && <span className="tb-caret" />}
          {r === 0 && trail && <div className="tb-trail">{trail}</div>}
        </div>
      ))}
      {tg && tg.row === t.rows.length && <div className="tb-newrow">New row</div>}
      {!t.rows.length && (
        <div className="tb-row tb-empty">
          {lead && <div className="tb-lead">{lead}</div>}
          Right-click to show toolbars
          {trail && <div className="tb-trail">{trail}</div>}
        </div>
      )}
      {drag && <div className="dock-ghost" style={{ left: drag.x + 12, top: drag.y + 8 }}>{TOOLBARS[drag.id]}</div>}
    </div>
  );
}
