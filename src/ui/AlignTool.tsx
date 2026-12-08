// The Align tool (the user, 2026-12-08): one place to line a laser up, in order —
//   1. the camera's photo with the bed (nothing for a camera that straightens its own photo; the X1's bed targets;
//      a camera over the bed or a phone photo from nine burned squares, CameraAlign.tsx),
//   2. on a galvo, the 81-point lens test (GalvoCalibrate.tsx),
//   3. on a gantry whose camera is true to the bed, the laser's own Offset X / Y and Scale X / Y from nine squares
//      burned on a letter sheet of black scratch paper laid landscape near the middle of the bed (camSquares.ts).
// After that the Job pane's Take Photo lays the material under the design.
import { useState } from "react";
import { getState, setState, toast, useStore } from "../lib/store";
import { capsFor, galvoCard, linkCaps } from "../lib/caps";
import { findSquares, laserCorrection, squareLayout } from "../lib/camSquares";
import { addAlignSquares, removeAlignSquares } from "../lib/alignSquares";
import { photoMapping, takePhoto } from "../lib/cameraRuntime";
import { saveMachine } from "../lib/machineSettings";
import { fmtLenU } from "../lib/units";
import { t } from "../lib/i18n";
import { Toggle } from "./fields";
import { GalvoCalibrate } from "./GalvoCalibrate";
import { DEFAULT_GALVO } from "./MachineDialog";
import type { Machine } from "../lib/types";

type Measured = NonNullable<ReturnType<typeof laserCorrection>>;

/** What kind of camera a laser has, for aligning. */
function cameraKind(m: Machine, hasCalib: boolean): "field" | "x1" | "other" | "none" {
  const c = capsFor(m).camera;
  return c === "field" ? "field" : c === "head" ? "x1" : m.camera || hasCalib ? "other" : "none";
}

/** The Align tool opens for a laser with a camera, or a galvo (its lens test). */
export const canAlign = (m: Machine | null | undefined, hasCalib: boolean) => !!m && (cameraKind(m, hasCalib) !== "none" || galvoCard(m));

export function AlignTool() {
  const open = useStore((s) => s.alignToolOpen);
  const m = useStore((s) => s.machine);
  const calib = useStore((s) => (s.machine ? s.cameraCalibs[s.machine.id] : undefined));
  const tools = useStore((s) => s.connected && linkCaps(s).tools);
  const connected = useStore((s) => s.connected);
  const units = useStore((s) => s.units);
  const [lensOpen, setLensOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [res, setRes] = useState<Measured | null>(null);
  const [removeSquares, setRemoveSquares] = useState(true);
  if (!open || !m) return null;
  const close = () => { setState({ alignToolOpen: false }); setRes(null); setErr(""); };
  const cam = cameraKind(m, !!calib);
  const lens = galvoCard(m);
  const laserStep = m.motion === "gantry" && (cam === "field" || cam === "x1");
  const camDone = cam === "field" || (cam === "x1" ? !!calib?.x1 : !!calib);
  const d = units === "in" ? 4 : 2;
  const len = (mm: number) => fmtLenU(mm, units, d);
  // the camera's own photo needs the laser's network connection; a camera over the bed doesn't
  const canSnap = cam === "other" ? camDone : tools;

  const measure = async () => {
    setBusy(true);
    setErr("");
    setRes(null);
    try {
      await takePhoto();
      const pm = photoMapping();
      if (!pm) throw new Error(t("No photo came from the camera."));
      const L = squareLayout(m.bedW, m.bedH);
      const found = findSquares(pm.frame, L, pm.toPx);
      if ("error" in found) throw new Error(found.error);
      const r = laserCorrection(m, L.centres, found.centres.map(pm.toBed));
      if (!r) throw new Error(t("The squares couldn't be measured. Take the photo again."));
      setRes(r);
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (!res) return;
    const mm = getState().machine!;
    saveMachine({ ...mm, offsetX: res.offsetX, offsetY: res.offsetY, scaleXPct: res.scaleXPct, scaleYPct: res.scaleYPct });
    if (removeSquares) removeAlignSquares();
    toast(t("Laser aligned: the burn now lands where it's drawn (±{acc})", { acc: len(res.rmsMm) }));
    setRes(null);
  };

  const step = (n: number, title: string, done: boolean) => (
    <h3 className="align-step">{done ? "✓" : `${n}.`} {title}</h3>
  );
  let n = 0;

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal align-tool">
        <header>
          <h2>{t("Align {name}", { name: m.name })}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="align-body">
          {cam !== "none" && (
            <section>
              {step(++n, t("Camera photo"), camDone)}
              {cam === "field" ? (
                <p className="muted-text">{t("The laser's camera straightens its own photo, so it's already true to the bed.")}</p>
              ) : cam === "x1" ? (
                <>
                  <p className="muted-text">{camDone ? t("Lined up with the X1's bed targets. Do it again if photos look off.") : t("Line the camera up with the X1's own bed targets (once, about 2 minutes, nothing burned).")}</p>
                  <button className="btn small" onClick={() => setState({ cameraAlignOpen: true })}>{camDone ? t("Line up again…") : t("Line up the camera…")}</button>
                </>
              ) : (
                <>
                  <p className="muted-text">
                    {camDone
                      ? t("Aligned to ±{acc}. The camera is lined up with where the laser burns.", { acc: len(calib!.rmsMm) })
                      : t("Burn nine squares on a letter sheet of black scratch paper and PiLight lines the camera (or a photo of the bed) up with them.")}
                  </p>
                  <button className="btn small" onClick={() => setState({ cameraAlignOpen: true })}>{camDone ? t("Align again…") : t("Align the camera…")}</button>
                </>
              )}
            </section>
          )}
          {lens && (
            <section>
              {step(++n, t("Lens correction (81 points)"), !!m.galvo?.correction)}
              <p className="muted-text">{m.galvo?.correction ? t("The lens is corrected across the field. Run the test again after changing the lens.") : t("Burn a 9 × 9 grid of dots on PiLight's printed sheet and photograph it: PiLight corrects the lens across the whole field, its size and position included.")}</p>
              <button className="btn small" onClick={() => setLensOpen(true)}>{m.galvo?.correction ? t("Run the lens test again…") : t("Run the lens test…")}</button>
            </section>
          )}
          {laserStep && (
            <section>
              {step(++n, t("Laser offset and scale"), false)}
              <p className="muted-text">{t("Lay a letter sheet (8.5 × 11 in) of black scratch paper landscape, close to the middle of the bed. Add the squares, engrave only that layer (change its power and speed first if they don't suit your laser), then take the photo.")}</p>
              <div className="row">
                <button className="btn small" onClick={() => { addAlignSquares(m); toast(t("Added 9 alignment squares on their own layer: Start the job to engrave them.")); }}>{t("Add the squares")}</button>
                <button className="btn small primary" disabled={busy || !camDone || !canSnap} onClick={measure} title={canSnap ? "" : t("Connect to the laser over the network first.")}>
                  {busy ? <><span className="spinner" />{t("Taking photo…")}</> : t("Take photo and measure")}
                </button>
              </div>
              {res && (
                <div className="align-result">
                  <table>
                    <thead><tr><th /><th>{t("Now")}</th><th>{t("Measured")}</th></tr></thead>
                    <tbody>
                      <tr><td>{t("Offset X")}</td><td>{len(m.offsetX ?? 0)}</td><td><b>{len(res.offsetX)}</b></td></tr>
                      <tr><td>{t("Offset Y")}</td><td>{len(m.offsetY ?? 0)}</td><td><b>{len(res.offsetY)}</b></td></tr>
                      <tr><td>{t("Scale X")}</td><td>{(m.scaleXPct ?? 0).toFixed(2)} %</td><td><b>{res.scaleXPct.toFixed(2)} %</b></td></tr>
                      <tr><td>{t("Scale Y")}</td><td>{(m.scaleYPct ?? 0).toFixed(2)} %</td><td><b>{res.scaleYPct.toFixed(2)} %</b></td></tr>
                    </tbody>
                  </table>
                  <div className={res.maxMm < 0.5 ? "muted-text" : "warning"}>
                    {t("The squares agree to ±{acc} (worst {worst}).", { acc: len(res.rmsMm), worst: len(res.maxMm) })}
                    {res.maxMm >= 0.5 && " " + t("That's more than usual: check the sheet lay flat and the photo was sharp, then measure again.")}
                  </div>
                  {Math.abs(res.turnDeg) >= 0.2 && <div className="warning">{t("The burn is turned {deg}° from the camera's photo. PiLight can't correct a turn: check the camera and the laser's axes are square.", { deg: res.turnDeg.toFixed(2) })}</div>}
                  <Toggle label={t("Remove the alignment squares from the design")} value={removeSquares} onChange={setRemoveSquares} />
                  <div className="row"><span className="spacer" /><button className="btn go" onClick={save}>{t("Save to the laser")}</button></div>
                </div>
              )}
            </section>
          )}
          {m.motion === "gantry" && cam === "other" && (
            <p className="muted-text">{t("A camera over the bed is lined up with where the laser burns, so it can't measure the laser's own offset and scale. For those, burn a square, measure it with a ruler and set Scale X / Y in Laser Settings.")}</p>
          )}
          {!connected && laserStep && <p className="muted-text">{t("Connect to the laser to burn the squares and take the photo.")}</p>}
          {err && <div className="warning">⚠ {err}</div>}
        </div>
        <footer>
          <span className="spacer" />
          <button className="btn" onClick={close}>{t("Done")}</button>
        </footer>
      </div>
      {lensOpen && (
        <GalvoCalibrate
          m={m}
          onClose={() => setLensOpen(false)}
          onSave={(correction) => {
            const mm = getState().machine!;
            saveMachine({ ...mm, galvo: { ...DEFAULT_GALVO, ...mm.galvo, correction } });
            setLensOpen(false);
            toast(t("Lens correction saved."));
          }}
        />
      )}
    </div>
  );
}
