import { useState } from "react";
import { rotaryTest } from "../lib/actions";
import { patchMachine } from "../lib/machineSettings";
import { useStore } from "../lib/store";
import { fmtLenU } from "../lib/units";
import type { Rotary } from "../lib/types";
import { Num, Section, Segmented, Toggle } from "./fields";
import { t } from "../lib/i18n";

export function RotaryPanel() {
  const m = useStore((s) => s.machine)!;
  const units = useStore((s) => s.units);
  const connected = useStore((s) => s.connected);
  const r = m.rotary;
  // galvo cards turn the motor by steps, strip by strip; gantries move the Y port or an A axis
  const galvo = m.motion === "galvo";
  const set = (p: Partial<Rotary>) => patchMachine({ rotary: { ...r, ...p } });
  const surfacePerTurn = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
  const perTurn = galvo ? r.stepsPerRotation : r.axis === "y" ? r.stepsPerRotation / Math.max(r.yStepsPerMm, 1e-9) : 360;
  const k = perTurn / Math.max(surfacePerTurn, 1e-9);
  const circ = Math.PI * r.objectDiameter;
  // scale check: what was asked for round the object, and what burned
  const [asked, setAsked] = useState(0);
  const [burned, setBurned] = useState(0);
  const [fixed, setFixed] = useState("");
  // the sizes were measured, so the motor's steps per turn (its gearing) is what's off; an A axis has no steps
  // here, so a roller's size takes the correction there
  const fixWhat = galvo || r.axis === "y" ? "steps" : r.kind === "roller" ? "roller" : null;
  const ratio = asked > 0 && burned > 0 ? burned / asked : 0;
  const misread = ratio > 0 && (ratio < 0.5 || ratio > 2);
  const fixScale = () => {
    if (!ratio || misread) return;
    if (fixWhat === "roller") {
      const d = Math.round(r.rollerDiameter * ratio * 100) / 100;
      set({ rollerDiameter: d });
      setFixed(t("Roller diameter {old} → {new} mm.", { old: String(r.rollerDiameter), new: String(d) }));
    } else if (fixWhat === "steps") {
      const st = Math.round(r.stepsPerRotation / ratio);
      set({ stepsPerRotation: st });
      setFixed(t("Steps per rotation {old} → {new}.", { old: String(r.stepsPerRotation), new: String(st) }));
    }
    setAsked(0);
    setBurned(0);
  };
  return (
    <Section title={t("Rotary")} right={<Toggle label={t("On")} value={r.enabled} onChange={(enabled) => set({ enabled })} />}>
      {!r.enabled ? (
        <div className="muted-text">{t("Engrave cylindrical objects — tumblers, glasses, rolling pins. Turn on when the rotary attachment is fitted.")}</div>
      ) : (
        <>
          <div className="grid2">
            <div>
              <span className="field-label">{t("Type")}</span>
              <Segmented<Rotary["kind"]> value={r.kind} onChange={(kind) => set({ kind })} options={[["roller", t("Roller")], ["chuck", t("Chuck")]]} />
            </div>
            {!galvo && (
              <div>
                <span className="field-label">{t("Connected to")}</span>
                <Segmented<Rotary["axis"]> value={r.axis} onChange={(axis) => set({ axis })} options={[["y", t("Y port")], ["a", t("A axis")]]} />
              </div>
            )}
            <Num label={t("Object diameter")} unit="mm" value={r.objectDiameter} min={1} step={1} onChange={(objectDiameter) => set({ objectDiameter })} hint={t("Measure where you'll engrave — tapered tumblers differ top to bottom")} />
            <Num label={t("Object circumference")} unit="mm" value={circ} min={Math.PI} step={1} onChange={(c) => set({ objectDiameter: c / Math.PI })} hint={t("Or wrap a tape or a strip of paper round it where you'll engrave — the diameter follows")} />
            {r.kind === "roller" && <Num label={t("Roller diameter")} unit="mm" value={r.rollerDiameter} min={1} step={0.5} onChange={(rollerDiameter) => set({ rollerDiameter })} hint={t("The driven roller the object rests on")} />}
            {galvo && (
              <div>
                <span className="field-label">{t("The object lies")}</span>
                <Segmented<"lr" | "fb"> value={r.frontToBack ? "fb" : "lr"} onChange={(v) => set({ frontToBack: v === "fb" })} options={[["lr", t("Left to right")], ["fb", t("Front to back")]]} />
              </div>
            )}
            {galvo && (
              <>
                <Num label={t("Steps per rotation")} value={r.stepsPerRotation} min={1} step={100} onChange={(stepsPerRotation) => set({ stepsPerRotation })} hint={t("Motor steps for one turn of the roller/chuck, incl. microstepping and gearing (from the rotary's manual)")} />
                <Num label={t("Split size")} unit="mm" value={r.stripWidth ?? 5} min={0.5} step={1} onChange={(stripWidth) => set({ stripWidth })} hint={t("The design is burned in slices this tall across the middle of the field, turning the object between them. Smaller follows the curve more closely.")} />
              </>
            )}
            {!galvo && r.axis === "y" && (
              <>
                <Num label={t("Steps per rotation")} value={r.stepsPerRotation} min={1} step={100} onChange={(stepsPerRotation) => set({ stepsPerRotation })} hint={t("Motor steps for one turn of the roller/chuck, incl. microstepping and gearing (from the rotary's manual)")} />
                <Num label={t("Y steps per mm")} value={r.yStepsPerMm} min={1} step={1} onChange={(yStepsPerMm) => set({ yStepsPerMm })} hint={t("Your controller's Y setting ($101 on GRBL) — leave it as it is for flat work")} />
              </>
            )}
          </div>
          <Toggle label={t("Reverse direction")} value={r.reverse} onChange={(reverse) => set({ reverse })} hint={t("Tick if the design comes out mirrored top-to-bottom")} />
          <div className="row">
            <button className="btn small" disabled={!connected} onClick={rotaryTest} title={connected ? t("Turn the object once round, then back to where it started. Mark the object first: the mark should come right round to where it began.") : t("Connect to the laser first")}>
              {t("Test rotation")}
            </button>
            <span className="muted-text">{t("One full turn, then back")}</span>
          </div>
          {fixWhat && (
            <>
              <span className="field-label">{t("Check the scale")}</span>
              <div className="muted-text">{t("Burn something with a known height round the object, measure it, and PiLight corrects the scale.")}</div>
              <div className="grid2">
                <Num label={t("Height in the design")} unit="mm" value={asked} blank={0} placeholder={t("e.g. 50")} min={0} step={1} spin={false} onChange={(v) => { setAsked(v); setFixed(""); }} />
                <Num label={t("Height that burned")} unit="mm" value={burned} blank={0} placeholder={t("measured")} min={0} step={0.1} spin={false} onChange={(v) => { setBurned(v); setFixed(""); }} />
              </div>
              <div className="row">
                <button className="btn small" disabled={!ratio || misread} onClick={fixScale}>{t("Correct the scale")}</button>
                <span className="muted-text">
                  {misread ? t("These are more than twice apart; measure again.") : fixed}
                </span>
              </div>
            </>
          )}
          <div className="muted-text">
            {t("Fits {len} of design height once round · 1 {units} on the surface = {k} {travel}.", {
              len: fmtLenU(circ, units, units === "in" ? 2 : 1),
              units,
              k: (galvo ? (units === "in" ? k * 25.4 : k) : r.axis === "y" ? k : units === "in" ? k * 25.4 : k).toFixed(galvo ? 1 : 4),
              travel: galvo ? t("motor steps") : r.axis === "y" ? t("{units} of Y travel", { units }) : "°",
            })}
            {r.kind === "roller" ? " " + t("With rollers only the roller size sets the scale; the object size sets how much fits.") : ""}
          </div>
        </>
      )}
    </Section>
  );
}
