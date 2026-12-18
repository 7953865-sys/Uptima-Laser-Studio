import { useEffect, useRef, useState } from "react";
import { scaleAbout, unionBox } from "../lib/geom";
import { selectedItems, updateItems, useStore } from "../lib/store";
import { artworkOnTumbler, tumblerBand, tumblerFit } from "../lib/tumblerFit";
import { fmtLenU, fmtSizeU, fromDisplay, toDisplay, type Units } from "../lib/units";
import { rotaryArea } from "../lib/workArea";
import "./tumblerFit.css";

type Measurement = "diameter" | "length";

export function TumblerFitDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const units = useStore((s) => s.units);
  const rotary = useStore((s) => rotaryArea(s.machine));
  useStore((s) => s.doc);
  useStore((s) => s.selection);
  const items = selectedItems();
  const bounds = open ? unionBox(items) : null;
  const [measurements, setMeasurements] = useState({ diameter: "", length: "", units });
  const [sweep, setSweep] = useState("90");
  const mm = (field: Measurement) => fromDisplay(Number(measurements[field]), "mm", measurements.units);
  const shown = (field: Measurement, unit: Units) => {
    if (!measurements[field] || unit === measurements.units) return measurements[field];
    return String(Number(toDisplay(mm(field), "mm", unit).toPrecision(10)));
  };
  const setMeasure = (field: Measurement, value: string) => setMeasurements({
    diameter: shown("diameter", units), length: shown("length", units), units, [field]: value,
  });
  const band = tumblerBand(mm("diameter"), mm("length"), Number(sweep));
  const art = bounds ? artworkOnTumbler({ width: bounds.maxX - bounds.minX, height: bounds.maxY - bounds.minY }, rotary) : null;
  const scale = band && art ? tumblerFit(band, art) : null;

  useEffect(() => {
    const el = dialog.current;
    if (open && el && !el.open) el.showModal();
    if (!open && el?.open) el.close();
  }, [open]);

  const shrink = () => {
    if (!bounds || scale === null || scale >= 1) return;
    const x = (bounds.minX + bounds.maxX) / 2;
    const y = (bounds.minY + bounds.maxY) / 2;
    updateItems(items.map((item) => item.id), (item) => scaleAbout(item, x, y, scale, scale));
  };

  return (
    <dialog className="modal tumbler-fit" ref={dialog} aria-labelledby="tumbler-fit-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header>
        <h2 id="tumbler-fit-title">Tumbler Fit</h2>
        <button type="button" className="icon-btn" aria-label="Close Tumbler Fit" onClick={onClose}>×</button>
      </header>
      <div className="tumbler-fit-body">
        <div className="tumbler-fit-fields">
          <label className="field"><span className="field-label">Outside diameter ({units})</span>
            <input type="number" min="0" step="any" value={shown("diameter", units)} onChange={(e) => setMeasure("diameter", e.target.value)} />
          </label>
          <label className="field"><span className="field-label">Usable length along tumbler ({units})</span>
            <input type="number" min="0" step="any" value={shown("length", units)} onChange={(e) => setMeasure("length", e.target.value)} />
          </label>
          <label className="field"><span className="field-label">Wrap angle (°)</span>
            <input type="number" min="0" max="360" step="any" value={sweep} onChange={(e) => setSweep(e.target.value)} />
          </label>
          <p>{rotary ? "Rotary canvas uses Y around the tumbler and X along it." : "Flat artwork uses X around the tumbler and Y along it."}</p>
        </div>
        <div className="tumbler-fit-results">
          {band ? <BandPreview band={band} art={scale === null ? null : art} over={scale !== null && scale < 1} /> : <div className="tumbler-fit-empty">Enter your measured diameter, usable length, and a wrap angle above 0° through 360°.</div>}
          <dl>
            {band && <><dt>Full circumference</dt><dd>{fmtLenU(band.circumference, units)}</dd>
              <dt>Available wrap × length</dt><dd>{fmtSizeU(band.wrap, band.axialLength, units, 3)}</dd></>}
            {art && <><dt>Selected wrap × length</dt><dd>{fmtSizeU(art.wrap, art.axialLength, units, 3)}</dd></>}
          </dl>
          <p aria-live="polite">{!art ? "Select artwork on the canvas to check its fit." : !band ? "Add tumbler measurements to compare your selection." : scale === null ? "The selection needs both a width and a height." : scale === 1 ? "The selected artwork fits within the band." : `The artwork needs to shrink to ${(scale * 100).toFixed(1)}% to fit the band.`}</p>
        </div>
      </div>
      <footer>
        <p className="muted-text">For physical engraving, export the artwork as SVG and use your verified LightBurn settings.</p>
        <button type="button" className="btn primary" disabled={scale === null || scale >= 1} onClick={shrink}>Shrink artwork to fit</button>
      </footer>
    </dialog>
  );
}

function BandPreview({ band, art, over }: {
  band: { wrap: number; axialLength: number };
  art: { wrap: number; axialLength: number } | null;
  over: boolean;
}) {
  const width = 300;
  const height = 176;
  const size = Math.min(276 / Math.max(band.wrap, art?.wrap ?? 0), 152 / Math.max(band.axialLength, art?.axialLength ?? 0));
  const rect = (w: number, h: number) => ({ x: (width - w) / 2, y: (height - h) / 2, width: w, height: h });
  return (
    <svg className="tumbler-fit-preview" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Unrolled tumbler band, with the selected artwork shown as a centered outline">
      <rect className="tumbler-fit-band" {...rect(band.wrap * size, band.axialLength * size)} />
      {art && <rect className={over ? "tumbler-fit-art over" : "tumbler-fit-art"} {...rect(art.wrap * size, art.axialLength * size)} />}
    </svg>
  );
}
