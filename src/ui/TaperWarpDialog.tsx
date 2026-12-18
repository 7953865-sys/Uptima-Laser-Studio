import { useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { projectContour } from "../lib/cylinderCorrection";
import { useStore } from "../lib/store";
import { taperPathData, taperSvg, taperWarp, type TaperTop } from "../lib/taperWarp";
import { fmtLenU } from "../lib/units";
import { rotaryArea } from "../lib/workArea";
import { Num, Toggle } from "./fields";
import "./tumblerFit.css";

const initial = { topDiameter: 0, bottomDiameter: 0, length: 0, offset: 0, seam: 0 };
type Measure = keyof typeof initial;

export function TaperWarpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const units = useStore((s) => s.units);
  const machine = useStore((s) => s.machine);
  const items = useStore((s) => s.doc.items);
  const selection = useStore((s) => s.selection);
  const [values, setValues] = useState(initial);
  const [typing, setTyping] = useState<Partial<typeof initial>>({});
  const [top, setTop] = useState<TaperTop | "auto">("auto");
  const [center, setCenter] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const defaultTop = rotaryArea(machine) ? "left" : "top";
  const groups = useMemo(() => {
    if (!open) return [];
    return items.flatMap((item) => item.kind === "vector" && selection.includes(item.id)
      ? [item.paths.filter((path) => path.pts.length > 1)] : []).filter((paths) => paths.length > 0);
  }, [open, items, selection]);
  const hasImages = open && items.some((item) => item.kind === "image" && selection.includes(item.id));
  const paths = useMemo(() => groups.flat(), [groups]);
  const current = { ...values, ...typing };
  const warp = open && paths.length ? taperWarp(paths, { ...current, offset: center ? null : current.offset, top: top === "auto" ? defaultTop : top }) : null;
  const result = warp && !("error" in warp) ? warp : null;
  const corrected = result ? groups.map((group) => group.flatMap((path) => {
    const outline = projectContour(path, result.project);
    return outline ? [outline] : [];
  })) : [];

  useEffect(() => {
    const el = dialog.current;
    if (open && el && !el.open) el.showModal();
    if (!open && el?.open) el.close();
  }, [open]);

  const field = (key: Measure, label: string, unit = "mm", disabled = false) => (
    <Num label={label} unit={unit} value={values[key]} min={0} spin={false} disabled={disabled}
      blank={key === "topDiameter" || key === "bottomDiameter" || key === "length" ? 0 : undefined}
      onTyping={(value) => { setTyping({ [key]: value }); setSaveMessage(""); }}
      onChange={(value) => { setValues((old) => ({ ...old, [key]: value })); setTyping({}); setSaveMessage(""); }} />
  );
  const exportWarp = async () => {
    if (!result?.fits || hasImages || saving) return;
    setSaving(true);
    setSaveMessage("");
    try {
      const path = await save({ defaultPath: "Taper-warped.svg", filters: [{ name: "SVG artwork", extensions: ["svg"] }] });
      if (path) {
        await api.writeText(path, taperSvg(corrected, result.warped));
        setSaveMessage("Warped SVG saved.");
      }
    } catch {
      setSaveMessage("Could not save the warped SVG.");
    } finally {
      setSaving(false);
    }
  };

  const preview = result && (() => {
    const b = result.warped;
    const origin = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    const scale = Math.min(276 / Math.max(b.maxX - b.minX, 0.1), 152 / Math.max(b.maxY - b.minY, 0.1));
    return <svg className="tumbler-fit-preview" viewBox="-150 -88 300 176" role="img" aria-label="Original and taper-warped artwork">
      <path d={taperPathData(paths, origin, scale)} fill="none" stroke="var(--muted)" strokeDasharray="4 3" />
      <path d={taperPathData(corrected.flat(), origin, scale)} fill="none" stroke={result.fits ? "var(--accent)" : "var(--danger)"} strokeWidth="1.5" />
    </svg>;
  })();

  return (
    <dialog ref={dialog} className="modal tumbler-fit" aria-labelledby="taper-warp-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header>
        <h2 id="taper-warp-title">Taper Warp</h2>
        <button type="button" className="icon-btn" aria-label="Close Taper Warp" onClick={onClose}>✕</button>
      </header>
      <div className="tumbler-fit-body">
        <div className="tumbler-fit-fields">
          <p className="muted-text">Measure the two ends of the engraving band and the distance between them along the rotary axis.</p>
          <div className="grid2">
            {field("topDiameter", "Top diameter")}
            {field("bottomDiameter", "Bottom diameter")}
            {field("length", "Band length")}
            {field("seam", "Seam allowance", "°")}
          </div>
          <label className="field"><span className="field-label">Tumbler top on canvas</span>
            <select value={top} onChange={(event) => { setTop(event.target.value as TaperTop | "auto"); setSaveMessage(""); }}>
              <option value="auto">Automatic ({defaultTop})</option>
              <option value="top">Top</option><option value="bottom">Bottom</option>
              <option value="left">Left</option><option value="right">Right</option>
            </select>
          </label>
          <Toggle label="Center along band" value={center} onChange={(value) => { setCenter(value); setSaveMessage(""); }} />
          {!center && field("offset", "Distance from band top")}
        </div>
        <div className="tumbler-fit-results">
          {preview}
          {result && <>
            <p className="muted-text">Dashed original · solid warped outline</p>
            <dl>
              <dt>Chuck reference diameter</dt><dd>{fmtLenU(result.reference, units)}</dd>
              <dt>Around the tumbler</dt><dd>{result.around} · {result.sweep.toFixed(1)}°</dd>
              <dt>{result.clearance < -1e-7 ? "Wrap overlap" : "Gap left at seam"}</dt><dd>{Math.abs(result.clearance).toFixed(1)}°</dd>
              <dt>Space above / below</dt><dd>{fmtLenU(result.fromTop, units)} / {fmtLenU(result.toBottom, units)}</dd>
            </dl>
          </>}
          <p aria-live="polite">{!paths.length ? "Select vector artwork to preview." : warp && "error" in warp ? warp.error : result?.fits ? "Artwork fits the measured band and seam allowance." : "The artwork exceeds the allowed wrap. Reduce its width around the tumbler."}</p>
          {hasImages && <p className="muted-text">Select only vectors to export a warped SVG.</p>}
          {saveMessage && <p className="muted-text" role="status">{saveMessage}</p>}
        </div>
      </div>
      <footer>
        <p className="muted-text">For a LightBurn test, import the warped SVG with the shown chuck diameter and rotary axis. Place the outlines at the measured offset, then assign the engraving layer settings.</p>
        <button type="button" className="btn primary" disabled={!result?.fits || hasImages || saving} onClick={() => void exportWarp()}>Save warped SVG</button>
      </footer>
    </dialog>
  );
}
