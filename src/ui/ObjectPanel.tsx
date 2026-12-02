import { useEffect, useRef, useState } from "react";
import { VariableTextBox } from "./VariableText";
import { BarcodeEditor } from "./BarcodeTool";
import { FontPicker } from "./FontPicker";
import { selectedItems, updateItems, useStore } from "../lib/store";
import { rotateAbout, unionBox } from "../lib/geom";
import {
  takeTextOffPath, removeMask, 
  editText, flip, smoothSelection,
  traceSelection, updateShape, deleteNodes, breakAtNode, toggleClosed, joinEnds, simplifyNodes, parseKey, moveNodeTo, setNodeKind,
} from "../lib/actions";
import { setState } from "../lib/store";
import { upY } from "../lib/coords";
import { nodesOf, pathHasCurves } from "../lib/bezier";
import { libInfo } from "../lib/shapeLibrary";
import { radiusCapable } from "../lib/geom";
import type { ImageItem, TextSpec, VectorItem } from "../lib/types";
import { Num, Section, Segmented, Toggle } from "./fields";


export function ObjectPanel() {
  const tool = useStore((s) => s.tool);
  if (tool === "node") return <NodePanel />;
  return <ObjectProps />;
}

function NodePanel() {
  const selection = useStore((s) => s.selection);
  const nodeSel = useStore((s) => s.nodeSel);
  const doc = useStore((s) => s.doc);
  const [tol, setTol] = useState(0.05);
  const it = doc.items.find((i) => i.id === selection[0]);
  if (!it || it.kind !== "vector") {
    return (
      <Section title="Edit nodes">
        <div className="muted-text">Click a vector shape to edit its nodes. Bitmaps have no nodes — trace them first.</div>
      </Section>
    );
  }
  const nodes = it.paths.map(nodesOf);
  const total = nodes.reduce((n, ns) => n + ns.length, 0);
  const curved = it.paths.some(pathHasCurves);
  const sel = nodeSel.map(parseKey);
  const one = sel.length === 1 ? sel[0] : null;
  const pt = one ? nodes[one[0]]?.[one[1]] : null;
  const ends = sel.filter(([pi, ki]) => { const p = it.paths[pi]; return p && !p.closed && (ki === 0 || ki === nodes[pi].length - 1); }).length;
  const movePt = (x: number, y: number) => one && moveNodeTo(one[0], one[1], x, y);
  const scope = nodeSel.length ? "selected nodes" : "every node";
  return (
    <Section title="Edit nodes" right={<button className="btn small" onClick={() => setState({ tool: "select" })}>Done</button>}>
      <div className="muted-text">
        {it.name} · {it.paths.length} path{it.paths.length === 1 ? "" : "s"} · {total.toLocaleString()} nodes{curved ? " · curves" : ""}
        {nodeSel.length ? ` · ${nodeSel.length} selected` : ""}
      </div>
      {(it.shape || it.text) && <div className="warning">Editing nodes turns this {it.text ? "text" : "shape"} into a plain path — its {it.text ? "text" : "size settings"} will no longer be editable.</div>}
      {pt && (
        <div className="grid2">
          <Num label="Node X" unit="mm" value={pt.x} onChange={(x) => movePt(x, pt.y)} step={0.1} />
          <Num label="Node Y" unit="mm" value={upY(pt.y)} onChange={(y) => movePt(pt.x, upY(y))} step={0.1} />
        </div>
      )}
      <div className="icon-row">
        <button disabled={!nodeSel.length} onClick={deleteNodes} title="Delete selected nodes (Delete)">Delete</button>
        <button disabled={!nodeSel.length} onClick={breakAtNode} title="Open a closed path, or split an open path, at the selected node">Break</button>
        <button disabled={ends !== 2} onClick={joinEnds} title="Join two end nodes">Join ends</button>
        <button onClick={toggleClosed} title="Close open paths / open closed ones (selected paths, or all)">Open / Close</button>
      </div>
      <div className="icon-row">
        <button onClick={() => setNodeKind("smooth")} title={`Give the ${scope} smooth Bézier handles`}>◯ Smooth{nodeSel.length ? "" : " all"}</button>
        <button onClick={() => setNodeKind("corner")} title={`Remove the handles of the ${scope} (sharp corners)`}>□ Corner{nodeSel.length ? "" : " all"}</button>
      </div>
      {total > 300 && !curved && <div className="muted-text">Tip: Simplify first, then Smooth all, to turn a dense outline into a clean curve.</div>}
      <div className="row">
        <Num label="Simplify tolerance" unit="mm" value={tol} min={0.005} step={0.01} onChange={setTol} hint="Removes nodes that deviate less than this from the line — great for imported or traced curves" />
        <button className="btn small" style={{ marginTop: 16 }} onClick={() => simplifyNodes(tol)} title="Remove nodes on straight-ish runs">Simplify</button>
        <button className="btn small" style={{ marginTop: 16 }} onClick={() => smoothSelection(Math.max(0.01, tol))} title="Refit the whole outline as smooth curves (corners stay sharp)">Fit curves</button>
      </div>
    </Section>
  );
}

function ObjectProps() {
  useStore((s) => s.selection);
  useStore((s) => s.doc);
  const items = selectedItems();
  if (!unionBox(items)) return null;
  const single = items.length === 1 ? items[0] : null;

  return (
    <Section title={items.length === 1 ? single!.name || "Object" : `${items.length} objects`}>
      <div className="muted-text">Position, size, rotation, arranging and shape tools are on the toolbars at the top.</div>
      {single?.kind === "vector" && single.shape && <ShapeEditor item={single} />}
      {single?.kind === "vector" && single.text && <TextEditor item={single} />}
      {single?.kind === "vector" && single.barcode && <BarcodeEditor item={single} />}
      {single?.kind === "image" && <ImageAdjust item={single} />}
    </Section>
  );
}

function TextEditor({ item }: { item: VectorItem }) {
  const [spec, setSpec] = useState<TextSpec>(item.text!);
  useEffect(() => setSpec(item.text!), [item.id, item.text]);
  const apply = (s: TextSpec) => { setSpec(s); editText(item.id, s); };
  const ta = useRef<HTMLTextAreaElement>(null);
  // put a token at the cursor (or the end) and apply it
  const insert = (tok: string) => {
    const el = ta.current;
    const at = el && document.activeElement === el ? el.selectionStart : spec.content.length;
    apply({ ...spec, content: spec.content.slice(0, at) + tok + spec.content.slice(at) });
  };
  return (
    <div className="sub-box">
      <div className="mini-title">Text</div>
      <textarea ref={ta} value={spec.content} rows={2} onChange={(e) => setSpec({ ...spec, content: e.target.value })} onBlur={() => apply(spec)} />
      <div className="row">
        <FontPicker value={spec.font} onChange={(font) => apply({ ...spec, font })} />
      </div>
      <div className="row">
        <Num label="Size" unit="mm" value={spec.size} min={1} onChange={(size) => apply({ ...spec, size })} />
        <Toggle label="Bold" value={spec.bold} onChange={(bold) => apply({ ...spec, bold })} />
        <Toggle label="Italic" value={spec.italic} onChange={(italic) => apply({ ...spec, italic })} />
      </div>
      {!spec.onPath && (
        <>
          {spec.content.includes("\n") && (
            <Segmented<"left" | "center" | "right">
              value={spec.align ?? "left"}
              onChange={(align) => apply({ ...spec, align })}
              options={[["left", "⇤ Left"], ["center", "↔ Centre"], ["right", "Right ⇥"]]}
            />
          )}
          <div className="grid2">
            <Num label="Letter spacing" unit="mm" value={spec.letterSpacing ?? 0} step={0.1} onChange={(letterSpacing) => apply({ ...spec, letterSpacing })} hint="Extra space between letters (negative tightens)" />
            {spec.content.includes("\n") && (
              <Num label="Line spacing" value={spec.lineSpacing ?? 1.2} min={0.5} max={5} step={0.1} onChange={(lineSpacing) => apply({ ...spec, lineSpacing })} hint="Distance between lines, as a multiple of the text size" />
            )}
          </div>
        </>
      )}
      {spec.onPath && (
        <div className="on-path">
          <div className="mini-title">On path</div>
          <div className="grid2">
            <Num label="Slide" unit="mm" value={spec.onPath.offset} step={1} onChange={(offset) => apply({ ...spec, onPath: { ...spec.onPath!, offset } })} hint="Move the text along the curve" />
            <Num label="Letter spacing" unit="mm" value={spec.onPath.spacing} step={0.1} onChange={(spacing) => apply({ ...spec, onPath: { ...spec.onPath!, spacing } })} />
            <Num label="Distance" unit="mm" value={spec.onPath.lift} step={0.5} onChange={(lift) => apply({ ...spec, onPath: { ...spec.onPath!, lift } })} hint="Gap between the curve and the baseline" />
            <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 14 }}>
              <Toggle label="Other side" value={spec.onPath.flip} onChange={(flip) => apply({ ...spec, onPath: { ...spec.onPath!, flip } })} hint="On a circle: inside, along the bottom" />
            </div>
          </div>
          <button className="link-btn" onClick={() => takeTextOffPath(item.id)}>Straighten (take off the path)</button>
        </div>
      )}
      <VariableTextBox showHelp onInsert={insert} />
    </div>
  );
}

function ImageAdjust({ item }: { item: ImageItem }) {
  const up = (p: Partial<ImageItem>) => updateItems([item.id], (it) => ({ ...(it as ImageItem), ...p }));
  return (
    <div className="sub-box">
      <div className="row">
        <div className="mini-title grow">Image adjustments</div>
        <button className="btn small" onClick={() => setState({ imageAdjustId: item.id })} title="Adjust the picture with a live preview of the engraved dots">Adjust Image…</button>
      </div>
      <div className="grid2">
        <Num label="Brightness" value={item.brightness} min={-1} max={1} step={0.05} onChange={(brightness) => up({ brightness })} />
        <Num label="Contrast" value={item.contrast} min={-1} max={3} step={0.05} onChange={(contrast) => up({ contrast })} />
        <Num label="Gamma" value={item.gamma} min={0.1} max={5} step={0.05} onChange={(gamma) => up({ gamma })} />
        <Toggle label="Invert" value={item.invert} onChange={(invert) => up({ invert })} />
        <Num label="Sharpen" value={item.sharpen ?? 0} min={0} max={5} step={0.25} onChange={(sharpen) => up({ sharpen })} hint="Brings back detail the laser spot softens. 0 = off, 1 = moderate, 2–3 = strong" />
        {(item.sharpen ?? 0) > 0 && (
          <Num label="Sharpen radius" unit="mm" value={item.sharpenRadius ?? 0.3} min={0.05} max={5} step={0.05} onChange={(sharpenRadius) => up({ sharpenRadius })} hint="Size of the detail to sharpen — about 2–4 line intervals" />
        )}
        <Num
          label="Rotation"
          unit="°"
          value={Math.round((item.rotation ?? 0) * 100) / 100}
          step={1}
          onChange={(deg) => updateItems([item.id], (it) => rotateAbout(it, item.x + item.w / 2, item.y + item.h / 2, deg - (item.rotation ?? 0)))}
          hint="Rotate about the image centre (the rotate handle above the selection works too; Shift snaps to 15°)"
        />
        <div className="icon-row" style={{ alignSelf: "end" }}>
          <button title="Mirror left–right (the picture, not just its frame)" onClick={() => flip(true)}>⇋ Mirror</button>
          <button title="Reset rotation" disabled={!item.rotation} onClick={() => updateItems([item.id], (it) => rotateAbout(it, item.x + item.w / 2, item.y + item.h / 2, -(item.rotation ?? 0)))}>0°</button>
        </div>
      </div>
      <div className="row">
        <button className="btn small" onClick={() => traceSelection(true)} title="Trace dark areas into smooth curves">Trace to vectors</button>
        <button className="link-btn" onClick={() => traceSelection(false)} title="Keep the exact pixel outline (no curve fitting)">pixel-exact</button>
        <button className="btn small" onClick={() => traceSelection(true, true)} title="Single lines down the middle of each stroke — for line art, handwriting and signatures engraved in one pass">Centreline</button>
      </div>
      {item.mask?.length ? (
        <div className="row">
          <span className="muted-text">Masked to a shape — only the inside engraves.</span>
          <button className="link-btn" onClick={() => removeMask(item.id)}>Remove mask</button>
        </div>
      ) : (
        <div className="muted-text">To engrave only part of it, select it with a closed shape and choose Mask image.</div>
      )}
    </div>
  );
}

function ShapeEditor({ item }: { item: VectorItem }) {
  const sh = item.shape!;
  const lib = libInfo(sh.type);
  const label = lib?.name ?? { rect: "Rectangle", ellipse: "Ellipse", polygon: "Polygon", star: "Star", path: "Shape" }[sh.type as string] ?? "Shape";
  const roundable = radiusCapable(sh.type);
  const hasSides = lib ? lib.sidesLabel : sh.type === "polygon" || sh.type === "star";
  const hasInner = lib ? lib.innerLabel : sh.type === "star";
  if (!roundable && !hasSides && !hasInner) return null;
  return (
    <div className="sub-box">
      <div className="mini-title">{label}</div>
      <div className="grid2">
        {roundable && <Num label="Corner radius" unit="mm" value={sh.radius} min={0} step={0.5} onChange={(radius) => updateShape(item.id, { radius })} />}
        {hasSides && (
          <Num
            label={lib?.sidesLabel ?? (sh.type === "star" ? "Points" : "Sides")}
            value={sh.sides}
            min={lib?.type === "spiral" ? 1 : 3}
            max={lib?.type === "spiral" ? 30 : 64}
            step={1}
            onChange={(v) => updateShape(item.id, { sides: Math.round(v) })}
          />
        )}
        {hasInner && (
          <Num label={lib?.innerLabel ?? "Inner radius"} unit="%" value={Math.round(sh.inner * 100)} min={5} max={95} step={5} onChange={(v) => updateShape(item.id, { inner: v / 100 })} />
        )}
      </div>
    </div>
  );
}

