// Calibrate Laser… (Tools menu, Settings toolbar, the Job pane's Calibrate…; the user, 2026-12-08): one dialog, a tab
// for each thing a laser can be calibrated for:
//   • Position and scale (a gantry whose camera is true to the bed: field cameras, the X1): step by step on a page of
//     its own ("Calibration", removed on Done): take a photo, add the nine squares (their speed, power and DPI shown
//     to change), run them, measure them in a new photo, save the laser's Offset X / Y and Scale X / Y.
//   • Galvo lens: the 81-point lens test (GalvoCalibrate.tsx). Red dot (RedDotAlign.tsx) and Laser timing (DelayTest.tsx,
//     JCZ / BSL cards) beside it. Galvo tabs show only on galvo-card lasers. All of them save to the laser as they go;
//     Laser Settings ▸ Advanced keeps the numbers and opens this dialog at a tab (and takes what it saved into its own
//     draft when it closes, so OK there doesn't undo it).
//   • Camera: a camera over the bed (CameraAlign.tsx) is lined up with the burn itself.
// A small picture of the bed (the photo, where the sheet goes, the squares and where they landed) follows the steps.
import { useEffect, useRef, useState } from "react";
import { addPage, allPages, commit, getState, removePage, setState, switchPage, toast, useStore } from "../lib/store";
import { capsFor, galvoCard, linkCaps } from "../lib/caps";
import { findSquares, laserCorrection, squareLayout } from "../lib/camSquares";
import { SQUARES_LAYER, squaresLayer, withSquares } from "../lib/alignSquares";
import * as cam from "../lib/cameraRuntime";
import { saveMachine } from "../lib/machineSettings";
import { startJob, stopLaser } from "../lib/actions";
import { fmtLenU } from "../lib/units";
import { t } from "../lib/i18n";
import { Num } from "./fields";
import { MenuIcon } from "./MenuIcon";
import { GalvoCalibrate } from "./GalvoCalibrate";
import { RedDotAlign } from "./RedDotAlign";
import { DelayTest } from "./DelayTest";
import { DEFAULT_GALVO } from "./MachineDialog";
import type { GalvoSettings, Layer, Machine, Pt } from "../lib/types";

type Measured = NonNullable<ReturnType<typeof laserCorrection>>;
export type CalibrateTab = "position" | "lens" | "redDot" | "timing" | "camera";
type Tab = CalibrateTab;

/** What kind of camera a laser has, for calibrating. */
function cameraKind(m: Machine, hasCalib: boolean): "field" | "x1" | "other" | "none" {
  const c = capsFor(m).camera;
  return c === "field" ? "field" : c === "head" ? "x1" : m.camera || hasCalib ? "other" : "none";
}

/** Which tabs a laser gets. */
function tabsFor(m: Machine, hasCalib: boolean): Tab[] {
  const c = cameraKind(m, hasCalib);
  const tabs: Tab[] = [];
  if (m.motion === "gantry" && (c === "field" || c === "x1")) tabs.push("position");
  if (galvoCard(m)) tabs.push("lens", "redDot");
  // a laser-timing test needs a card PiLight sends delays to
  if (m.controller === "bjjcz" || m.controller === "bsl") tabs.push("timing");
  if (c === "other") tabs.push("camera");
  return tabs;
}

/** The Job pane's Calibrate… shows for a laser with something to calibrate. */
export const canCalibrate = (m: Machine | null | undefined, hasCalib: boolean) => !!m && tabsFor(m, hasCalib).length > 0;

const TAB_LABEL: Record<Tab, () => string> = {
  position: () => t("Position and scale"),
  lens: () => t("Galvo lens"),
  redDot: () => t("Red dot"),
  timing: () => t("Laser timing"),
  camera: () => t("Camera"),
};

export function CalibrateDialog() {
  const open = useStore((s) => s.calibrateOpen);
  const m = useStore((s) => s.machine);
  const calib = useStore((s) => (s.machine ? s.cameraCalibs[s.machine.id] : undefined));
  const [tab, setTab] = useState<Tab | null>(null);
  const running = useStore((s) => !!s.progress?.running);
  const page = useRef<{ mine: string; back: string } | null>(null);
  const tabs = m ? tabsFor(m, !!calib) : [];
  const cur = tab && tabs.includes(tab) ? tab : tabs[0];
  useEffect(() => { setTab(typeof open === "string" ? open : null); }, [open]);
  if (!open || !m) return null;

  const done = async () => {
    if (getState().progress?.running && !getState().framing) return toast(t("A job is running. Stop it first, then close."), "info");
    if (getState().framing) await stopLaser().catch(() => {});
    const p = page.current;
    page.current = null;
    if (p) {
      if (getState().pages.some((x) => x.id === p.back)) switchPage(p.back);
      removePage(p.mine);
    }
    setState({ calibrateOpen: false });
  };

  return (
    <div className="modal-back">
      <div className="modal calibrate-dialog">
        <header>
          <h2>{t("Calibrate {name}", { name: m.name })}</h2>
          <button className="icon-btn" onClick={done} disabled={running}>✕</button>
        </header>
        {tabs.length > 1 && (
          <nav className="prefs-tabs calibrate-tabs">
            {tabs.map((id) => (
              <button key={id} className={cur === id ? "on" : ""} disabled={running} onClick={() => setTab(id)}>{TAB_LABEL[id]()}</button>
            ))}
          </nav>
        )}
        <div className="calibrate-body">
          {!cur && <p className="muted-text">{t("There's nothing to calibrate on this laser: it has no camera and isn't a galvo.")}</p>}
          {cur === "position" && <PositionTab m={m} page={page} />}
          {cur === "lens" && <LensTab m={m} />}
          {cur === "redDot" && <RedDotAlign m={m} set={saveGalvo} />}
          {cur === "timing" && <DelayTest m={m} set={saveGalvo} />}
          {cur === "camera" && <CameraTab hasCalib={!!calib} rms={calib?.rmsMm} />}
        </div>
        <footer>
          <span className="spacer" />
          <button className="btn primary" onClick={done} disabled={running}>{t("Done")}</button>
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- position and scale

function PositionTab({ m, page }: { m: Machine; page: React.MutableRefObject<{ mine: string; back: string } | null> }) {
  const calib = useStore((s) => s.cameraCalibs[m.id]);
  const tools = useStore((s) => s.connected && linkCaps(s).tools);
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => !!s.progress?.running);
  const units = useStore((s) => s.units);
  const frameSeq = useStore((s) => s.cameraFrameSeq);
  const layer = useStore((s) => (page.current && s.pageId === page.current.mine ? s.doc.layers.find((l) => l.name === SQUARES_LAYER) : undefined));
  const onPage = useStore((s) => !!page.current && s.pageId === page.current.mine);
  const [photo, setPhoto] = useState("");
  const [added, setAdded] = useState(false);
  const [ran, setRan] = useState(false);
  const [busy, setBusy] = useState<"" | "photo" | "measure">("");
  const [err, setErr] = useState("");
  const [res, setRes] = useState<(Measured & { landed: Pt[] }) | null>(null);
  const [saved, setSaved] = useState(false);
  const x1Ready = cameraKind(m, !!calib) !== "x1" || !!calib?.x1;
  const L = squareLayout(m.bedW, m.bedH);
  const d = units === "in" ? 4 : 2;
  const len = (mm: number) => fmtLenU(mm, units, d);

  // 1. the page of its own, made when the tab opens
  useEffect(() => {
    if (page.current) {
      if (getState().pages.some((p) => p.id === page.current!.mine) && getState().pageId !== page.current.mine) switchPage(page.current.mine);
      return;
    }
    // one left over from a calibration PiLight was closed during (autosave brought it back): use it again
    const s0 = getState();
    const left = allPages().find((p) => p.name === t("Calibration") && p.doc.layers.every((l) => l.name === SQUARES_LAYER));
    const back = left && left.id === s0.pageId ? (s0.pages.find((p) => p.id !== left.id)?.id ?? s0.pageId) : s0.pageId;
    if (left) switchPage(left.id);
    else addPage(t("Calibration"), { layers: [squaresLayer(m)], items: [] });
    page.current = { mine: getState().pageId, back };
  }, []);
  // the photo, as laid on the bed
  useEffect(() => {
    if (cam.overlay && photo) setPhoto(cam.overlay.toDataURL("image/jpeg", 0.75));
  }, [frameSeq]);
  // 5. the burn has finished
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running) wasRunning.current = true;
    else if (wasRunning.current) { wasRunning.current = false; setRan(true); }
  }, [running]);

  const toMine = () => { if (page.current && getState().pageId !== page.current.mine) switchPage(page.current.mine); };
  const fail = (e: unknown) => setErr(String(e).replace(/^Error: /, ""));

  // 2. a photo
  const snap = async () => {
    setBusy("photo"); setErr("");
    try {
      await cam.takePhoto();
      if (cam.overlay) setPhoto(cam.overlay.toDataURL("image/jpeg", 0.75));
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  // 3. the squares
  const addSquares = () => {
    toMine();
    commit(withSquares(m), { selection: [] });
    setAdded(true); setRan(false); setRes(null); setSaved(false);
  };
  const setLayer = (patch: Partial<Layer>) => {
    toMine();
    const doc = getState().doc;
    commit({ ...doc, layers: doc.layers.map((l) => (l.name === SQUARES_LAYER ? { ...l, ...patch } : l)) });
  };
  // 4. run
  const run = async () => {
    toMine();
    setErr(""); setRan(false); setRes(null); setSaved(false);
    await startJob();
  };
  // 6. measure
  const measure = async () => {
    setBusy("measure"); setErr(""); setRes(null); setSaved(false);
    try {
      await cam.takePhoto();
      if (cam.overlay) setPhoto(cam.overlay.toDataURL("image/jpeg", 0.75));
      const pm = cam.photoMapping();
      if (!pm) throw new Error(t("No photo came from the camera."));
      const found = findSquares(pm.frame, L, pm.toPx);
      if ("error" in found) throw new Error(found.error);
      const landed = found.centres.map(pm.toBed);
      const r = laserCorrection(m, L.centres, landed);
      if (!r) throw new Error(t("The squares couldn't be measured. Take the photo again."));
      setRes({ ...r, landed });
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  // 7. save
  const save = () => {
    if (!res) return;
    const mm = getState().machine!;
    saveMachine({ ...mm, offsetX: res.offsetX, offsetY: res.offsetY, scaleXPct: res.scaleXPct, scaleYPct: res.scaleYPct });
    setSaved(true);
    toast(t("Calibration saved: the burn now lands where it's drawn (±{acc})", { acc: len(res.rmsMm) }));
  };

  const dpi = layer ? Math.round(25.4 / layer.interval) : 150;
  const steps: { done: boolean; title: string; body?: React.ReactNode }[] = [
    {
      done: !!photo,
      title: t("Lay a letter sheet of black scratch paper landscape in the middle of the bed, then take a photo"),
      body: (
        <button className="btn small" disabled={!!busy || !tools || running || !x1Ready} onClick={snap}>
          {busy === "photo" ? <><span className="spinner" />{t("Taking photo…")}</> : t("Take a Photo")}
        </button>
      ),
    },
    {
      done: added,
      title: t("Add the squares (change the settings if they don't suit your laser)"),
      body: (
        <>
          <button className="btn small" disabled={running} onClick={addSquares}>{added ? t("Add Them Again") : t("Add the Squares")}</button>
          {layer && (
            <div className="calibrate-settings">
              <Num label={t("Speed")} unit="mm/s" value={layer.speed} min={1} step={10} onChange={(speed) => setLayer({ speed })} />
              <Num label={t("Power")} unit="%" value={layer.powerMax} min={0} max={100} step={1} onChange={(p) => setLayer({ powerMax: p, powerMin: p })} />
              <Num label={t("DPI")} value={dpi} min={25} max={1000} step={10} digits={0} onChange={(v) => setLayer({ interval: 25.4 / v })} />
            </div>
          )}
        </>
      ),
    },
    {
      done: ran,
      title: t("Engrave the squares"),
      body: running && onPage ? (
        <button className="btn small" onClick={() => stopLaser()}>{t("Stop")}</button>
      ) : (
        <button className="btn small go" disabled={!added || !connected || running} onClick={run}>{t("Run")}</button>
      ),
    },
    {
      done: !!res,
      title: t("Measure where they burned (a new photo)"),
      body: (
        <button className="btn small" disabled={!added || !!busy || !tools || running} onClick={measure}>
          {busy === "measure" ? <><span className="spinner" />{t("Measuring…")}</> : t("Measure")}
        </button>
      ),
    },
    {
      done: saved,
      title: t("Save the calibration"),
      body: res && (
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
          <button className="btn small primary" disabled={saved} onClick={save}>{saved ? t("Saved ✓") : t("Save Calibration")}</button>
        </div>
      ),
    },
  ];
  const next = steps.findIndex((s) => !s.done);

  return (
    <div className="calibrate-position">
      <BedPicture m={m} photo={photo} squares={added} landed={res?.landed} />
      <div className="calibrate-steps">
        {!x1Ready && (
          <div className="warning">
            {t("Line the camera up with the X1's own bed targets first (once, about 2 minutes, nothing burned).")}{" "}
            <button className="btn small" onClick={() => setState({ cameraAlignOpen: true })}>{t("Line up the camera…")}</button>
          </div>
        )}
        <ol>
          {steps.map((s, i) => (
            <li key={i} className={s.done ? "done" : i === next ? "now" : ""}>
              <div className="calibrate-step-title"><span className="calibrate-num">{s.done ? "✓" : i + 1}</span>{s.title}</div>
              {s.body && <div className="calibrate-step-body">{s.body}</div>}
            </li>
          ))}
        </ol>
        {!connected && <p className="muted-text">{t("Connect to the laser to take photos and burn the squares.")}</p>}
        {err && <div className="warning">⚠ {err}</div>}
      </div>
    </div>
  );
}

/** The bed, small: the photo, where the sheet goes, the squares, and where they burned. The scroll wheel zooms about
 *  the middle of the view, from the whole bed in to the sheet's size (the user, 2026-12-08); dragging moves around. */
function BedPicture({ m, photo, squares, landed }: { m: Machine; photo: string; squares: boolean; landed?: Pt[] }) {
  const L = squareLayout(m.bedW, m.bedH);
  const [view, setView] = useState({ x: 0, y: 0, w: m.bedW, h: m.bedH });
  const ref = useRef<SVGSVGElement>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  // keep the view inside the bed, between the whole bed and the sheet (with a little room round it)
  const fit = (v: { x: number; y: number; w: number; h: number }) => {
    const minW = Math.min(m.bedW, L.sheet.w * 1.1);
    const w = Math.min(m.bedW, Math.max(minW, v.w));
    const h = (w * m.bedH) / m.bedW;
    return { w, h, x: Math.min(m.bedW - w, Math.max(0, v.x)), y: Math.min(m.bedH - h, Math.max(0, v.y)) };
  };
  const toBed = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect(), v = viewRef.current;
    // the bed's aspect fills the box (it's laid out to match), so x and y scale alike
    const k = Math.max(v.w / r.width, v.h / r.height);
    const ox = (r.width - v.w / k) / 2, oy = (r.height - v.h / k) / 2;
    return { x: v.x + (e.clientX - r.left - ox) * k, y: v.y + (e.clientY - r.top - oy) * k };
  };
  // React's wheel handler can't stop the dialog scrolling (it's passive), so this one is added by hand
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      // about the middle of what's shown, never the pointer (the user, 2026-12-08)
      const v = viewRef.current;
      const f = Math.exp(Math.max(-0.5, Math.min(0.5, e.deltaY * 0.004)));
      const cx = v.x + v.w / 2, cy = v.y + v.h / 2;
      setView(fit({ x: cx - (v.w * f) / 2, y: cy - (v.h * f) / 2, w: v.w * f, h: v.h * f }));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [m.bedW, m.bedH]);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const zoomed = view.w < m.bedW - 0.01;
  const r = view.w / 120;
  return (
    <svg
      ref={ref}
      className={`calibrate-bed${zoomed ? " zoomed" : ""}`}
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      preserveAspectRatio="xMidYMid meet"
      onPointerDown={(e) => { if (zoomed) { drag.current = toBed(e); (e.target as Element).setPointerCapture?.(e.pointerId); } }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const p = toBed(e), v = viewRef.current;
        setView(fit({ ...v, x: v.x + drag.current.x - p.x, y: v.y + drag.current.y - p.y }));
      }}
      onPointerUp={() => (drag.current = null)}
      onDoubleClick={() => setView({ x: 0, y: 0, w: m.bedW, h: m.bedH })}
    >
      <title>{t("Scroll to zoom in to the sheet; drag to move; double-click to see the whole bed")}</title>
      <rect x={0} y={0} width={m.bedW} height={m.bedH} className="bed" />
      {photo && <image href={photo} x={0} y={0} width={m.bedW} height={m.bedH} preserveAspectRatio="none" />}
      <rect x={L.sheet.x} y={L.sheet.y} width={L.sheet.w} height={L.sheet.h} className="sheet" />
      {squares && [...L.centres.map((c) => ({ c, s: L.size })), { c: L.marker, s: L.markerSize }].map(({ c, s }, i) => (
        <rect key={i} x={c.x - s / 2} y={c.y - s / 2} width={s} height={s} className="square" />
      ))}
      {landed?.map((p, i) => (
        <g key={i} className="landed">
          <line x1={p.x - r * 2} y1={p.y} x2={p.x + r * 2} y2={p.y} />
          <line x1={p.x} y1={p.y - r * 2} x2={p.x} y2={p.y + r * 2} />
        </g>
      ))}
    </svg>
  );
}

// ---------------------------------------------------------------- galvo settings saved from the tabs

/** Red dot nudges and picked delays go straight onto the laser (the store's, so nudges add up). */
function saveGalvo(p: Partial<GalvoSettings>) {
  const mm = getState().machine;
  if (mm) saveMachine({ ...mm, galvo: { ...DEFAULT_GALVO, ...mm.galvo, ...p } });
}

// ---------------------------------------------------------------- galvo lens

function LensTab({ m }: { m: Machine }) {
  const [key, setKey] = useState(0);
  return (
    <GalvoCalibrate
      key={key}
      m={m}
      onSave={(correction) => {
        const mm = getState().machine!;
        saveMachine({ ...mm, galvo: { ...DEFAULT_GALVO, ...mm.galvo, correction } });
        toast(t("Lens correction saved."));
        setKey((k) => k + 1);
      }}
    />
  );
}

// ---------------------------------------------------------------- a camera over the bed

function CameraTab({ hasCalib, rms }: { hasCalib: boolean; rms?: number }) {
  const units = useStore((s) => s.units);
  return (
    <div className="calibrate-camera">
      <MenuIcon id="tools.calibrate" size={28} />
      <p className="muted-text">
        {hasCalib
          ? t("Aligned to ±{acc}. The camera is lined up with where the laser burns.", { acc: fmtLenU(rms ?? 0, units, units === "in" ? 4 : 2) })
          : t("Burn nine squares on a letter sheet of black scratch paper and PiLight lines the camera (or a photo of the bed) up with them.")}
      </p>
      <p className="muted-text">{t("A camera over the bed is lined up with where the laser burns, so it can't measure the laser's own offset and scale. For those, burn a square, measure it with a ruler and set Scale X / Y in Laser Settings.")}</p>
      <button className="btn" onClick={() => setState({ cameraAlignOpen: true })}>{hasCalib ? t("Align again…") : t("Align the camera…")}</button>
    </div>
  );
}
