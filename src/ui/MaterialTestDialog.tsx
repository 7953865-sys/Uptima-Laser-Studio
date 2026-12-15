// Tools ▸ Material Test…: choose what changes down the rows and across the columns, the ranges, and the cell
// layout; labels are engraved with the grid. A picture on the left shows roughly how it will come out. The test is
// on a page of its own while the window is open, so Frame and Start burn it and closing leaves nothing in the
// design (lib/actions/materialTest.ts); Add to Project keeps a copy, one layer per square.
import { useEffect, useRef, useState } from "react";
import { getState, setState, switchPage, toast, useStore } from "../lib/store";
import { patchMachine } from "../lib/machineSettings";
import { addTestToProject, closeTestPage, frameJob, openTestPage, showTest, startJob, stopLaser, type TestPageRef, type TestPlace } from "../lib/actions";
import { axisValues, defaultAxis, fmtValue, labelWidth, PARAM_INFO, planTest, testName, testShades, withPreset, type Axis, type TestParam, type TestSpec } from "../lib/materialTest";
import { fmtTime } from "./LaserPanel";
import type { LayerMode } from "../lib/types";
import { Num, PopSelect, Segmented, Select, Toggle, useSpeedUnit } from "./fields";
import { fmtLenU, fmtSizeU } from "../lib/units";
import { workArea } from "../lib/workArea";
import { layerFieldsFor } from "../lib/pidev/layerFields";

// where the last test went (while PiLight is open)
let rememberedPlace: TestPlace = { at: "center" };
// the last test set up, one for galvo lasers and one for the rest (their speeds, sizes and labels differ)
const remembered: { galvo?: TestSpec; gantry?: TestSpec } = {};

/** A new test's starting values for this kind of laser. */
function freshSpec(galvo: boolean, hasPower: boolean): TestSpec {
  return {
    name: "Material test",
    rows: defaultAxis("speed", galvo),
    cols: defaultAxis(hasPower ? "power" : "frequency", galvo),
    mode: "fill",
    base: { speed: galvo ? 1000 : 100, power: 50, interval: galvo ? 0.03 : 0.1, passes: 1, frequency: 30 },
    cell: galvo ? 8 : 10,
    gap: galvo ? 3 : 4,
    x: 30,
    y: 30,
    labels: true,
    labelSize: galvo ? 2 : 3,
  };
}

/** the settings a test can vary on this laser (no Power on a fixed-power laser, Frequency only where it has one) */
const FIELD: Record<TestParam, string> = { speed: "speed", power: "power", interval: "interval", passes: "passes", frequency: "frequency" };

function AxisFields({ title, axis, onChange, exclude, galvo, shows }: { title: string; axis: Axis; onChange: (a: Axis) => void; exclude: TestParam; galvo: boolean; shows: (p: TestParam) => boolean }) {
  const info = PARAM_INFO[axis.param];
  const su = useSpeedUnit();
  const params = (Object.keys(PARAM_INFO) as TestParam[]).filter((p) => p !== exclude && shows(p));
  const unit = info.unit === "mm" ? "mm" : info.unit === "mm/s" ? "mm/s" : undefined;
  return (
    <div className="test-axis">
      <div className="mini-title">{title}</div>
      <Select<TestParam> label="Setting" value={axis.param} onChange={(p) => onChange(defaultAxis(p, galvo))} options={params.map((p) => [p, PARAM_INFO[p].label])} />
      <div className="grid3">
        <Num label="From" unit={unit} value={axis.from} min={0} step={info.integer ? 1 : undefined} onChange={(from) => onChange({ ...axis, from })} />
        <Num label="To" unit={unit} value={axis.to} min={0} step={info.integer ? 1 : undefined} onChange={(to) => onChange({ ...axis, to })} />
        <Num label="Count" value={axis.count} min={1} max={20} step={1} onChange={(count) => onChange({ ...axis, count: Math.round(count) })} />
      </div>
      {(() => {
        // one line whatever the count, so the dialog keeps its size (the user, 2026-12-08); all of them on hover
        const text = axisValues(axis).map((v) => fmtValue(axis.param, v, su)).join(" · ") + (info.unit === "mm/s" ? ` ${su}` : info.unit && !["%", "×"].includes(info.unit) ? ` ${info.unit}` : "");
        return <div className="muted-text test-values" title={text}>{text}</div>;
      })()}
    </div>
  );
}

/** The test as it might come out: the squares shaded by how much each one's settings put in (`testShades`), on a
 *  light "material", with the labels that will be engraved. Line tests show the squares' outlines. */
function TestPreview({ spec, plan }: { spec: TestSpec; plan: ReturnType<typeof planTest> }) {
  const shades = testShades(plan.cells, spec.mode);
  const h = spec.labelSize;
  // The frame comes from the grid alone (counts, square, gap, label height) with fixed room for the labels, never
  // from the labels' text: each value's label is a little wider or narrower, and holding a spinner made the picture
  // grow and shrink with it (the user, 2026-12-15). Labels longer than the room left for them just run into the margin.
  const lab = plan.labels.length > 0;
  const x0 = spec.x - (lab ? labelWidth("000.00", h) + h : 0), y0 = spec.y - (lab ? h * 3.8 : 0);
  const x1 = spec.x + plan.width + (lab ? Math.max(0, labelWidth("0000", h) - spec.cell) : 0), y1 = spec.y + plan.height;
  const pad = Math.max(spec.gap, spec.cell * 0.4, 2);
  const grey = (d: number) => { const v = Math.round(246 - d * 222); return `rgb(${v},${v - 1},${v - 3})`; };
  const line = spec.mode === "line";
  return (
    <div className="test-preview">
      <svg overflow="visible" viewBox={`${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`} preserveAspectRatio="xMidYMid meet">
        {plan.cells.map((c, i) =>
          line
            ? <rect key={i} x={c.x + spec.cell * 0.04} y={c.y + spec.cell * 0.04} width={spec.cell * 0.92} height={spec.cell * 0.92} fill="none" stroke={grey(shades[i])} strokeWidth={spec.cell * 0.08} />
            : <rect key={i} x={c.x} y={c.y} width={spec.cell} height={spec.cell} rx={spec.cell * 0.03} fill={grey(shades[i])} />,
        )}
        {plan.labels.map((l, i) => (
          <text key={i} x={l.x} y={l.y + h * 0.82} fontSize={h} fontWeight={700} fontFamily="Helvetica, Arial, sans-serif" fill="#3a3a3a">{l.text}</text>
        ))}
      </svg>
    </div>
  );
}

export function MaterialTestDialog() {
  const open = useStore((s) => s.materialTestOpen);
  const su = useSpeedUnit();
  const units = useStore((s) => s.units);
  const machine = useStore((s) => s.machine);
  const galvo = machine?.motion === "galvo";
  const fields = layerFieldsFor(machine);
  const shows = (p: TestParam) => fields.has(FIELD[p]);
  const kind = galvo ? "galvo" : "gantry";
  const hasPower = fields.has("power");
  const [spec, setSpec] = useState<TestSpec>(() => remembered[kind] ?? freshSpec(galvo, hasPower));
  // the dialog stays mounted: start from the laser chosen when it opens (at launch no laser has loaded yet)
  useEffect(() => { if (open) setSpec(remembered[kind] ?? freshSpec(galvo, hasPower)); }, [open, kind, hasPower]);
  const presets = machine?.testPresets ?? [];
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [place, setPlaceState] = useState<TestPlace>(rememberedPlace);
  const setPlace = (p: TestPlace) => setPlaceState((rememberedPlace = p));
  const page = useRef<TestPageRef | null>(null);
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => !!s.progress?.running && !s.framing);
  const framing = useStore((s) => s.framing);
  const timeNow = useStore((s) => (page.current && s.pageId === page.current.mine && s.outputFor === s.doc ? s.output?.stats.timeS : undefined));
  // the last estimate stays (greyed) while the next is worked out, so it doesn't flick to "…" on every step
  const lastTime = useRef<number | undefined>(undefined);
  if (timeNow !== undefined) lastTime.current = timeNow;
  const timeS = timeNow ?? lastTime.current;
  // the page of its own, while the window is open
  useEffect(() => {
    if (!open) return;
    page.current = openTestPage();
    return () => { closeTestPage(page.current); page.current = null; };
  }, [open]);
  // the test on it, again whenever it changes (a moment after the last change)
  useEffect(() => {
    if (!open || !page.current) return;
    const ref = page.current;
    const tm = setTimeout(() => showTest(ref, spec, place), 120);
    return () => clearTimeout(tm);
  }, [open, spec, place, su]);
  if (!open) return null;
  const set = (p: Partial<TestSpec>) => setSpec((o) => (remembered[kind] = { ...o, ...p }));
  const close = () => {
    if (getState().progress?.running && !getState().framing) return toast("The test is burning. Stop it first, then close.", "info");
    if (getState().framing) stopLaser().catch(() => {});
    setState({ materialTestOpen: false });
  };
  /** Frame and Start burn the page in front: make sure it's the test's */
  const onPage = () => { if (page.current && getState().pageId !== page.current.mine) switchPage(page.current.mine); };
  const addToProject = async () => {
    const ref = page.current;
    page.current = null; // the page goes here, not again when the window closes
    setState({ materialTestOpen: false });
    await addTestToProject(ref, spec, place);
  };
  const plan = planTest(spec, su);
  const varied = new Set([spec.rows.param, spec.cols.param]);
  // what burns, labels included, has to fit (the squares alone can fit while the labels run off)
  const area = workArea(machine);
  const fitsArea = !machine || (plan.fullWidth <= area.w && plan.fullHeight <= area.h);
  // at a position, the test (labels included, up and right from its lower-left corner) must also stay on the work area
  const runsOff = !!machine && fitsArea && place.at === "position" && (place.x + plan.fullWidth > area.w + 1e-6 || place.y + plan.fullHeight > area.h + 1e-6);
  const fits = fitsArea && !runsOff;
  const pos = place.at === "position" ? place : { x: Math.max(0, (area.w - plan.fullWidth) / 2), y: Math.max(0, (area.h - plan.fullHeight) / 2) };
  const b = spec.base;
  const name = testName(spec);
  const current = presets.find((p) => testName(p).toLowerCase() === name.toLowerCase());
  const savePreset = () => {
    patchMachine({ testPresets: withPreset(presets, spec) });
    toast(`${current ? "Updated" : "Saved"} the preset “${name}” for ${machine?.name ?? "this laser"}.`);
  };
  const deletePreset = () => {
    if (!confirmDelete) return setConfirmDelete(true);
    patchMachine({ testPresets: presets.filter((p) => p !== current) });
    setConfirmDelete(false);
    toast(`Deleted the preset “${name}”.`);
  };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal test-dialog">
        <header>
          <h2>Material Test</h2>
          <span className="muted-text">Burns straight from here: nothing is added to your design</span>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="test-split">
        <div className="test-side">
          <TestPreview spec={spec} plan={plan} />
          <div className="test-facts">
            <div><em>Squares</em><b>{plan.cells.length}</b></div>
            <div><em>Estimated time</em><b className={timeNow === undefined ? "stale" : undefined}>{timeS !== undefined ? fmtTime(timeS) : "…"}</b></div>
            <div><em>Size</em><b>{fmtSizeU(spec.labels ? plan.fullWidth : plan.width, spec.labels ? plan.fullHeight : plan.height, units, units === "in" ? 2 : 0)}</b></div>
          </div>
          <div className="muted-text test-note">Shading is a guide from each square's settings, darker for more energy. Your material decides the real result.</div>
          <div className="mini-title">Place it</div>
          <Segmented<"center" | "position">
            value={place.at}
            onChange={(at) => setPlace(at === "center" ? { at } : { at, x: Math.round(pos.x), y: Math.round(pos.y) })}
            options={[["center", "Middle of the work area"], ["position", "At position", "Choose where the test's lower-left corner goes"]]}
          />
          {place.at === "position" && (
            <div className="grid2">
              <Num label="X" unit="mm" value={place.x} min={0} max={area.w} step={1} onChange={(x) => setPlace({ ...place, x: Math.min(area.w, Math.max(0, x)) })} />
              <Num label="Y" unit="mm" value={place.y} min={0} max={area.h} step={1} onChange={(y) => setPlace({ ...place, y: Math.min(area.h, Math.max(0, y)) })} />
            </div>
          )}
          {place.at === "position" && <div className="muted-text test-note">The test's lower-left corner, from the lower-left corner of the work area, as on the rulers.</div>}
        </div>
        <div className="test-body">
          <div className="test-name-row">
            <label className="field test-name">
              <span className="field-label">Name</span>
              <input value={spec.name ?? ""} placeholder="Material test" onChange={(e) => { setConfirmDelete(false); set({ name: e.target.value }); }} />
            </label>
            {presets.length > 0 && (
              <div className="test-preset">
                <PopSelect
                  label="Preset"
                  value={current ? testName(current) : ""}
                  placeholder="Choose a preset…"
                  options={presets.map((p) => ({ value: testName(p), label: testName(p), detail: `${PARAM_INFO[p.rows.param].label.toLowerCase()} × ${PARAM_INFO[p.cols.param].label.toLowerCase()}` }))}
                  onChange={(v) => {
                    const p = presets.find((x) => testName(x) === v);
                    setConfirmDelete(false);
                    if (p) set({ ...p, x: spec.x, y: spec.y });
                  }}
                />
              </div>
            )}
            <button className="btn" disabled={!machine} onClick={savePreset} title={`Keep these test settings under “${name}” for ${machine?.name ?? "this laser"}`}>
              {current ? "Update Preset" : "Save as Preset"}
            </button>
            {current && (
              <button className={`btn${confirmDelete ? " danger" : ""}`} onClick={deletePreset} onBlur={() => setConfirmDelete(false)} title="Remove this preset from this laser">
                {confirmDelete ? "Really Delete?" : "Delete Preset"}
              </button>
            )}
          </div>
          <div className="grid2">
            <AxisFields title="Down the rows" axis={spec.rows} exclude={spec.cols.param} galvo={galvo} shows={shows} onChange={(rows) => set({ rows })} />
            <AxisFields title="Across the columns" axis={spec.cols} exclude={spec.rows.param} galvo={galvo} shows={shows} onChange={(cols) => set({ cols })} />
          </div>
          <div className="mini-title">Everything else</div>
          <Segmented<LayerMode> value={spec.mode} onChange={(mode) => set({ mode })} options={[["line", "Line"], ["fill", "Fill"]]} />
          <div className="grid3">
            {!varied.has("speed") && <Num label="Speed" unit="mm/s" value={b.speed} min={0.1} onChange={(speed) => set({ base: { ...b, speed } })} />}
            {!varied.has("power") && <Num label="Power" unit="%" value={b.power} min={0} max={100} onChange={(power) => set({ base: { ...b, power } })} />}
            {!varied.has("interval") && spec.mode === "fill" && <Num label="Interval" unit="mm" value={b.interval} min={0.001} step={0.01} onChange={(interval) => set({ base: { ...b, interval } })} />}
            {!varied.has("passes") && <Num label="Passes" value={b.passes} min={1} max={50} step={1} onChange={(v) => set({ base: { ...b, passes: Math.round(v) } })} />}
            {fields.has("frequency") && !varied.has("frequency") && <Num label="Frequency" unit="kHz" value={b.frequency} min={1} onChange={(frequency) => set({ base: { ...b, frequency } })} />}
          </div>
          <div className="mini-title">Layout</div>
          <div className="grid3">
            <Num label="Square" unit="mm" value={spec.cell} min={1} step={1} onChange={(cell) => set({ cell })} />
            <Num label="Gap" unit="mm" value={spec.gap} min={0} step={1} onChange={(gap) => set({ gap })} />
            <Num label="Label height" unit="mm" value={spec.labelSize} min={1} step={0.5} onChange={(labelSize) => set({ labelSize })} />
          </div>
          <Toggle label="Engrave labels" value={spec.labels} onChange={(labels) => set({ labels })} hint="The row and column values, burned with the test" />
          {/* the same box either way, two lines tall, so the dialog (centered) doesn't move when the warning comes and goes */}
          <div className={`test-size ${fits ? "muted-text" : "warning"}`}>
            {spec.labels
              ? <>Test {fmtSizeU(plan.fullWidth, plan.fullHeight, units, units === "in" ? 2 : 0)} with labels (squares {fmtSizeU(plan.width, plan.height, units, units === "in" ? 2 : 0)})</>
              : <>Test {fmtSizeU(plan.width, plan.height, units, units === "in" ? 2 : 0)}</>}
            {fits ? (place.at === "position" ? `, its lower-left corner at X ${fmtLenU(place.x, units, units === "in" ? 2 : 0)}, Y ${fmtLenU(place.y, units, units === "in" ? 2 : 0)}` : ", in the middle of the work area") : runsOff ? ` — at this position it runs off the work area (${fmtSizeU(area.w, area.h, units, units === "in" ? 2 : 0)}); move it down or left` : machine ? ` — bigger than the work area (${fmtSizeU(area.w, area.h, units, units === "in" ? 2 : 0)}); use fewer or smaller squares${spec.labels ? " or smaller labels" : ""}` : ""}.
          </div>
        </div>
        </div>
        <footer>
          <button className="btn" disabled={!fits || running} onClick={addToProject} title="Put the test in your design instead, one layer per square, to move or change it before burning">Add to Project</button>
          <span className="spacer" />
          <button className="btn" onClick={close} disabled={running}>Close</button>
          <button className="btn" disabled={!fits || !connected || running} title={!connected ? "Connect to the laser first" : "Trace round the test, so you can see where it will burn"} onClick={() => { onPage(); frameJob(); }}>{framing ? "Framing…" : "Frame"}</button>
          {running
            ? <button className="btn danger" onClick={() => stopLaser()}>Stop</button>
            : <button className="btn primary" disabled={!fits || !connected} title={!fits ? (runsOff ? "The test runs off the work area at this position" : "The test is bigger than the work area") : !connected ? "Connect to the laser first" : "Burn the test now"} onClick={() => { onPage(); startJob(); }}>Start</button>}
        </footer>
      </div>
    </div>
  );
}
