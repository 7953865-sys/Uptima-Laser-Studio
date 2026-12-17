import { useEffect, useMemo, useRef, useState } from "react";
import { cylinderProjection, projectContour } from "../lib/cylinderCorrection";
import { unionBox } from "../lib/geom";
import { selectedItems, useStore } from "../lib/store";
import type { Path } from "../lib/types";
import { fmtLenU } from "../lib/units";
import { rotaryArea } from "../lib/workArea";
import { Num } from "./fields";
import "./tumblerFit.css";

export function CylinderCorrectionDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [diameter, setDiameter] = useState(0);
  const [mirrorDistance, setMirrorDistance] = useState(0);
  const [axis, setAxis] = useState<"x" | "y">("x");
  const units = useStore((s) => s.units);
  const rotary = useStore((s) => rotaryArea(s.machine));
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const artwork = useMemo(() => {
    if (!open || rotary || selection.length === 0) return null;
    const vectors = selectedItems().filter((item) => item.kind === "vector");
    const bounds = unionBox(vectors);
    if (!bounds) return null;
    const x = (bounds.minX + bounds.maxX) / 2;
    const y = (bounds.minY + bounds.maxY) / 2;
    return {
      width: bounds.maxX - bounds.minX,
      height: bounds.maxY - bounds.minY,
      hasImages: vectors.length < selection.length,
      paths: vectors.flatMap((item) => item.paths.filter((p) => p.pts.length > 1).map((p) => ({
        closed: p.closed,
        pts: p.pts.map((pt) => ({ x: pt.x - x, y: pt.y - y })),
      }))),
    };
  }, [doc, open, rotary, selection]);
  const correction = useMemo(() => {
    const model = cylinderProjection(diameter, mirrorDistance, axis);
    if (!model || !artwork?.paths.length) return null;
    const widthAround = axis === "x" ? artwork.width : artwork.height;
    if (widthAround / 2 > model.limit) return { model, corrected: null };
    const corrected = artwork.paths.map((path) => projectContour(path, model.project));
    return { model, corrected: corrected.every((path) => path !== null) ? corrected : null };
  }, [artwork, diameter, mirrorDistance, axis]);

  useEffect(() => {
    const el = dialog.current;
    if (open && el && !el.open) el.showModal();
    if (!open && el?.open) el.close();
  }, [open]);

  return (
    <dialog className="tumbler-fit" ref={dialog} aria-labelledby="cylinder-preview-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header>
        <div>
          <h2 id="cylinder-preview-title">Cylinder Correction Preview</h2>
          <p>Compare outlines for a stationary, straight-sided tumbler centered under a galvo.</p>
        </div>
        <button type="button" className="icon-btn" aria-label="Close Cylinder Correction Preview" onClick={onClose}>×</button>
      </header>
      <div className="tumbler-fit-body">
        <div className="tumbler-fit-fields">
          <Num label="Object diameter" unit="mm" min={0} value={diameter} onChange={setDiameter} spin={false} blank={0} />
          <Num label="Mirror distance" unit="mm" min={0} value={mirrorDistance} onChange={setMirrorDistance} spin={false} blank={0} />
          <label>Curves along
            <select value={axis} onChange={(event) => setAxis(event.target.value === "y" ? "y" : "x")}>
              <option value="x">X · across the canvas</option>
              <option value="y">Y · down the canvas</option>
            </select>
          </label>
          <p>Mirror distance is from the galvo mirrors to the near surface of the tumbler.</p>
        </div>
        <div className="tumbler-fit-results">
          {correction?.corrected && artwork && <>
            <ProjectionPreview original={artwork.paths} corrected={correction.corrected} width={artwork.width} height={artwork.height} />
            <p>Dashed original · solid projected outline</p>
          </>}
          <p aria-live="polite">{rotary ? "Switch the canvas out of rotary mode for a stationary preview." : !artwork?.paths.length ? "Select vector artwork on the canvas." : !correction ? "Enter the measured diameter and mirror distance." : correction.corrected ? `Geometric limit across the curved surface: ${fmtLenU(2 * correction.model.limit, units)}.` : "The artwork goes beyond the surface visible from the mirrors. Use a narrower design or a rotary."}</p>
          {artwork?.hasImages && <p>Only vector outlines are shown. Images and filled scan paths are omitted.</p>}
        </div>
      </div>
      <footer><p>For live marking, use Cylinder Correction in LightBurn. This preview models geometry only. Lens focus and field calibration require the actual machine.</p></footer>
    </dialog>
  );
}

function ProjectionPreview({ original, corrected, width, height }: { original: Path[]; corrected: Path[]; width: number; height: number }) {
  const scale = Math.min(276 / Math.max(width, 0.1), 152 / Math.max(height, 0.1));
  const commands = (paths: Path[]) => paths.map(({ pts, closed }) => {
    const line = pts.map(({ x, y }, i) => `${i ? "L" : "M"}${(x * scale).toFixed(3)} ${(y * scale).toFixed(3)}`).join(" ");
    return closed ? `${line} Z` : line;
  }).join(" ");
  return (
    <svg className="tumbler-fit-preview" viewBox="-150 -88 300 176" role="img" aria-label="Original and cylinder-corrected vector outlines">
      <path d={commands(original)} fill="none" stroke="var(--muted)" strokeDasharray="4 3" />
      <path d={commands(corrected)} fill="none" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  );
}
