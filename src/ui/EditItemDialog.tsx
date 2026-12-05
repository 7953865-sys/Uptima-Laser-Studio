// The Edit… dialog, opened from the right-click menu: the settings that belong to one
// text, shape or barcode (the words and text-on-path, corner radius / sides, barcode content).
// Position, size, rotation and the rest are on the toolbars.
import { useEffect, useRef, useState } from "react";
import { VariableTextBox } from "./VariableText";
import { BarcodeEditor } from "./BarcodeTool";
import { FontPicker } from "./FontPicker";
import { useStore } from "../lib/store";
import { takeTextOffPath, editText, updateShape } from "../lib/actions";
import { setState } from "../lib/store";
import { libInfo } from "../lib/shapeLibrary";
import { radiusCapable } from "../lib/geom";
import type { Item, TextSpec, VectorItem } from "../lib/types";
import { Num, Segmented, Toggle } from "./fields";


export function TextEditor({ item }: { item: VectorItem }) {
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
              options={[["left", "⇤ Left"], ["center", "↔ Center"], ["right", "Right ⇥"]]}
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

export function ShapeEditor({ item }: { item: VectorItem }) {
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


/** What the Edit… dialog can change for this item, or null when there's nothing. */
export function editKind(it: Item | undefined): "text" | "shape" | "barcode" | null {
  if (!it || it.kind !== "vector") return null;
  if (it.text) return "text";
  if (it.barcode) return "barcode";
  if (it.shape) {
    const lib = libInfo(it.shape.type);
    const t = it.shape.type as string;
    if (radiusCapable(it.shape.type) || (lib ? lib.sidesLabel || lib.innerLabel : t === "polygon" || t === "star")) return "shape";
  }
  return null;
}

export function EditItemDialog() {
  const id = useStore((s) => s.editItemId);
  const it = useStore((s) => s.doc.items.find((i) => i.id === id));
  const kind = editKind(it);
  const close = () => setState({ editItemId: null });
  useEffect(() => {
    if (!id) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [id]);
  // closed, or the item was deleted / turned into a path meanwhile
  if (!id || !it || it.kind !== "vector" || !kind) return null;
  const title = kind === "text" ? (it.text!.onPath ? "Text on Path" : "Text") : kind === "barcode" ? "QR Code / Barcode" : "Shape";
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal edit-item-dialog">
        <header>
          <h2>{title}</h2>
          <span className="muted-text">Changes apply as you make them</span>
          <button className="icon-btn" onClick={close} title="Close (Esc)">✕</button>
        </header>
        <div className="edit-item-body">
          {kind === "text" && <TextEditor item={it} />}
          {kind === "shape" && <ShapeEditor item={it} />}
          {kind === "barcode" && <BarcodeEditor item={it} />}
          <div className="row">
            <span className="spacer" />
            <button className="btn primary" onClick={close}>Done</button>
          </div>
        </div>
      </div>
    </div>
  );
}
