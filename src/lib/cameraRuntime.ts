// Camera sources (USB camera via getUserMedia, or a photo of the bed), saved
// calibrations, and the bed-space overlay image drawn under the design.
import { invoke } from "@tauri-apps/api/core";
import { api, events } from "./api";
import { invert3, warpToBed, type CameraCalib } from "./camera";
import { x1CalibAt, x1ModelFromBlobs, type Blob, type DotSeen } from "./xcamAlign";
import type { Pt } from "./types";
import { getState, setState, toast } from "./store";

export const PHOTO = "photo";
/** the xTool X1's workspace camera (in the lid): a photo the laser takes on request */
export const XTOOL_CAM = "xtool-far";
/** sources that are still photos rather than a live video stream */
export const isStill = (id: string | undefined) => id === PHOTO || id === XTOOL_CAM;

let stream: MediaStream | null = null;
let video: HTMLVideoElement | null = null;
let photo: HTMLImageElement | null = null;
/** bed-space overlay, drawn by the design canvas */
export let overlay: HTMLCanvasElement | null = null;
let liveTimer: ReturnType<typeof setInterval> | null = null;

export async function listCameras(): Promise<{ id: string; label: string }[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "videoinput").map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
}

export async function openCamera(deviceId: string): Promise<HTMLVideoElement> {
  closeCamera();
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access isn't available in this window.");
  stream = await navigator.mediaDevices.getUserMedia({
    video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  });
  video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  await new Promise((r) => (video!.videoWidth ? r(null) : video!.addEventListener("loadedmetadata", () => r(null), { once: true })));
  return video;
}

export function closeCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video = null;
}

export async function loadPhoto(path: string): Promise<HTMLImageElement> {
  const b64 = await api.readB64(path);
  const ext = path.split(".").pop()?.toLowerCase();
  const mime = ext === "png" ? "image/png" : ext === "heic" ? "image/heic" : "image/jpeg";
  const img = new Image();
  img.src = `data:${mime};base64,${b64}`;
  await img.decode();
  photo = img;
  return img;
}

export const sourceElement = (): HTMLVideoElement | HTMLImageElement | null => (isStill(getState().cameraDevice) ? photo : video);

/** blobs (candidate markers) in the last xTool photo */
export let lastBlobs: Blob[] = [];

/** Wait for one Tauri event (with a timeout). */
function once<T>(sub: (f: (m: T) => void) => Promise<() => void>, ms: number, timeout: T): Promise<T> {
  return new Promise((resolve) => {
    let un: (() => void) | null = null;
    const timer = setTimeout(() => { un?.(); resolve(timeout); }, ms);
    sub((m) => { clearTimeout(timer); un?.(); resolve(m); }).then((u) => (un = u));
  });
}

function needXtool() {
  const s = getState();
  if (!s.connected || s.connKind !== "xtool-v2") throw new Error("Connect to the xTool over the network first.");
}

/** Ask the xTool X1 for a fresh photo and make it the current image. Takes a
 * few seconds: the head homes and the lights come on (lid closed). */
export async function snapXtool(): Promise<HTMLImageElement> {
  needXtool();
  closeCamera();
  const result = once(events.photo, 120_000, { path: null, error: "The laser didn't send a photo (timed out).", blobs: [] });
  await api.xtoolCameraSnap("far");
  const m = await result;
  if (!m.path) throw new Error(m.error ?? "No photo.");
  lastBlobs = m.blobs;
  return loadPhoto(m.path);
}

/** Red-dot survey: put the dot at each laser point and look for it near the
 * expected image position. Returns where it was seen. */
export async function surveyXtool(points: { laser: Pt; img: Pt }[]): Promise<{ dots: DotSeen[]; bedV: number }> {
  needXtool();
  const m = getState().machine!;
  const result = once(events.learn, 300_000, { dots: [], error: "The calibration timed out.", bedV: 0 });
  await api.xtoolCameraLearn(m, points.map((p) => [p.laser.x, p.laser.y, p.img.x, p.img.y]));
  const r = await result;
  if (r.error) throw new Error(r.error);
  return { dots: r.dots, bedV: r.bedV };
}

/** Take a new X1 photo, re-fit the camera from the bed targets (when learned),
 * and redraw the overlay. Returns a short note for the user. */
export async function refreshXtool(): Promise<string> {
  const img = await snapXtool();
  const calib = currentCalib();
  let note = "Photo updated.";
  if (calib?.x1) {
    const m = x1ModelFromBlobs(lastBlobs, img.naturalWidth, img.naturalHeight, calib.x1.targets, calib.x1.model);
    if ("error" in m) note = `Photo updated, but not re-aligned: ${m.error}`;
    else {
      const next = { ...calib, x1: { ...calib.x1, model: m }, rmsMm: m.rmsMm, maxMm: m.maxMm };
      setState((s) => ({ cameraCalibs: { ...s.cameraCalibs, [calib.machineId]: next } }));
      saveCalibs();
      note = `Photo updated and aligned from the bed targets (±${m.rmsMm.toFixed(1)} mm).`;
    }
  }
  updateOverlay();
  return note;
}

export function sourceSize(): { w: number; h: number } | null {
  const s = sourceElement();
  if (!s) return null;
  return s instanceof HTMLVideoElement ? { w: s.videoWidth, h: s.videoHeight } : { w: s.naturalWidth, h: s.naturalHeight };
}

/** Current frame as pixels (live camera snapshot, or the photo). */
export function grabFrame(): ImageData | null {
  const s = sourceElement();
  const sz = sourceSize();
  if (!s || !sz || !sz.w) return null;
  const c = document.createElement("canvas");
  c.width = sz.w;
  c.height = sz.h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(s, 0, 0);
  return g.getImageData(0, 0, sz.w, sz.h);
}

// ---------------------------------------------------------------- calibrations

export async function loadCalibs() {
  try {
    const raw = await invoke<string>("appdata_load", { name: "camera.json" });
    if (raw.trim()) {
      const v = JSON.parse(raw);
      setState({ cameraCalibs: v.calibs ?? {}, cameraDevice: v.device ?? "" });
    }
  } catch (e) {
    toast(`Could not read camera settings: ${e}`, "error");
  }
}

export function saveCalibs() {
  const s = getState();
  invoke("appdata_save", { name: "camera.json", json: JSON.stringify({ calibs: s.cameraCalibs, device: s.cameraDevice }) }).catch((e) =>
    toast(`Could not save camera settings: ${e}`, "error"),
  );
}

export function currentCalib(): CameraCalib | null {
  const s = getState();
  return s.machine ? s.cameraCalibs[s.machine.id] ?? null : null;
}

// ---------------------------------------------------------------- overlay

/** Shift an image→bed homography by (dx, dy) mm on the bed. */
function nudged(h: CameraCalib["h"], dx: number, dy: number): { h: CameraCalib["h"]; hInv: CameraCalib["hInv"] } {
  // T·h with T = [1 0 dx; 0 1 dy; 0 0 1]
  const n = [h[0] + dx * h[6], h[1] + dx * h[7], h[2] + dx * h[8], h[3] + dy * h[6], h[4] + dy * h[7], h[5] + dy * h[8], h[6], h[7], h[8]] as CameraCalib["h"];
  return { h: n, hInv: invert3(n) };
}

/** Change the fine-tune shift of the current camera and redraw. */
export function setNudge(dx: number, dy: number) {
  const c = currentCalib();
  if (!c) return;
  setState((s) => ({ cameraCalibs: { ...s.cameraCalibs, [c.machineId]: { ...c, nudgeX: dx, nudgeY: dy } } }));
  saveCalibs();
  updateOverlay();
}

/** Re-warp the current frame into bed space. */
export function updateOverlay(): boolean {
  const s = getState();
  const saved = currentCalib();
  // an X1 camera follows the material height (its model knows the camera's height)
  const base = saved?.x1 ? { ...saved, k1: saved.x1.model.k1, ...x1CalibAt(saved.x1.model, saved.x1.place, s.materialHeight) } : saved;
  const calib = base && (base.nudgeX || base.nudgeY) ? { ...base, ...nudged(base.h, base.nudgeX ?? 0, base.nudgeY ?? 0) } : base;
  const m = s.machine;
  if (!calib || !m) return false;
  const frame = grabFrame();
  if (!frame) return false;
  const ppm = Math.min(3, 1600 / Math.max(m.bedW, m.bedH));
  const w = warpToBed(frame, calib, m.bedW, m.bedH, ppm);
  const c = overlay ?? document.createElement("canvas");
  c.width = w.width;
  c.height = w.height;
  c.getContext("2d")!.putImageData(new ImageData(w.data, w.width, w.height), 0, 0);
  overlay = c;
  setState((st) => ({ cameraFrameSeq: st.cameraFrameSeq + 1 }));
  return true;
}

export function setLive(on: boolean) {
  if (liveTimer) clearInterval(liveTimer);
  liveTimer = null;
  setState({ cameraLive: on });
  if (on) liveTimer = setInterval(() => updateOverlay(), 1000);
}

/** Start the saved camera for this machine (if any) and draw an overlay. */
export async function startSavedCamera() {
  const s = getState();
  const calib = currentCalib();
  // still photos aren't reopened automatically (the X1 would move to take one)
  if (!calib || isStill(calib.source)) return;
  try {
    await openCamera(s.cameraDevice || calib.source);
    updateOverlay();
  } catch {
    /* camera not plugged in — the panel offers to retry */
  }
}
