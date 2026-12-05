// Arrays: a left-toolbar button whose flyout makes copies of the selection
// in a grid, round a circle, or along a path, with a live preview.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getState, setState, useStore } from "../lib/store";
import { unionBox } from "../lib/geom";
import { alongPathCopies, circularCopies, commitCopies, defaultRingCentre, gridCopies, nestSelection, nestSettings, pathGuide, saveNestSettings, type NestSettings } from "../lib/actions";
import { fmtLenU } from "../lib/units";
import { upY } from "../lib/coords";
import { Num, Segmented, Toggle } from "./fields";
import { MenuIcon } from "./MenuIcon";

type Kind = "grid" | "circular" | "path" | "nest";
const ARRAY_NAMES: Record<Kind, string> = { grid: "Grid array", circular: "Circular array", path: "Copies along a path", nest: "Nest parts: pack them tightly onto the bed or a sheet" };
const ARRAY_ICONS: Record<Kind, ReactNode> = {
  grid: <MenuIcon id="tools.array" size={20} />,
  circular: <MenuIcon id="array.circular" size={20} />,
  path: <MenuIcon id="array.path" size={20} />,
  nest: <MenuIcon id="arrange.nest" size={20} />,
};

export function ArrayButton() {
  const sel = useStore((s) => s.selection);
  const doc = useStore((s) => s.doc);
  const [open, setOpen] = useState(false);
  // Tools ▸ Grid / Circular Array… opens it too
  const ask = useStore((s) => s.arrayAsk);
  useEffect(() => {
    if (ask) setOpen(true);
  }, [ask]);
  const [kind, setKind] = useState<Kind>("grid");
  const [pathCount, setPathCount] = useState(8);
  const [follow, setFollow] = useState(true);
  const [slide, setSlide] = useState(0);
  const [cols, setCols] = useState(3);
  const [rows, setRows] = useState(2);
  const [gx, setGx] = useState(5);
  const [gy, setGy] = useState(5);
  const [count, setCount] = useState(6);
  const [radius, setRadius] = useState(40);
  const [span, setSpan] = useState(360);
  const [clockwise, setClockwise] = useState(true);
  const [spin, setSpin] = useState(true);
  const [custom, setCustom] = useState(false);
  const [center, setCentre] = useState({ cx: 0, cy: 0 });

  const items = doc.items.filter((i) => sel.includes(i.id));
  const auto = items.length ? defaultRingCentre(items, radius) : { cx: 0, cy: 0 };
  const c = custom ? center : auto;
  const b = unionBox(items);
  const effRadius = b ? Math.hypot((b.minX + b.maxX) / 2 - c.cx, (b.minY + b.maxY) / 2 - c.cy) : radius;
  const guided = kind === "path" ? pathGuide(items, sel) : null;
  const copies = !open || !items.length
    ? []
    : kind === "grid"
      ? gridCopies(items, cols, rows, gx, gy)
      : kind === "circular"
        ? circularCopies(items, { count, cx: c.cx, cy: c.cy, span, clockwise, rotateCopies: spin })
        : guided
          ? alongPathCopies(guided.objects, guided.guide, { count: pathCount, rotate: follow, offset: slide })
          : [];

  // live preview: ghost outlines on the canvas
  const sig = JSON.stringify([open, kind, cols, rows, gx, gy, count, radius, span, clockwise, spin, custom, center, sel, doc.items.length, pathCount, follow, slide]);
  useEffect(() => {
    setState({ ghosts: copies });
  }, [sig]);

  // OK adds the previewed copies and closes. Closing any other way (the
  // Arrays button again, Esc, another tool, leaving the design view) throws the
  // preview away. Clicks on the design leave it open, so you can pick objects
  // and a path while you watch.
  const live = useRef({ open, kind, copies });
  live.current = { open, kind, copies };
  const finish = (keep: boolean) => {
    const l = live.current;
    setOpen(false);
    setState({ ghosts: [] });
    if (keep && l.open && l.kind !== "nest" && l.copies.length) commitCopies(l.copies);
  };
  useEffect(() => () => finish(false), []);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") finish(false); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  const tool = useStore((s) => s.tool);
  const lastTool = useRef(tool);
  useEffect(() => {
    if (tool !== lastTool.current && live.current.open) finish(false);
    lastTool.current = tool;
  }, [tool]);
  const choose = (k: typeof kind) => { if (k === "circular" && !custom) setCentre(auto); setKind(k); };
  const icon = ARRAY_ICONS[kind];
  const n = kind === "grid" ? cols * rows - 1 : kind === "circular" ? count - 1 : copies.length;
  return (
    <div className="shapes-btn">
      <button className={open ? "on" : ""} title={`Arrays & nesting: copies in a grid, round a circle or along a path, or nest parts (${ARRAY_NAMES[kind].split(":")[0]})`} onClick={() => (open ? finish(false) : setOpen(true))}>
        {icon}
        <span className="corner-tick">▸</span>
      </button>
      {open && (
    <div className="shapes-pop array-pop">
      <div className="array-kinds">
        {(["grid", "circular", "path", "nest"] as const).map((k) => (
          <button key={k} className={kind === k ? "on" : ""} title={ARRAY_NAMES[k] + (k === "path" ? ": select the object(s), then Shift-click the path last" : "")} onClick={() => choose(k)}>
            {ARRAY_ICONS[k]}
          </button>
        ))}
      </div>
      {kind === "nest" ? (
        <NestPanel onDone={() => finish(false)} />
      ) : (<>
      {!items.length ? (
        <div className="muted-text">Select what to copy on the design. The preview updates as you change the settings.</div>
      ) : kind === "path" ? (        guided ? (
          <>
            <div className="grid2">
              <Num label="Copies" value={pathCount} spin min={1} max={1000} onChange={(v) => setPathCount(Math.max(1, Math.round(v)))} hint="Evenly spaced; an open path gets one at each end" />
              <Num label="Slide" unit="mm" value={slide} spin step={1} onChange={setSlide} hint="Move them all along the path" />
            </div>
            <Toggle label="Turn to follow the path" value={follow} onChange={setFollow} />
            <div className="muted-text">The original stays where it is — delete it or the guide afterwards if you don't need them.</div>
          </>
        ) : (
          <div className="muted-text">Select the object to copy, then Shift-click the path to follow (it must be picked last).</div>
        )
      ) : kind === "grid" ? (
        <div className="grid2">
          <Num label="Columns" value={cols} spin min={1} max={100} onChange={(v) => setCols(Math.round(v))} />
          <Num label="Rows" value={rows} spin min={1} max={100} onChange={(v) => setRows(Math.round(v))} />
          <Num label="Gap X" unit="mm" value={gx} spin onChange={setGx} />
          <Num label="Gap Y" unit="mm" value={gy} spin onChange={setGy} />
        </div>
      ) : (
        <>
          <div className="grid2">
            <Num label="Copies (incl. original)" value={count} spin min={2} max={360} onChange={(v) => setCount(Math.round(v))} />
            <Num label="Angle to fill" unit="°" value={span} spin min={1} max={360} step={15} onChange={setSpan} hint="360 = evenly round the full circle; less = an arc that includes both ends" />
            {custom ? (
              <>
                <Num label="Center X" unit="mm" value={center.cx} spin onChange={(cx) => setCentre({ ...center, cx })} />
                <Num label="Center Y" unit="mm" value={upY(center.cy)} spin onChange={(cy) => setCentre({ ...center, cy: upY(cy) })} />
              </>
            ) : (
              <Num label="Radius" unit="mm" value={radius} spin min={0.1} onChange={setRadius} hint="The ring's center is placed directly below the selection, so the original sits at 12 o'clock" />
            )}
          </div>
          {custom && <div className="muted-text">Radius from the selection to this center: {fmtLenU(effRadius, getState().units, getState().units === "in" ? 3 : 1)}</div>}
          <div className="toggles">
            <Toggle label="Rotate copies" value={spin} onChange={setSpin} hint="On: copies turn to face the center, like spokes. Off: they keep their orientation." />
            <Toggle label="Clockwise" value={clockwise} onChange={setClockwise} />
            <Toggle label="Custom center" value={custom} onChange={(v) => { if (v) setCentre(auto); setCustom(v); }} />
          </div>
        </>
      )}
      {items.length > 0 && (
        <div className="row array-ok">
          <span className="muted-text">{copies.length ? `${n} new cop${n === 1 ? "y" : "ies"}` : ""}</span>
          <span className="spacer" />
          <button className="btn small primary" disabled={!copies.length} title="Add the copies shown in the preview (Esc cancels)" onClick={() => finish(true)}>OK</button>
        </div>
      )}
      </>)}
    </div>
      )}
    </div>
  );
}

/** Pack the selection onto the bed or a sheet by true shape. */
function NestPanel({ onDone }: { onDone: () => void }) {
  const sel = useStore((s) => s.selection);
  const machine = useStore((s) => s.machine);
  const [s, setS] = useState<NestSettings>(() => nestSettings());
  const up = (p: Partial<NestSettings>) => {
    const n = { ...s, ...p };
    setS(n);
    saveNestSettings(n);
  };
  return (
    <>
      <div className="mini-title">Nest {sel.length ? "selection" : "everything"}{machine && s.sheet === "bed" ? ` onto the ${machine.bedW}×${machine.bedH} bed` : ""}</div>
      <Segmented<"bed" | "custom" | "shape">
        value={s.sheet}
        onChange={(sheet) => up({ sheet })}
        options={[["bed", "Whole bed"], ["custom", "Sheet size"], ["shape", "Selected scrap"]]}
      />
      {s.sheet === "shape" && <div className="muted-text">The biggest selected shape is the scrap (trace it with the camera, or draw round it); everything else is packed inside it, clear of any holes.</div>}
      {s.sheet === "custom" && (
        <div className="grid2">
          <Num label="Width" unit="mm" value={s.sheetW} spin min={1} onChange={(sheetW) => up({ sheetW })} />
          <Num label="Height" unit="mm" value={s.sheetH} spin min={1} onChange={(sheetH) => up({ sheetH })} />
          <Num label="Left" unit="mm" value={s.sheetX} spin onChange={(sheetX) => up({ sheetX })} hint="Where the sheet's top-left corner sits on the bed" />
          <Num label="Top" unit="mm" value={s.sheetY} spin onChange={(sheetY) => up({ sheetY })} />
        </div>
      )}
      <div className="grid2">
        <Num label="Spacing" unit="mm" value={s.spacing} spin min={0} step={0.5} onChange={(spacing) => up({ spacing })} hint="Gap between parts (allow for the kerf)" />
        <Num label="Margin" unit="mm" value={s.margin} spin min={0} step={0.5} onChange={(margin) => up({ margin })} hint="Keep this far from the sheet edge" />
      </div>
      <Segmented<string>
        value={String(s.rotations)}
        onChange={(v) => up({ rotations: Number(v) })}
        options={[["1", "No turning"], ["2", "180°"], ["4", "90° steps"], ["8", "45° steps"]]}
      />
      <div className="muted-text">Groups nest as one piece. Nothing is placed inside holes. Parts that don't fit stay where they are.</div>
      <div className="row array-ok">
        <span className="spacer" />
        <button className="btn small primary" title="Nest the parts with these settings (Esc cancels)" onClick={() => { nestSelection(s); onDone(); }}>OK</button>
      </div>
    </>
  );
}
