import { rotaryTest } from "../lib/actions";
import { patchMachine } from "../lib/machineSettings";
import { useStore } from "../lib/store";
import { fmtLenU } from "../lib/units";
import type { Rotary } from "../lib/types";
import { Num, Section, Segmented, Toggle } from "./fields";

export function RotaryPanel() {
  const m = useStore((s) => s.machine)!;
  const units = useStore((s) => s.units);
  const connected = useStore((s) => s.connected);
  const r = m.rotary;
  const set = (p: Partial<Rotary>) => patchMachine({ rotary: { ...r, ...p } });
  const surfacePerTurn = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
  const perTurn = r.axis === "y" ? r.stepsPerRotation / Math.max(r.yStepsPerMm, 1e-9) : 360;
  const k = perTurn / Math.max(surfacePerTurn, 1e-9);
  const circ = Math.PI * r.objectDiameter;
  return (
    <Section title="Rotary" right={<Toggle label="On" value={r.enabled} onChange={(enabled) => set({ enabled })} />}>
      {!r.enabled ? (
        <div className="muted-text">Engrave round things — tumblers, glasses, rolling pins. Turn on when the rotary attachment is fitted.</div>
      ) : (
        <>
          <div className="grid2">
            <div>
              <span className="field-label">Type</span>
              <Segmented<Rotary["kind"]> value={r.kind} onChange={(kind) => set({ kind })} options={[["roller", "Roller"], ["chuck", "Chuck"]]} />
            </div>
            <div>
              <span className="field-label">Connected to</span>
              <Segmented<Rotary["axis"]> value={r.axis} onChange={(axis) => set({ axis })} options={[["y", "Y port"], ["a", "A axis"]]} />
            </div>
            <Num label="Object diameter" unit="mm" value={r.objectDiameter} min={1} step={1} onChange={(objectDiameter) => set({ objectDiameter })} hint="Measure where you'll engrave — tapered tumblers differ top to bottom" />
            <Num label="Object circumference" unit="mm" value={circ} min={Math.PI} step={1} onChange={(c) => set({ objectDiameter: c / Math.PI })} hint="Or wrap a tape or a strip of paper round it where you'll engrave — the diameter follows" />
            {r.kind === "roller" && <Num label="Roller diameter" unit="mm" value={r.rollerDiameter} min={1} step={0.5} onChange={(rollerDiameter) => set({ rollerDiameter })} hint="The driven roller the object rests on" />}
            {r.axis === "y" && (
              <>
                <Num label="Steps per rotation" value={r.stepsPerRotation} min={1} step={100} onChange={(stepsPerRotation) => set({ stepsPerRotation })} hint="Motor steps for one turn of the roller/chuck, incl. microstepping and gearing (from the rotary's manual)" />
                <Num label="Y steps per mm" value={r.yStepsPerMm} min={1} step={1} onChange={(yStepsPerMm) => set({ yStepsPerMm })} hint="Your controller's Y setting ($101 on GRBL) — leave it as it is for flat work" />
              </>
            )}
          </div>
          <Toggle label="Reverse direction" value={r.reverse} onChange={(reverse) => set({ reverse })} hint="Tick if the design comes out mirrored top-to-bottom" />
          <div className="row">
            <button className="btn small" disabled={!connected} onClick={rotaryTest} title={connected ? "Turn the object once round, then back to where it started. Mark the object first: the mark should come right round to where it began." : "Connect to the laser first"}>
              Test rotation
            </button>
            <span className="muted-text">One full turn, then back</span>
          </div>
          <div className="muted-text">
            Fits {fmtLenU(circ, units, units === "in" ? 2 : 1)} of design height once round · 1 {units} on the surface = {(r.axis === "y" ? k : units === "in" ? k * 25.4 : k).toFixed(4)} {r.axis === "y" ? `${units} of Y travel` : "°"}.
            {r.kind === "roller" ? " With rollers only the roller size sets the scale; the object size sets how much fits." : ""}
          </div>
          <div className="muted-text">
            Design flat as usual — the design's height wraps round the object. Feeds are adjusted so the layer speeds are the speed on the surface. Frame first to check the start line.
          </div>
        </>
      )}
    </Section>
  );
}
