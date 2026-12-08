// Galvo field calibration (Laser Settings ▸ Advanced ▸ Calibrate…): print PiLight's sheet, burn a grid
// of dots on it, measure one edge with a ruler, drop in a phone photo; PiLight fits the field and
// corrects it in software. The printed targets let it take the phone's angle and lens out first.
// Rust does the reading and fitting (`crates/core/src/galvo_cal.rs`); see `src/lib/galvoCal.ts`.
import { useEffect, useMemo, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { stopLaser } from "../lib/actions";
import { takeDrops } from "../lib/dropTarget";
import { calBasis, calDoc, defaultPaper, PAPERS, uncalibrated, type CalCard, type CalFit, type CalPhoto, type Paper, type RulerLengths } from "../lib/galvoCal";
import { getState, makeLayer, useStore } from "../lib/store";
import type { FieldCorrection, Machine } from "../lib/types";
import { fmtLen } from "../lib/units";
import { Num, Segmented } from "./fields";

// remembered while PiLight runs
let lastBurn = { power: 20, speed: 500 };
let lastTop = 0;
let lastLeft = 0;
let lastPaper: Paper = defaultPaper();
/** how the burn gets measured: a photo and one ruler length, a flatbed scan, or six ruler lengths alone */
type Method = "photo" | "scan" | "ruler";
let lastMethod: Method = "photo";
let lastRuler: RulerLengths = { top: 0, right: 0, bottom: 0, left: 0, down: 0, up: 0 };
let lastDpi = 0;

type Step = "burn" | "measure";

/** The 81-point lens test: a dialog of its own (Laser Settings), or `embedded` in the Calibrate dialog's Galvo tab. */
export function GalvoCalibrate({ m, onSave, onClose, embedded }: { m: Machine; onSave: (c: FieldCorrection) => void; onClose: () => void; embedded?: boolean }) {
  const [step, setStep] = useState<Step>("burn");
  const [paper, setPaperState] = useState<Paper>(lastPaper);
  const setPaper = (p: Paper) => setPaperState((lastPaper = p));
  const [card, setCard] = useState<CalCard | null>(null);
  useEffect(() => {
    api.galvoCalCard(m, paper).then(setCard).catch(() => {});
  }, [m.bedW, m.bedH, paper]);
  const steps =
    step === "burn" ? (
      <BurnStep m={m} card={card} paper={paper} setPaper={setPaper} next={() => setStep("measure")} />
    ) : (
      <MeasureStep m={m} card={card} paper={paper} setPaper={setPaper} back={() => setStep("burn")} onSave={onSave} />
    );
  if (embedded)
    return (
      <div className="galvo-cal embedded">
        <div className="galvo-cal-stepname">{step === "burn" ? "Step 1 of 2: print and burn" : "Step 2 of 2: measure and photograph"}</div>
        {steps}
      </div>
    );
  return createPortal(
    <div className="modal-back" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="modal galvo-cal">
        <header>
          <h2>Calibrate the Field</h2>
          <span className="muted-text">{step === "burn" ? "Step 1 of 2: print and burn" : "Step 2 of 2: measure and photograph"}</span>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </header>
        {steps}
      </div>
    </div>,
    document.body,
  );
}

/** The printed sheet with the burn in its box; with `ruler`, the one edge to measure. */
function SheetPicture({ card, ruler, left, six }: { card: CalCard | null; ruler?: boolean; left?: boolean; six?: boolean }) {
  if (!card) return <div className="galvo-cal-pic" />;
  const { n, hx, hy } = card.layout;
  const half = Math.max(hx, hy) + 18; // the box, roughly
  const ring = half + 12;
  const W = 2 * ring + 12;
  const c = W / 2;
  const sx = (2 * hx) / (n - 1);
  const sy = (2 * hy) / (n - 1);
  const at = (i: number, j: number) => [c - hx + i * sx, c - hy + j * sy];
  const shapes = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const [x, y] = at(i, j);
      const corner = (i === 0 || i === n - 1) && (j === 0 || j === n - 1);
      shapes.push(
        corner ? (
          <g key={`${i}-${j}`}>
            <rect x={x - 4} y={y - 0.6} width={8} height={1.2} />
            <rect x={x - 0.6} y={y - 4} width={1.2} height={8} />
          </g>
        ) : (
          <circle key={`${i}-${j}`} cx={x} cy={y} r={1.1} />
        ),
      );
    }
  const targets = [];
  const per = 13;
  for (let k = 0; k < per - 1; k++) {
    const t = -ring + (2 * ring * k) / (per - 1);
    targets.push([c + t, c - ring], [c + ring, c + t], [c - t, c + ring], [c - ring, c - t]);
  }
  const [x0, y0] = at(0, 0);
  const [x1] = at(n - 1, 0);
  return (
    <svg className="galvo-cal-pic" viewBox={`0 0 ${W} ${W}`}>
      <rect className="card" x={1} y={1} width={W - 2} height={W - 2} rx={2} />
      <g className="printed">
        {targets.map(([x, y], k) => <circle key={k} cx={x} cy={y} r={3} />)}
      </g>
      <rect className="box" x={c - half} y={c - half} width={2 * half} height={2 * half} />
      <g className="burn">
        {shapes}
        <rect x={c - hx + 0.5 * sx - 1.6} y={c - hy + 0.25 * sy - 1.6} width={3.2} height={3.2} />
      </g>
      {six && (
        <g className="ruler">
          {([[x0, y0, x1, y0], [x1, y0, x1, c + hy], [x1, c + hy, x0, c + hy], [x0, c + hy, x0, y0], [x0, y0, x1, c + hy], [x0, c + hy, x1, y0]] as const).map(([a, b, d, e], k) => (
            <line key={k} x1={a} y1={b} x2={d} y2={e} markerStart="url(#gc-a)" markerEnd="url(#gc-a)" />
          ))}
        </g>
      )}
      {ruler && !six && (
        <g className="ruler">
          <line x1={x0} y1={y0 - 8} x2={x1} y2={y0 - 8} markerStart="url(#gc-a)" markerEnd="url(#gc-a)" />
          <text x={(x0 + x1) / 2} y={y0 - 10}>{left ? "Top" : "Measure this"}</text>
          {left && (
            <>
              <line x1={x0 - 8} y1={y0} x2={x0 - 8} y2={c + hy} markerStart="url(#gc-a)" markerEnd="url(#gc-a)" />
              <text x={x0 - 10} y={c} transform={`rotate(-90 ${x0 - 10} ${c})`}>Left</text>
            </>
          )}
        </g>
      )}
      <defs>
        <marker id="gc-a" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0,0 L6,3 L0,6 z" className="ruler-head" />
        </marker>
      </defs>
    </svg>
  );
}

function BurnStep({ m, card, paper, setPaper, next }: { m: Machine; card: CalCard | null; paper: Paper; setPaper: (p: Paper) => void; next: () => void }) {
  const [v, setV] = useState(lastBurn);
  const set = (p: Partial<typeof v>) => setV((o) => (lastBurn = { ...o, ...p }));
  const connected = useStore((st) => st.connected);
  const id = useStore((st) => st.machine?.id);
  const running = useStore((st) => !!st.progress?.running);
  const units = useStore((st) => st.units);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [framing, setFraming] = useState(false);
  const [showPower, setShowPower] = useState(false);
  const ready = connected && id === m.id;
  const raw = uncalibrated(m);
  const act = async (what: string, f: () => Promise<void>) => {
    setErr("");
    setBusy(what);
    try {
      await f();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy("");
    }
  };
  const burn = () =>
    act("burn", async () => {
      if (!card) return;
      const layer = makeLayer(0, { name: "Calibration", powerMax: v.power, speed: v.speed, airAssist: false });
      await api.sendXtoolV2Job(getState().session, calDoc(card, layer), raw, 0);
    });
  // galvo frames loop until stopped: one button for both
  const frame = () =>
    framing
      ? act("stop", async () => { await stopLaser(); setFraming(false); })
      : act("frame", async () => { if (card) { await api.frameXtoolV2(getState().session, card.outline, raw, 0); setFraming(true); } });
  const print = () => act("print", async () => { await api.galvoCalSheet(paper); });
  const covered = card ? fmtLen(2 * Math.max(card.layout.hx, card.layout.hy), units) : "";
  return (
    <>
      <div className="galvo-cal-body">
        <SheetPicture card={card} />
        <div className="galvo-cal-text">
          <p>PiLight burns a grid of dots onto a sheet you print, then reads a photo of it to see how the laser really burns.</p>
          <ol>
            <li>
              <div className="row">
                <Segmented<Paper> value={paper} onChange={setPaper} options={PAPERS} />
                <button className="btn small" disabled={busy === "print"} onClick={print}>Print the Sheet…</button>
              </div>
              Print it at 100 % (“Actual Size”), not “Fit to Page”.
            </li>
            <li>
              Lay the sheet flat under the lens. To burn on black scratch paper, lay a piece of it inside the gray box (tape it
              down), leaving the black dots around it uncovered. Focus, press Frame and move the sheet until the frame sits
              inside the box, then Stop Frame.
            </li>
            <li>Press Burn. Don't move the sheet until it's done.</li>
          </ol>
          {card?.short && (
            <p className="muted-text">This paper covers the middle {covered} of the field. A bigger sheet (A3 or Tabloid) calibrates more of it.</p>
          )}
          {showPower ? (
            <div className="grid2">
              <Num label="Power" unit="%" value={v.power} min={1} max={100} step={1} onChange={(power) => set({ power })} />
              <Num label="Speed" unit="mm/s" value={v.speed} min={1} step={50} onChange={(speed) => set({ speed })} />
            </div>
          ) : (
            <button className="link-btn" onClick={() => setShowPower(true)}>Dots too faint or burned through? Change power ({v.power} %) and speed</button>
          )}
          {!ready && <p className="galvo-cal-warn">Connect to this laser first (Laser panel), then come back here.</p>}
          {err && <p className="galvo-cal-warn">{err}</p>}
        </div>
      </div>
      <footer>
        <button className="btn" disabled={!ready || !!busy || (running && !framing) || !card} onClick={frame}>{framing ? "Stop Frame" : "Frame"}</button>
        {running && !framing && <button className="btn" onClick={() => stopLaser()}>Stop</button>}
        <button className="btn" disabled={!ready || !!busy || framing || running || !card} onClick={burn}>
          {running && !framing ? "Burning…" : "Burn"}
        </button>
        <span style={{ flex: 1 }} />
        <button className="btn primary" onClick={next}>Next ›</button>
      </footer>
    </>
  );
}

function MeasureStep({ m, card, paper, setPaper, back, onSave }: { m: Machine; card: CalCard | null; paper: Paper; setPaper: (p: Paper) => void; back: () => void; onSave: (c: FieldCorrection) => void }) {
  const [top, setTopState] = useState(lastTop);
  const setTop = (v: number) => setTopState((lastTop = v));
  const [left, setLeftState] = useState(lastLeft);
  const setLeft = (v: number) => setLeftState((lastLeft = v));
  // a flatbed scan instead of a photo: true to size, so no ruler (DPI 0: the file's own)
  const [method, setMethodState] = useState(lastMethod);
  const setMethod = (v: Method) => setMethodState((lastMethod = v));
  const scan = method === "scan";
  const byRuler = method === "ruler";
  const [lengths, setLengthsState] = useState(lastRuler);
  const setLength = (k: keyof RulerLengths, v: number) => setLengthsState((o) => (lastRuler = { ...o, [k]: v }));
  const [dpi, setDpiState] = useState(lastDpi);
  const setDpi = (v: number) => setDpiState((lastDpi = v));
  const [path, setPath] = useState("");
  const [photo, setPhoto] = useState<CalPhoto | null>(null);
  const [reading, setReading] = useState(false);
  const [err, setErr] = useState("");
  const [fit, setFit] = useState<CalFit | null>(null);
  const [fitErr, setFitErr] = useState("");
  const units = useStore((s) => s.units);

  const readPhoto = async (path: string) => {
    setErr("");
    setReading(true);
    setPhoto(null);
    setPath(path);
    try {
      const p = await api.galvoCalPhoto(path, m, paper, scan, dpi > 0 ? dpi : null);
      // the sheet was printed on another paper size: the rest goes by that one
      if (p.paper) setPaper(p.paper);
      setPhoto(p);
    } catch (e) {
      setErr(String(e));
    } finally {
      setReading(false);
    }
  };
  // drops go to the latest readPhoto (the paper chosen now, not when this step opened)
  const readLatest = useRef(readPhoto);
  readLatest.current = readPhoto;
  useEffect(() => takeDrops((paths) => paths[0] && readLatest.current(paths[0])), []);
  // scan or photo, or another DPI: read the same file again
  useEffect(() => { if (path && !byRuler) readPhoto(path); }, [scan, dpi]);
  const choose = async () => {
    const f = await openFile({ multiple: false, filters: [{ name: "Photo", extensions: ["jpg", "jpeg", "png", "heic", "heif", "webp", "tif", "tiff"] }] });
    if (typeof f === "string") readPhoto(f);
  };

  useEffect(() => {
    setFit(null);
    setFitErr("");
    if (byRuler) {
      if (Object.values(lengths).every((v) => v > 1)) api.galvoCalRuler(m, paper, lengths).then(setFit, (e) => setFitErr(String(e)));
      return;
    }
    if (!photo || !(photo.read.scan || top > 1)) return;
    // a photo without the printed sheet needs the left edge too
    if (!photo.read.sheet && !(left > 1)) return;
    api.galvoCalFit(m, photo.paper ?? paper, photo.read, top, photo.read.sheet ? null : left).then(setFit, (e) => setFitErr(String(e)));
  }, [photo, top, left, byRuler, lengths, paper]);

  // how far each dot landed from where it should, for coloring it on the photo
  const errAt = useMemo(() => {
    const e = new Map<string, number>();
    for (const p of fit?.points ?? []) e.set(`${p.i},${p.j}`, Math.hypot(p.landed[0] - p.asked[0], p.landed[1] - p.asked[1]));
    return e;
  }, [fit]);
  const k = photo ? photo.previewW / photo.read.width : 1;
  const c = fit?.correction;
  const pct = (v: number) => `${Math.abs(v) < 0.05 ? "0" : Math.abs(v).toFixed(1)} %`;
  const save = () => {
    if (!c) return;
    onSave({ ...c, on: true, date: new Date().toISOString().slice(0, 10), basis: calBasis(m) });
  };
  const expected = card ? fmtLen(2 * card.layout.hx, units) : "";
  const noSheet = !byRuler && !!photo && !photo.read.sheet;
  const tall = card ? fmtLen(2 * card.layout.hy, units) : "";
  const diag = card ? fmtLen(2 * Math.hypot(card.layout.hx, card.layout.hy), units) : "";
  const about = (v: string) => (v ? `about ${v.replace(/ (mm|in)$/, "")}` : undefined);
  const scanned = !byRuler && (scan || !!photo?.read.scan);

  return (
    <>
      <div className="galvo-cal-body">
        <div className="galvo-cal-left">
          {byRuler ? (
            <SheetPicture card={card} six />
          ) : photo ? (
            <div className="galvo-cal-photo">
              <img src={photo.preview} width={photo.previewW} height={photo.previewH} alt="" />
              <svg viewBox={`0 0 ${photo.previewW} ${photo.previewH}`}>
                {photo.read.dots.map((d) => {
                  const e = errAt.get(`${d.i},${d.j}`);
                  const cls = e == null ? "seen" : e < 0.3 ? "good" : e < 1 ? "fair" : "far";
                  return <circle key={`${d.i}-${d.j}`} className={cls} cx={d.x * k} cy={d.y * k} r={Math.max(4, photo.previewW / 150)} />;
                })}
              </svg>
            </div>
          ) : (
            <div className="galvo-cal-drop" onClick={choose}>
              {reading ? <span>Reading the photo…</span> : (
                <>
                  <strong>Drop the photo here</strong>
                  <span>or click to choose it</span>
                </>
              )}
            </div>
          )}
          {photo && !byRuler && (
            <div className="row">
              <span className="muted-text" style={{ flex: 1 }}>
                Found {photo.read.dots.length} of {photo.read.dots.length + photo.read.missing.length} dots.
              </span>
              <button className="btn small" onClick={choose}>Another Photo…</button>
            </div>
          )}
          {photo?.paper && !byRuler && (
            <p className="galvo-cal-note">
              This is the {PAPERS.find(([v]) => v === photo.paper)?.[1]} sheet, so PiLight switched the paper size to it.
            </p>
          )}
          {err && !byRuler && <p className="galvo-cal-warn">{err}</p>}
        </div>
        <div className="galvo-cal-text">
          <Segmented<Method> value={method} onChange={setMethod} options={[
            ["photo", "Photo", "A phone photo of the sheet, and the top edge measured with a ruler"],
            ["scan", "Flatbed scan", "A scanner keeps the sheet true to size: no ruler, and no phone angle"],
            ["ruler", "Ruler only", "No photo or scanner: six lengths between the crosses, measured with a ruler"],
          ]} />
          {!byRuler && <SheetPicture card={card} ruler={!scanned} left={noSheet} />}
          {byRuler ? (
            <>
              <p>
                With a steel ruler, measure between the four crosses, middle to middle: the four edges (about {expected} across
                and {tall} down) and both diagonals (about {diag}). The top-left cross is the one with the small square beside it.
              </p>
              <div className="grid2">
                {([["top", "Top edge", expected], ["bottom", "Bottom edge", expected], ["left", "Left edge", tall], ["right", "Right edge", tall],
                  ["down", "Top-left to bottom-right", diag], ["up", "Bottom-left to top-right", diag]] as const).map(([k, label, want]) => (
                  <Num key={k} label={label} unit="mm" value={lengths[k]} min={0} step={0.1} blank={0} placeholder={about(want)} onChange={(v) => setLength(k, v)} />
                ))}
              </div>
              <p className="galvo-cal-note">
                A ruler sees only the crosses, so this fixes the field's size and squareness but not a bulge between them. For
                that, use a photo or a scan.
              </p>
            </>
          ) : scanned ? (
            <>
              <p>
                Lay the sheet face down on a flatbed scanner and scan the whole burn (300 or 600 DPI is plenty). A scan is
                true to size, so there's nothing to measure.
              </p>
              <div className="grid2">
                <Num label="Resolution" unit="DPI" value={dpi} min={0} step={1} digits={0} blank={0} spin={false}
                  placeholder={photo?.dpi ? String(Math.round(photo.dpi)) : "from the file"} onChange={setDpi}
                  hint="The resolution the scan was made at; empty: the one the file says" />
              </div>
            </>
          ) : noSheet ? (
            <p>
              With a steel ruler, measure the top edge (top-left cross, the one with the small square beside it, to the
              top-right cross) and the left edge (top-left cross to bottom-left cross), middle to middle. Both should be
              close to {expected}.
            </p>
          ) : (
            <p>
              With a steel ruler, measure the top edge: from the middle of the top-left cross (the one with the small square
              beside it) to the middle of the top-right cross. It should be close to {expected}.
            </p>
          )}
          {!scanned && !byRuler && <div className="grid2">
            {/* 0 = not measured yet: an empty field with the length to expect */}
            <Num label="Top edge" unit="mm" value={top} min={0} step={0.1} blank={0} placeholder={about(expected)} onChange={setTop} />
            {noSheet && <Num label="Left edge" unit="mm" value={left} min={0} step={0.1} blank={0} placeholder={about(tall)} onChange={setLeft} />}
          </div>}
          {noSheet && !scanned && (
            <p className="galvo-cal-note">
              This photo has no printed sheet, so PiLight straightened it with the burned crosses. That works, but the
              phone's angle can look like the laser's own distortion: for the most exact result, burn on the printed sheet.
            </p>
          )}
          {!photo && !scanned && !byRuler && (
            <p className="muted-text">
              Then take a photo of the whole sheet, from above, in even light without shadows or glare. Standing back a little
              and using the phone's 2× lens gives a straighter picture. Send it to this computer (AirDrop, email…) and drop it in.
            </p>
          )}
          {fitErr && <p className="galvo-cal-warn">{fitErr}</p>}
          {c && (
            <div className="galvo-cal-result">
              <p>
                Without calibration the dots landed up to <b>{fmtLen(c.beforeMaxMm, units)}</b> from where they should
                (about {fmtLen(c.beforeRmsMm, units)} on average). With it, PiLight expects them within{" "}
                <b>{fmtLen(Math.max(c.afterMaxMm, 0.05), units)}</b>.
              </p>
              <p className="muted-text">
                The field burned {pct(c.scaleXPct)} too {c.scaleXPct >= 0 ? "wide" : "narrow"} and {pct(c.scaleYPct)} too{" "}
                {c.scaleYPct >= 0 ? "tall" : "short"}.{!byRuler && " On the photo: green dots were close, yellow up to 1 mm off, red further."}
              </p>
            </div>
          )}
        </div>
      </div>
      <footer>
        <button className="btn" onClick={back}>‹ Back</button>
        <span style={{ flex: 1 }} />
        <button className="btn primary" disabled={!c} onClick={save}>Save Calibration</button>
      </footer>
    </>
  );
}
