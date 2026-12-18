import { useEffect, useRef, useState } from "react";
import { unionBox } from "../lib/geom";
import { planIndexX, type IndexXSetup } from "../lib/indexXPlan";
import { selectedItems, useStore } from "../lib/store";
import { fmtLenU, MM_PER_IN } from "../lib/units";
import { Num, Toggle } from "./fields";
import "./tumblerFit.css";

const blank = -1;
const defaults = {
  count: blank, pitch: blank, passes: 2, length: blank, slice: blank, overlap: 0, field: blank,
  availableTravel: blank, settleMs: 0, stepsPerMm: blank,
};

export function IndexXDialog({ open, onClose, onCylinder }: { open: boolean; onClose: () => void; onCylinder: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const machine = useStore((s) => s.machine);
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const units = useStore((s) => s.units);
  const distance = (value: number) => fmtLenU(value, units, 3);
  const stepsFactor = units === "in" ? MM_PER_IN : 1;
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

  const updating = (key: keyof typeof defaults, value: number) => {
    setValues((previous) => ({ ...previous, [key]: value }));
    setPositionIndex(0);
  };
  const numeric = (key: keyof typeof defaults) => values[key] === blank ? NaN : values[key];
  const field = values.field === blank ? (axis === "x" ? machine?.bedW : machine?.bedH) ?? NaN : numeric("field");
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

  const numberField = (key: keyof typeof defaults, label: string, unit?: string, placeholder?: string) => (
    <Num label={label} unit={unit} value={values[key]} min={0} blank={blank} spin={false} placeholder={placeholder}
      onChange={(value) => updating(key, value)} />
  );
  const copyArtworkLength = () => {
    const bounds = unionBox(selectedItems());
    if (!bounds) return;
    const length = axis === "x" ? bounds.maxX - bounds.minX : bounds.maxY - bounds.minY;
    if (length > 0) updating("length", length);
  };

  return (
    <dialog ref={dialog} className="modal tumbler-fit indexx-plan" aria-labelledby="indexx-plan-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header>
        <h2 id="indexx-plan-title">IndexX Table</h2>
        <button type="button" className="icon-btn" aria-label="Close IndexX Table" onClick={onClose}>×</button>
      </header>
      <div className="tumbler-fit-body">
        <div className="tumbler-fit-fields">
          <label className="field"><span className="field-label">Job mode</span>
            <select value={mode} onChange={(event) => { setMode(event.target.value as IndexXSetup["mode"]); setPositionIndex(0); }}>
              <option value="repeat">Repeat marking</option>
              <option value="shuttle">Shuttle batches</option>
              <option value="split">Split a long engraving</option>
            </select>
          </label>
          <label className="field"><span className="field-label">Table axis</span>
            <select value={axis} onChange={(event) => { setAxis(event.target.value === "y" ? "y" : "x"); setPositionIndex(0); }}>
              <option value="x">X</option>
              <option value="y">Y</option>
            </select>
          </label>
          {numberField("availableTravel", "Available travel from first stop", "mm")}
          {mode === "split" ? <>
            {numberField("length", "Artwork length along table", "mm")}
            <button type="button" className="btn small" disabled={selection.length === 0 || doc.items.length === 0} onClick={copyArtworkLength}>Use selected artwork length</button>
            {numberField("field", "Usable galvo field along table", "mm", Number.isFinite(field) ? distance(field) : undefined)}
            {numberField("slice", "Slice size", "mm")}
            {numberField("overlap", "Overlap", "mm")}
          </> : <>
            {numberField("count", "Fixture positions per pass")}
            {numberField("pitch", "Center-to-center spacing", "mm")}
            {mode === "shuttle" && numberField("passes", "Shuttle passes")}
          </>}
          {numberField("settleMs", "Pause after move", "ms")}
          <Num label="Steps per unit (optional)" unit={`steps/${units}`} min={0} spin={false} blank={blank}
            value={values.stepsPerMm === blank ? blank : values.stepsPerMm * stepsFactor}
            onChange={(value) => updating("stepsPerMm", value === blank ? blank : value / stepsFactor)} />
          <Toggle label="Reverse direction" value={reverse} onChange={setReverse} />
          <Toggle label="Return to start after last pass" value={returnToStart} onChange={setReturnToStart} />
        </div>
        <div className="tumbler-fit-results indexx-results">
          <p>{mode === "repeat" ? "Mark each fixture once, with a table move between fixtures." : mode === "shuttle" ? "Alternate directions. Reload the fixture at the end of each pass before marking again." : "Mark a long design in overlapping stationary slices, advancing the table between them."}</p>
          {plan && stop ? <>
            <svg className="tumbler-fit-preview indexx-track" viewBox="0 0 340 72" role="img" aria-label={`Travel preview, stop ${currentIndex + 1} at ${distance(stop.position)}`}>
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
              <dt>{mode === "split" ? "Artwork span" : "Pass / fixture"}</dt><dd>{stop.slice ? `${distance(stop.slice.from)} - ${distance(stop.slice.to)}` : `${stop.pass} / ${stop.station}`}</dd>
              <dt>Stop position</dt><dd>{distance(stop.position)}</dd>
              {steps > 0 && Number.isSafeInteger(stepsAtStop) && <><dt>Estimated steps from first stop</dt><dd>{stepsAtStop.toLocaleString()}</dd></>}
              <dt>Pause before marking this stop</dt><dd>{stop.settleMs} ms</dd>
              <dt>Required travel</dt><dd>{distance(plan.travel)}</dd>
              <dt>Final position</dt><dd>{distance(plan.finalPosition)}</dd>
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
        <p className="muted-text">Planning preview. LightBurn handles live table movement and engraving.</p>
        <button type="button" className="btn small" onClick={onCylinder}>Cylinder Correction</button>
      </footer>
    </dialog>
  );
}
