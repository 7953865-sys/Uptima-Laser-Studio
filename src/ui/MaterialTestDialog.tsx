// Tools ▸ Material Test…: choose what changes down the rows and across the
// columns, the ranges, and the cell layout; labels are engraved with the grid.
import { useState } from "react";
import { setState, useStore } from "../lib/store";
import { materialTestGrid } from "../lib/actions";
import { axisValues, defaultAxis, fmtValue, PARAM_INFO, planTest, type Axis, type TestParam, type TestSpec } from "../lib/materialTest";
import type { LayerMode } from "../lib/types";
import { Num, Segmented, Select, Toggle, useSpeedUnit } from "./fields";
import { fmtSizeU } from "../lib/units";

let remembered: TestSpec | null = null;

function AxisFields({ title, axis, onChange, exclude, galvo }: { title: string; axis: Axis; onChange: (a: Axis) => void; exclude: TestParam; galvo: boolean }) {
  const info = PARAM_INFO[axis.param];
  const su = useSpeedUnit();
  const params = (Object.keys(PARAM_INFO) as TestParam[]).filter((p) => p !== exclude && (p !== "frequency" || galvo));
  const unit = info.unit === "mm" ? "mm" : info.unit === "mm/s" ? "mm/s" : undefined;
  return (
    <div className="test-axis">
      <div className="mini-title">{title}</div>
      <Select<TestParam> label="Setting" value={axis.param} onChange={(p) => onChange(defaultAxis(p, galvo))} options={params.map((p) => [p, PARAM_INFO[p].label])} />
      <div className="grid3">
        <Num label="From" unit={unit} value={axis.from} min={0} step={info.integer ? 1 : undefined} onChange={(from) => onChange({ ...axis, from })} />
        <Num label="To" unit={unit} value={axis.to} min={0} step={info.integer ? 1 : undefined} onChange={(to) => onChange({ ...axis, to })} />
        <Num label="Steps" value={axis.count} min={1} max={20} step={1} onChange={(count) => onChange({ ...axis, count: Math.round(count) })} />
      </div>
      <div className="muted-text">{axisValues(axis).map((v) => fmtValue(axis.param, v, su)).join(" · ")}{info.unit === "mm/s" ? ` ${su}` : info.unit && !["%", "×"].includes(info.unit) ? ` ${info.unit}` : ""}</div>
    </div>
  );
}

export function MaterialTestDialog() {
  const open = useStore((s) => s.materialTestOpen);
  const su = useSpeedUnit();
  const units = useStore((s) => s.units);
  const machine = useStore((s) => s.machine);
  const galvo = machine?.motion === "galvo";
  const [spec, setSpec] = useState<TestSpec>(
    () =>
      remembered ?? {
        rows: defaultAxis("speed", galvo),
        cols: defaultAxis("power", galvo),
        mode: "fill",
        base: { speed: galvo ? 1000 : 100, power: 50, interval: galvo ? 0.03 : 0.1, passes: 1, frequency: 30 },
        cell: galvo ? 8 : 10,
        gap: galvo ? 3 : 4,
        x: 30,
        y: 30,
        labels: true,
        labelSize: galvo ? 2 : 3,
      },
  );
  if (!open) return null;
  const set = (p: Partial<TestSpec>) => setSpec((o) => (remembered = { ...o, ...p }));
  const close = () => setState({ materialTestOpen: false });
  const plan = planTest(spec, su);
  const varied = new Set([spec.rows.param, spec.cols.param]);
  const fits = !machine || (spec.x + plan.width <= machine.bedW && spec.y + plan.height <= machine.bedH);
  const b = spec.base;
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal test-dialog">
        <header>
          <h2>Material Test</h2>
          <span className="muted-text">{plan.cells.length} squares, each on its own layer · labels engraved</span>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="test-body">
          <div className="grid2">
            <AxisFields title="Down the rows" axis={spec.rows} exclude={spec.cols.param} galvo={galvo} onChange={(rows) => set({ rows })} />
            <AxisFields title="Across the columns" axis={spec.cols} exclude={spec.rows.param} galvo={galvo} onChange={(cols) => set({ cols })} />
          </div>
          <div className="mini-title">Everything else</div>
          <Segmented<LayerMode> value={spec.mode} onChange={(mode) => set({ mode })} options={[["fill", "Engrave (fill)"], ["line", "Cut / score (line)"]]} />
          <div className="grid3">
            {!varied.has("speed") && <Num label="Speed" unit="mm/s" value={b.speed} min={0.1} onChange={(speed) => set({ base: { ...b, speed } })} />}
            {!varied.has("power") && <Num label="Power" unit="%" value={b.power} min={0} max={100} onChange={(power) => set({ base: { ...b, power } })} />}
            {!varied.has("interval") && spec.mode === "fill" && <Num label="Interval" unit="mm" value={b.interval} min={0.001} step={0.01} onChange={(interval) => set({ base: { ...b, interval } })} />}
            {!varied.has("passes") && <Num label="Passes" value={b.passes} min={1} max={50} step={1} onChange={(v) => set({ base: { ...b, passes: Math.round(v) } })} />}
            {galvo && !varied.has("frequency") && <Num label="Frequency" unit="kHz" value={b.frequency} min={1} onChange={(frequency) => set({ base: { ...b, frequency } })} />}
          </div>
          <div className="mini-title">Layout</div>
          <div className="grid3">
            <Num label="Square" unit="mm" value={spec.cell} min={1} step={1} onChange={(cell) => set({ cell })} />
            <Num label="Gap" unit="mm" value={spec.gap} min={0} step={1} onChange={(gap) => set({ gap })} />
            <Num label="Label height" unit="mm" value={spec.labelSize} min={1} step={0.5} onChange={(labelSize) => set({ labelSize })} />
            <Num label="Left" unit="mm" value={spec.x} min={0} step={5} onChange={(x) => set({ x })} hint="Where the grid's top-left square goes; labels sit above and to the left" />
            <Num label="Top" unit="mm" value={spec.y} min={0} step={5} onChange={(y) => set({ y })} />
          </div>
          <Toggle label="Engrave labels" value={spec.labels} onChange={(labels) => set({ labels })} hint="Row and column values, on a separate “Test labels” layer you can adjust" />
          <div className={fits ? "muted-text" : "warning"}>
            Grid {fmtSizeU(plan.width, plan.height, units, units === "in" ? 2 : 0)}{!fits ? " — runs off the work area; move it or use fewer / smaller squares" : ""}.
          </div>
        </div>
        <footer>
          <span className="muted-text">Tip: Cut selected graphics lets you re-run one square.</span>
          <span className="spacer" />
          <button className="btn" onClick={close}>Cancel</button>
          <button className="btn primary" onClick={async () => { close(); await materialTestGrid(spec); }}>Add test grid</button>
        </footer>
      </div>
    </div>
  );
}
