// Tools ▸ Material Test…: choose what changes down the rows and across the
// columns, the ranges, and the cell layout; labels are engraved with the grid.
import { useEffect, useState } from "react";
import { setState, toast, useStore } from "../lib/store";
import { patchMachine } from "../lib/machineSettings";
import { materialTestGrid } from "../lib/actions";
import { axisValues, defaultAxis, fmtValue, PARAM_INFO, planTest, testName, withPreset, type Axis, type TestParam, type TestSpec } from "../lib/materialTest";
import type { LayerMode } from "../lib/types";
import { Num, PopSelect, Segmented, Select, Toggle, useSpeedUnit } from "./fields";
import { fmtSizeU } from "../lib/units";
import { layerFieldsFor } from "../lib/pidev/layerFields";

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
  if (!open) return null;
  const set = (p: Partial<TestSpec>) => setSpec((o) => (remembered[kind] = { ...o, ...p }));
  const close = () => setState({ materialTestOpen: false });
  const plan = planTest(spec, su);
  const varied = new Set([spec.rows.param, spec.cols.param]);
  // what burns, labels included, has to fit (the squares alone can fit while the labels run off)
  const fits = !machine || (plan.fullWidth <= machine.bedW && plan.fullHeight <= machine.bedH);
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
          <span className="muted-text">{plan.cells.length} squares, each on its own layer · labels engraved</span>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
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
          <Toggle label="Engrave labels" value={spec.labels} onChange={(labels) => set({ labels })} hint={`Row and column values, on a layer of their own (“${testName(spec)} labels”) you can adjust`} />
          {/* the same box either way, two lines tall, so the dialog (centered) doesn't move when the warning comes and goes */}
          <div className={`test-size ${fits ? "muted-text" : "warning"}`}>
            {spec.labels
              ? <>Test {fmtSizeU(plan.fullWidth, plan.fullHeight, units, units === "in" ? 2 : 0)} with labels (squares {fmtSizeU(plan.width, plan.height, units, units === "in" ? 2 : 0)})</>
              : <>Test {fmtSizeU(plan.width, plan.height, units, units === "in" ? 2 : 0)}</>}
            {fits ? ", placed in the middle of the work area" : machine ? ` — bigger than the work area (${fmtSizeU(machine.bedW, machine.bedH, units, units === "in" ? 2 : 0)}); use fewer or smaller squares${spec.labels ? " or smaller labels" : ""}` : ""}.
          </div>
        </div>
        <footer>
          <span className="spacer" />
          <button className="btn" onClick={close}>Cancel</button>
          <button className="btn primary" disabled={!fits} title={fits ? undefined : "The test is bigger than the work area"} onClick={async () => { close(); await materialTestGrid(spec); }}>Add test grid</button>
        </footer>
      </div>
    </div>
  );
}
