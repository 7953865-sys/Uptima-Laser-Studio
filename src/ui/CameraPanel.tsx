import { useEffect, useState } from "react";
import { capsFor, linkCaps } from "../lib/caps";
import { PHOTO, XTOOL_CAM, XTOOL_FIELD, closeCamera, isStill, refreshXtool, refreshXtoolField, saveCalibs, setLive, setNudge, sourceElement, startSavedCamera, updateOverlay } from "../lib/cameraRuntime";
import { setState, toast, useStore } from "../lib/store";
import { Num, Section, Toggle } from "./fields";
import { fmtLenU } from "../lib/units";
import { t } from "../lib/i18n";

export function CameraPanel() {
  const machine = useStore((s) => s.machine);
  const units = useStore((s) => s.units);
  const calibs = useStore((s) => s.cameraCalibs);
  const show = useStore((s) => s.cameraOverlay);
  const opacity = useStore((s) => s.cameraOpacity);
  const live = useStore((s) => s.cameraLive);
  useStore((s) => s.cameraFrameSeq);
  const [busy, setBusy] = useState(false);
  // lasers with a camera on the head (xTool X1 over the network)
  const headCamOk = useStore((s) => linkCaps(s).tools && capsFor(s.machine).camera === "head");
  // the F2 Ultra and kin: a factory-calibrated camera, nothing to align
  // …and the P3 (camera in the lid): the laser straightens the photo over the whole bed itself
  // (the laser says which it is when it connects; Rust picks the way to ask for the photo)
  const fieldCam = useStore((s) => capsFor(s.machine).camera === "field");
  const materialHeight = useStore((s) => s.materialHeight);
  // an X1 camera's overlay follows the material height
  useEffect(() => {
    if (calib?.x1) updateOverlay();
  }, [materialHeight]);
  const calib = machine ? calibs[machine.id] : undefined;
  // a camera to use: the driver's own (xTool factory cameras, the X1's), one the laser's settings say it has
  // (built-in or an add-on webcam), or one already set up for it; otherwise the panel is grayed out
  const hasCamera = !!machine && (capsFor(machine).camera !== "none" || !!machine.camera || !!calib);

  // when the machine changes, reconnect its saved camera
  useEffect(() => {
    setLive(false);
    if (calib && !isStill(calib.source)) startSavedCamera();
    return () => setLive(false);
  }, [machine?.id, !!calib]);

  const refresh = async () => {
    setBusy(true);
    try {
      if (fieldCam) {
        toast(await refreshXtoolField());
        return;
      }
      if (calib?.source === XTOOL_CAM) {
        setState({ cameraDevice: XTOOL_CAM });
        toast(await refreshXtool());
        return;
      }
      if (!sourceElement()) await startSavedCamera();
      if (!updateOverlay()) toast(calib?.source === PHOTO ? t("Load a new photo with Align… to refresh a photo overlay.") : t("The camera isn't available — is it plugged in?"), "error");
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title={t("Camera")} className={hasCamera ? "" : "pane-off"} right={hasCamera && <>
      {headCamOk && <button className="btn small" onClick={() => setState((s) => ({ headCam: { ...s.headCam, open: true } }))} title={t("Close-ups from the camera on the laser head")}>{t("Head camera…")}</button>}
      {!fieldCam && <button className="btn small" onClick={() => setState({ cameraAlignOpen: true })}>{calib ? t("Re-align…") : t("Align…")}</button>}
    </>}>
      {!hasCamera && (
        <div className="muted-text cam-none">
          {machine ? <>{t("{name} has no camera. If you've added one, turn on Camera in", { name: machine.name })} </> : t("Pick a laser to use its camera.")}
          {machine && <button className="link-btn" onClick={() => setState({ machineDraft: machine })}>{t("Laser Settings")}</button>}
        </div>
      )}
      <fieldset disabled={!hasCamera} className="pane-fieldset">
      {!calib && fieldCam ? (
        <>
          <div className="muted-text">{t("Show the material under your design with the laser's own camera. It's calibrated at the factory, so there's nothing to align.")}</div>
          <div className="row">
            <button className="btn small" disabled={busy} onClick={refresh}>{busy ? <><span className="spinner" />{t("Taking photo…")}</> : t("Take photo")}</button>
          </div>
        </>
      ) : !calib ? (
        <div className="muted-text">{t("Show the material on the bed under your design. Align a camera mounted above the laser (or use a photo of the bed) to get started.")}</div>
      ) : (
        <>
          <div className="cam-facts">
            <span>{calib.source === PHOTO ? "📷 " + t("Photo") : calib.source === XTOOL_CAM ? "📷 " + t("xTool X1 camera") : calib.source === XTOOL_FIELD ? "📷 " + t("The laser's camera (factory calibrated)") : `🎥 ${calib.label}`}</span>
            <span className={calib.maxMm < 1.2 ? "ok" : "warn"} title={t("Average {avg}, worst {worst}", { avg: fmtLenU(calib.rmsMm, units, units === "in" ? 4 : 2), worst: fmtLenU(calib.maxMm, units, units === "in" ? 4 : 2) })}>±{fmtLenU(calib.rmsMm, units, units === "in" ? 4 : 2)}</span>
            <span>{new Date(calib.created).toLocaleDateString()}</span>
          </div>
          <div className="row">
            <Toggle label={t("Show on canvas")} value={show} onChange={(v) => setState({ cameraOverlay: v })} />
            <span className="spacer" />
            <input type="range" min={0.15} max={1} step={0.05} value={opacity} title={t("Overlay opacity")} onChange={(e) => setState({ cameraOpacity: parseFloat(e.target.value) })} style={{ width: 90 }} />
          </div>
          <div className="cam-nudge" title={t("If engravings land a little off from the camera image, shift the image to match (+ = right / toward the front)")}>
            <Num label={t("Fine-tune X")} unit="mm" value={calib.nudgeX ?? 0} step={0.1} digits={1} onChange={(v) => setNudge(v, calib.nudgeY ?? 0)} />
            <Num label={t("Fine-tune Y")} unit="mm" value={calib.nudgeY ?? 0} step={0.1} digits={1} onChange={(v) => setNudge(calib.nudgeX ?? 0, v)} />
          </div>
          <div className="row">
            <button className="btn small" disabled={busy} onClick={refresh}>{busy ? <><span className="spinner" />{t("Taking photo…")}</> : t("Update image")}</button>
            {!isStill(calib.source) && <Toggle label={t("Live (1 fps)")} value={live} onChange={(v) => { if (v && !sourceElement()) startSavedCamera(); setLive(v); }} />}
            <span className="spacer" />
            <button
              className="link-btn"
              onClick={() => {
                if (!machine) return;
                setLive(false);
                closeCamera();
                setState((s) => {
                  const c = { ...s.cameraCalibs };
                  delete c[machine.id];
                  return { cameraCalibs: c };
                });
                saveCalibs();
              }}
            >
              {t("Forget")}
            </button>
          </div>
        </>
      )}
      </fieldset>
    </Section>
  );
}
