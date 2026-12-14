// Arrays: a left-toolbar button whose flyout makes copies of the selection
// in a grid, round a circle, or along a path, with a live preview.
import { workArea } from "../lib/workArea";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getState, setState, useStore } from "../lib/store";
import { unionBox } from "../lib/geom";
import { alongPathCopies, circularCopies, commitCopies, defaultRingCentre, gridCopies, nestSelection, nestSettings, pathGuide, saveNestSettings, type NestSettings } from "../lib/actions";
import { fmtLenU } from "../lib/units";
import { upY } from "../lib/coords";
import { Num, Segmented, Toggle } from "./fields";
import { MenuIcon } from "./MenuIcon";
import { t } from "../lib/i18n";

type Kind = "grid" | "circular" | "path" | "nest";
const ARRAY_NAMES: Record<Kind, string> = { grid: t("Grid array"), circular: t("Circular array"), path: t("Copies along a path"), nest: t("Nest parts") };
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

  const [group, setGroup] = useState(true);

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
  // Arrays button again, Esc, another tool or flyout, leaving the design view) throws the
  // preview away. Clicks on the design leave it open, so you can pick objects
  // and a path while you watch.
  const ref = useRef<HTMLDivElement>(null);
  const live = useRef({ open, kind, copies, items, group });
  live.current = { open, kind, copies, items, group };
  const finish = (keep: boolean) => {
    const l = live.current;
    setOpen(false);
    setState({ ghosts: [] });
    if (keep && l.open && l.kind !== "nest" && l.copies.length) commitCopies(l.copies, l.group ? (l.kind === "path" ? "copies" : "all") : undefined, l.items);
  };
  useEffect(() => () => finish(false), []);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") finish(false); };
    // another button with a flyout, on the rail or a toolbar: only one is open at a time (the user, 2026-12-12)
    const other = (e: MouseEvent) => {
      const at = (e.target as Element).closest?.(".shapes-btn, .tb-popwrap");
      if (at && at !== ref.current) finish(false);
    };
    window.addEventListener("keydown", esc);
    window.addEventListener("mousedown", other);
    return () => { window.removeEventListener("keydown", esc); window.removeEventListener("mousedown", other); };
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
  // no text at the bottom of the flyout (the user, 2026-12-12): what's missing, or what OK will add, is OK's tooltip
  const okTip = kind === "path" && !guided
    ? t("Select the object to copy, then Shift-click the path to follow (it must be picked last).")
    : !items.length
      ? t("Select what to copy on the design. The preview updates as you change the settings.")
      : [
          n === 1 ? t("{n} new copy", { n }) : t("{n} new copies", { n }),
          t("Add the copies shown in the preview (Esc cancels)"),
          ...(kind === "path" ? [t("The original stays where it is — delete it or the guide afterwards if you don't need them.")] : []),
        ].join("\n");
  return (
    <div className="shapes-btn" ref={ref}>
      <button className={open ? "on" : ""} title={t("Arrays & nesting: copies in a grid, round a circle or along a path, or nest parts ({kind})", { kind: ARRAY_NAMES[kind] })} onClick={() => (open ? finish(false) : setOpen(true))}>
        {icon}
        <span className="corner-tick" />
      </button>
      {open && (
    <div className="shapes-pop array-pop">
      <div className="array-kinds">
        {(["grid", "circular", "path", "nest"] as const).map((k) => (
          <button key={k} className={kind === k ? "on" : ""} title={k === "path" ? t("Copies along a path: select the object(s), then Shift-click the path last") : k === "nest" ? t("Nest parts: pack them tightly onto the bed or a sheet") : ARRAY_NAMES[k]} onClick={() => choose(k)}>
            {ARRAY_ICONS[k]}
          </button>
        ))}
      </div>
      {kind === "nest" ? (
        <NestPanel onDone={() => finish(false)} />
      ) : (<>
      {kind === "path" ? (
          <>
            <div className="grid2">
              <Num label={t("Copies")} value={pathCount} min={1} max={1000} onChange={(v) => setPathCount(Math.max(1, Math.round(v)))} hint={t("Evenly spaced; an open path gets one at each end")} />
              <Num label={t("Slide")} unit="mm" value={slide} step={1} onChange={setSlide} hint={t("Move them all along the path")} />
            </div>
            <Toggle label={t("Turn to follow the path")} value={follow} onChange={setFollow} />
          </>
      ) : kind === "grid" ? (
        <div className="grid2">
          <Num label={t("Columns")} value={cols} min={1} max={100} onChange={(v) => setCols(Math.round(v))} />
          <Num label={t("Rows")} value={rows} min={1} max={100} onChange={(v) => setRows(Math.round(v))} />
          <Num label={t("Gap X")} unit="mm" value={gx} onChange={setGx} />
          <Num label={t("Gap Y")} unit="mm" value={gy} onChange={setGy} />
        </div>
      ) : (
        <>
          <div className="grid2">
            <Num label={t("Copies")} value={count} min={2} max={360} onChange={(v) => setCount(Math.round(v))} hint={t("Copies (incl. original)")} />
            <Num label={t("Angle to fill")} unit="°" value={span} min={1} max={360} step={15} onChange={setSpan} hint={t("360 = evenly round the full circle; less = an arc that includes both ends")} />
            {custom ? (
              <>
                <Num label={t("Center X")} unit="mm" value={center.cx} onChange={(cx) => setCentre({ ...center, cx })} />
                <Num label={t("Center Y")} unit="mm" value={upY(center.cy)} onChange={(cy) => setCentre({ ...center, cy: upY(cy) })} />
              </>
            ) : (
              <Num label={t("Radius")} unit="mm" value={radius} min={0.1} onChange={setRadius} hint={t("The ring's center is placed directly below the selection, so the original sits at 12 o'clock")} />
            )}
          </div>
          <div className="toggles">
            <Toggle label={t("Rotate copies")} value={spin} onChange={setSpin} hint={t("On: copies turn to face the center, like spokes. Off: they keep their orientation.")} />
            <Toggle label={t("Clockwise")} value={clockwise} onChange={setClockwise} />
            <Toggle label={t("Custom center")} value={custom} hint={custom && items.length ? t("Radius from the selection to this center: {radius}", { radius: fmtLenU(effRadius, getState().units, getState().units === "in" ? 3 : 1) }) : undefined} onChange={(v) => { if (v) setCentre(auto); setCustom(v); }} />
          </div>
        </>
      )}
      <div className="row array-ok">
        <Toggle label={t("Group")} value={group} onChange={setGroup} hint={kind === "path" ? t("Put the copies in one group, so they move together") : t("Put the original and its copies in one group, so they move together")} />
        <span className="spacer" />
        <button className="btn small primary" title={okTip} disabled={!copies.length} onClick={() => finish(true)}>OK</button>
      </div>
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
      <div className="mini-title">{machine && s.sheet === "bed"
        ? sel.length ? t("Nest the selection onto the {w}×{h} bed", { w: Math.round(workArea(machine).w), h: Math.round(workArea(machine).h) }) : t("Nest everything onto the {w}×{h} bed", { w: Math.round(workArea(machine).w), h: Math.round(workArea(machine).h) })
        : sel.length ? t("Nest the selection") : t("Nest everything")}</div>
      <Segmented<"bed" | "custom" | "shape">
        value={s.sheet}
        onChange={(sheet) => up({ sheet })}
        options={[["bed", t("Whole bed")], ["custom", t("Sheet size")], ["shape", t("Selected scrap")]]}
      />
      {s.sheet === "shape" && <div className="muted-text">{t("The biggest selected shape is the scrap (trace it with the camera, or draw round it); everything else is packed inside it, clear of any holes.")}</div>}
      {s.sheet === "custom" && (
        <div className="grid2">
          <Num label={t("Width")} unit="mm" value={s.sheetW} min={1} onChange={(sheetW) => up({ sheetW })} />
          <Num label={t("Height")} unit="mm" value={s.sheetH} min={1} onChange={(sheetH) => up({ sheetH })} />
          <Num label={t("Left")} unit="mm" value={s.sheetX} onChange={(sheetX) => up({ sheetX })} hint={t("Where the sheet's top-left corner sits on the bed")} />
          <Num label={t("Top")} unit="mm" value={s.sheetY} onChange={(sheetY) => up({ sheetY })} />
        </div>
      )}
      <div className="grid2">
        <Num label={t("Spacing")} unit="mm" value={s.spacing} min={0} step={0.5} onChange={(spacing) => up({ spacing })} hint={t("Gap between parts (allow for the kerf)")} />
        <Num label={t("Margin")} unit="mm" value={s.margin} min={0} step={0.5} onChange={(margin) => up({ margin })} hint={t("Keep this far from the sheet edge")} />
      </div>
      <Segmented<string>
        value={String(s.rotations)}
        onChange={(v) => up({ rotations: Number(v) })}
        options={[["1", t("No turning")], ["2", "180°"], ["4", t("90° steps")], ["8", t("45° steps")]]}
      />
      <div className="row array-ok">
        <Toggle label={t("Group")} value={s.group} onChange={(group) => up({ group })} hint={t("Put the nested parts in one group, so they move together")} />
        <span className="spacer" />
        <button className="btn small primary" title={[t("Nest the parts with these settings (Esc cancels)"), t("Groups nest as one piece. Nothing is placed inside holes. Parts that don't fit go beside the work area and aren't burned.")].join("\n")} onClick={() => { nestSelection(s); onDone(); }}>OK</button>
      </div>
    </>
  );
}
