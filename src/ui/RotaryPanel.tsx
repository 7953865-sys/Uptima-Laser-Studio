import { rotaryTest } from "../lib/actions";
import { openCalibrate } from "./CalibrateDialog";
import { rotarySteps, rotaryStepsPatch } from "../lib/rotarySteps";
import { ask } from "@tauri-apps/plugin-dialog";
import { newAttachment, removeAttachment, renameAttachment, setRotary, pickAttachment } from "../lib/rotaries";
import { useStore } from "../lib/store";
import { fmtLenU } from "../lib/units";
import type { Rotary } from "../lib/types";
import { Num, PopSelect, Section, Segmented, Toggle } from "./fields";
import { t } from "../lib/i18n";

export function RotaryPanel() {
  const m = useStore((s) => s.machine)!;
  const units = useStore((s) => s.units);
  const connected = useStore((s) => s.connected);
  const r = m.rotary;
  // galvo cards turn the motor by steps, strip by strip; gantries move the Y port or an A axis
  const galvo = m.motion === "galvo";
  const set = (p: Partial<Rotary>) => setRotary(p);
  const rotaries = useStore((s) => s.rotaries);
  const att = rotaries.find((a) => a.id === r.attachment);
  const surfacePerTurn = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
  const perTurn = galvo ? rotarySteps(r) : r.axis === "y" ? rotarySteps(r) / Math.max(r.yStepsPerMm, 1e-9) : 360;
  const k = perTurn / Math.max(surfacePerTurn, 1e-9);
  const circ = Math.PI * r.objectDiameter;
  return (
    <Section title={t("Rotary")} right={<Toggle label={t("On")} value={r.enabled} onChange={(enabled) => set({ enabled })} />}>
      {!r.enabled ? (
        <div className="muted-text">{t("Engrave cylindrical objects — tumblers, glasses, rolling pins. Turn on when the rotary attachment is fitted.")}</div>
      ) : (
        <>
          <div className="rotary-pick">
            <PopSelect
              label={t("Rotary attachment")}
              value={att ? att.id : ""}
              hint={t("Steps per rotation and roller size belong to the rotary: pick the one on this laser, and its settings come with it")}
              options={[
                { value: "", label: t("Not saved as a rotary"), detail: t("this laser's own settings") },
                ...[...rotaries].sort((a, b) => a.name.localeCompare(b.name)).map((a) => ({ value: a.id, label: a.name })),
              ]}
              onChange={pickAttachment}
            />
            <button className="btn small icon-only" aria-label={t("New Rotary")} title={t("Save these settings as a new rotary, to pick on any laser")}
              onClick={() => newAttachment(t("Rotary {n}", { n: rotaries.length + 1 }))}>
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M8 3v10M3 8h10" /></svg>
            </button>
            <button className="btn small icon-only" disabled={!att} aria-label={t("Remove Rotary…")} title={t("Remove Rotary…: take this rotary off your list")}
              onClick={async () => {
                if (!att) return;
                const sure = await ask(t("Remove the rotary “{name}” from your list?\n\nLasers that use it keep its settings as their own.", { name: att.name }),
                  { title: t("Remove rotary"), kind: "warning", okLabel: t("Remove"), cancelLabel: t("Cancel") });
                if (sure) removeAttachment(att.id);
              }}>
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M3 8h10" /></svg>
            </button>
          </div>
          {att && (
            <label className="rotary-name">
              <span className="field-label">{t("Name")}</span>
              <input value={att.name} onChange={(e) => renameAttachment(att.id, e.target.value)} onBlur={(e) => { if (!e.target.value.trim()) renameAttachment(att.id, t("Rotary")); }} />
            </label>
          )}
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
                <Num label={r.kind === "chuck" ? t("Chuck steps per rotation") : t("Roller steps per rotation")} value={rotarySteps(r)} min={1} step={100} onChange={(v) => set(rotaryStepsPatch(r, v))} hint={t("Motor steps for one turn of the roller/chuck, incl. microstepping and gearing (from the rotary's manual)")} />
                <Num label={t("Split size")} unit="mm" value={r.stripWidth ?? 5} min={0.5} step={1} onChange={(stripWidth) => set({ stripWidth })} hint={t("The design is burned in slices this tall across the middle of the field, turning the object between them. Smaller follows the curve more closely.")} />
              </>
            )}
            {!galvo && r.axis === "y" && (
              <>
                <Num label={r.kind === "chuck" ? t("Chuck steps per rotation") : t("Roller steps per rotation")} value={rotarySteps(r)} min={1} step={100} onChange={(v) => set(rotaryStepsPatch(r, v))} hint={t("Motor steps for one turn of the roller/chuck, incl. microstepping and gearing (from the rotary's manual)")} />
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
          <div className="row">
            <button className="btn small" disabled={!connected} onClick={() => openCalibrate("rotary")} title={connected ? undefined : t("Connect to the laser first")}>
              {t("Calibrate the Scale…")}
            </button>
            <span className="muted-text">{t("Burn a square round the object and measure it")}</span>
          </div>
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
