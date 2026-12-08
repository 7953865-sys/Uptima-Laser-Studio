// The camera in the Job pane (the user, 2026-12-08: the Camera pane went; once the Align tool has lined everything
// up, a photo is all that's needed): Take Photo lays the material under the design, Show hides it again, Calibrate…
// opens the Calibrate dialog. An X1 also has its head camera here.
import { useEffect, useState } from "react";
import { setState, toast, useStore } from "../lib/store";
import { capsFor, linkCaps } from "../lib/caps";
import { isStill, setLive, startSavedCamera, takePhoto, updateOverlay } from "../lib/cameraRuntime";
import { t } from "../lib/i18n";
import { canCalibrate, openCalibrate } from "./CalibrateDialog";

export function CameraRow() {
  const connected = useStore((s) => s.connected);
  const machine = useStore((s) => s.machine);
  const calib = useStore((s) => (s.machine ? s.cameraCalibs[s.machine.id] : undefined));
  const show = useStore((s) => s.cameraOverlay);
  const fieldCam = useStore((s) => capsFor(s.machine).camera === "field");
  const x1 = useStore((s) => capsFor(s.machine).camera === "head");
  const tools = useStore((s) => s.connected && linkCaps(s).tools);
  const headCamOk = useStore((s) => linkCaps(s).tools && capsFor(s.machine).camera === "head");
  const materialHeight = useStore((s) => s.materialHeight);
  const [busy, setBusy] = useState(false);

  // a camera over the bed reconnects when its laser is picked
  useEffect(() => {
    setLive(false);
    if (calib && !isStill(calib.source)) startSavedCamera();
    return () => setLive(false);
  }, [machine?.id, !!calib]);
  // an X1 camera's overlay follows the material height
  useEffect(() => {
    if (calib?.x1) updateOverlay();
  }, [materialHeight]);

  if (!machine || !canCalibrate(machine, !!calib)) return null;
  const hasCamera = fieldCam || x1 || !!machine.camera || !!calib;
  // the laser's own camera takes its photo over the network; a camera over the bed once it's aligned
  const ready = fieldCam ? tools : x1 ? tools && !!calib?.x1 : !!calib;
  const why = ready ? t("Take a photo of the bed and show the material under the design") : fieldCam || x1 ? (tools ? t("Line the camera up first with Calibrate…") : t("Connect to the laser over the network first.")) : t("Align the camera first with Calibrate…");

  const snap = async () => {
    setBusy(true);
    try {
      toast(await takePhoto());
      setState({ cameraOverlay: true });
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="job-buttons camera-row">
      {hasCamera && (
        <button className="btn" disabled={!ready || busy} onClick={snap} title={why}>
          {busy ? <><span className="spinner" />{t("Taking photo…")}</> : t("Take photo")}
        </button>
      )}
      {hasCamera && calib && (
        <button className={`btn${show ? " on" : ""}`} onClick={() => setState({ cameraOverlay: !show })} title={show ? t("Hide the photo") : t("Show the photo under the design")}>
          {show ? t("Hide photo") : t("Show photo")}
        </button>
      )}
      {headCamOk && <button className="btn" onClick={() => setState((s) => ({ headCam: { ...s.headCam, open: true } }))} title={t("Close-ups from the camera on the laser head")}>{t("Head camera…")}</button>}
      <button className="btn" disabled={!connected} onClick={() => openCalibrate()} title={connected ? t("Line up the camera and the laser") : t("Connect to the laser first, then calibrate it.")}>{t("Calibrate…")}</button>
    </div>
  );
}
