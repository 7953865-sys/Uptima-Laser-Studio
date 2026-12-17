import { useEffect, useRef, useState } from "react";
import { unionBox } from "../lib/geom";
import { planIndexX, type IndexXSetup } from "../lib/indexXPlan";
import { selectedItems, useStore } from "../lib/store";
import "./tumblerFit.css";

const defaults = {
  count: "", pitch: "", passes: "2", length: "", slice: "", overlap: "0", field: "",
  availableTravel: "", settleMs: "0", stepsPerMm: "",
};
const mm = (n: number) => `${Number(n.toFixed(3))} mm`;

export function IndexXDialog({ open, onClose, onCylinder }: { open: boolean; onClose: () => void; onCylinder: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const machine = useStore((s) => s.machine);
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const [mode, setMode] = useState<IndexXSetup["mode"]>("repeat");
  const [axis, setAxis] = useState<"x" | "y">("x");
  const [reverse, setReverse] = useState(false);
  const [returnToStart, setReturnToStart] = useState(false);
  const [values, setValues] = useState(defaults);
  const [positionIndex, setPositionIndex] = useState(0);

  useEffect(() => {
    const el = dialog.current;
    if (open && el && !el.open) el.showModal();
    if (!open && el?.open) el.close();
  }, [open]);

  const updating = (key: keyof typeof defaults, value: string) => {
    setValues((previous) => ({ ...previous, [key]: value }));
    setPositionIndex(0);
  };
  const numeric = (key: keyof typeof defaults) => values[key] === "" ? NaN : Number(values[key]);
  const field = values.field === "" ? (axis === "x" ? machine?.bedW : machine?.bedH) ?? NaN : numeric("field");
  const common = { availableTravel: numeric("availableTravel"), settleMs: numeric("settleMs"), direction: reverse ? -1 as const : 1 as const, returnToStart };
  const result = planIndexX(mode === "split"
    ? { ...common, mode, length: numeric("length"), slice: numeric("slice"), overlap: numeric("overlap"), field }
    : mode === "shuttle"
      ? { ...common, mode, count: numeric("count"), pitch: numeric("pitch"), passes: numeric("passes") }
      : { ...common, mode, count: numeric("count"), pitch: numeric("pitch") });
  const plan = "error" in result ? null : result;
  const currentIndex = plan ? Math.min(positionIndex, plan.count - 1) : 0;
  const stop = plan?.stopAt(currentIndex);
  const next = plan?.stopAt(currentIndex + 1);
  const stationRatio = plan?.travel && stop ? Math.abs(stop.position) / plan.travel : 0;
  const markerAt = (ratio: number) => reverse ? 316 - 292 * ratio : 24 + 292 * ratio;
  const steps = numeric("stepsPerMm");
  const stepsAtStop = stop ? Math.round(stop.position * steps) : NaN;

  const numberField = (key: keyof typeof defaults, label: string, step = "any", placeholder?: string) => (
    <label>{label}
      <input type="number" min="0" step={step} value={values[key]} placeholder={placeholder} onChange={(event) => updating(key, event.target.value)} />
    </label>
  );
  const copyArtworkLength = () => {
    const bounds = unionBox(selectedItems());
    if (!bounds) return;
    const length = axis === "x" ? bounds.maxX - bounds.minX : bounds.maxY - bounds.minY;
    if (length > 0) updating("length", String(Number(length.toFixed(6))));
  };

  return (
    <dialog ref={dialog} className="tumbler-fit indexx-plan" aria-labelledby="indexx-plan-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header>
        <div>
          <h2 id="indexx-plan-title">IndexX Table</h2>
          <p>Plan fixture positions and review table travel before running a job in LightBurn.</p>
        </div>
        <button type="button" className="icon-btn" aria-label="Close IndexX Table" onClick={onClose}>×</button>
      </header>
      <div className="tumbler-fit-body">
        <div className="tumbler-fit-fields">
          <label>Job mode
            <select value={mode} onChange={(event) => { setMode(event.target.value as IndexXSetup["mode"]); setPositionIndex(0); }}>
              <option value="repeat">Repeat marking</option>
              <option value="shuttle">Shuttle batches</option>
              <option value="split">Split a long engraving</option>
            </select>
          </label>
          <label>Table axis
            <select value={axis} onChange={(event) => { setAxis(event.target.value === "y" ? "y" : "x"); setPositionIndex(0); }}>
              <option value="x">X</option>
              <option value="y">Y</option>
            </select>
          </label>
          {numberField("availableTravel", "Available travel from first stop (mm)")}
          {mode === "split" ? <>
            {numberField("length", "Artwork length along table (mm)")}
            <button type="button" className="btn small" disabled={selection.length === 0 || doc.items.length === 0} onClick={copyArtworkLength}>Use selected artwork length</button>
            {numberField("field", "Usable galvo field along table (mm)", "any", Number.isFinite(field) ? String(field) : undefined)}
            {numberField("slice", "Slice size (mm)")}
            {numberField("overlap", "Overlap (mm)")}
          </> : <>
            {numberField("count", "Fixture positions per pass", "1")}
            {numberField("pitch", "Center-to-center spacing (mm)")}
            {mode === "shuttle" && numberField("passes", "Shuttle passes", "1")}
          </>}
          {numberField("settleMs", "Pause after move (ms)")}
          {numberField("stepsPerMm", "Steps per mm (optional)")}
          <label className="indexx-toggle"><input type="checkbox" checked={reverse} onChange={(event) => setReverse(event.target.checked)} /> Reverse direction</label>
          <label className="indexx-toggle"><input type="checkbox" checked={returnToStart} onChange={(event) => setReturnToStart(event.target.checked)} /> Return to start after last pass</label>
        </div>
        <div className="tumbler-fit-results indexx-results">
          <p>{mode === "repeat" ? "Mark each fixture once, with a table move between fixtures." : mode === "shuttle" ? "Alternate directions. Reload the fixture at the end of each pass before marking again." : "Mark a long design in overlapping stationary slices, advancing the table between them."}</p>
          {plan && stop ? <>
            <svg className="tumbler-fit-preview indexx-track" viewBox="0 0 340 72" role="img" aria-label={`Travel preview, stop ${currentIndex + 1} at ${mm(stop.position)}`}>
              <path d="M24 36H316" stroke="var(--muted)" strokeWidth="2" />
              {Array.from({ length: Math.min(plan.stopsPerPass, 32) }, (_, i) => {
                const span = Math.min(plan.stopsPerPass - 1, 31);
                const ratio = span ? i / span : 0;
                return <circle key={i} cx={markerAt(ratio)} cy="36" r="2" fill="var(--muted)" />;
              })}
              <circle cx={markerAt(stationRatio)} cy="36" r="6" fill="var(--laser)" />
            </svg>
            <dl aria-live="polite">
              <dt>Marking stop</dt><dd>{currentIndex + 1} of {plan.count}</dd>
              <dt>{mode === "split" ? "Artwork span" : "Pass / fixture"}</dt><dd>{stop.slice ? `${mm(stop.slice.from)} – ${mm(stop.slice.to)}` : `${stop.pass} / ${stop.station}`}</dd>
              <dt>Stop position</dt><dd>{mm(stop.position)}</dd>
              {steps > 0 && Number.isSafeInteger(stepsAtStop) && <><dt>Estimated steps from first stop</dt><dd>{stepsAtStop.toLocaleString()}</dd></>}
              <dt>Pause before marking this stop</dt><dd>{stop.settleMs} ms</dd>
              <dt>Required travel</dt><dd>{mm(plan.travel)}</dd>
              <dt>Final position</dt><dd>{mm(plan.finalPosition)}</dd>
            </dl>
            {stop.needsReload && <p>Reload and check the fixtures before marking this pass.</p>}
            <div className="indexx-control">
              <button type="button" className="btn small" disabled={currentIndex === 0} onClick={() => setPositionIndex(currentIndex - 1)}>Previous stop</button>
              <button type="button" className="btn small" disabled={!next} onClick={() => setPositionIndex(currentIndex + 1)}>{next?.needsReload ? "Preview after reload" : "Next stop"}</button>
            </div>
          </> : <p role="status">{"error" in result ? result.error : "Enter the job dimensions to preview the stops."}</p>}
        </div>
      </div>
      <footer>
        <p>Planning preview. LightBurn handles live table movement and engraving.</p>
        <button type="button" className="btn small" onClick={onCylinder}>Cylinder Correction</button>
      </footer>
    </dialog>
  );
}
