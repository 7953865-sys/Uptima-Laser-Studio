// What a laser can do beyond running a job (docs/PLUGINS.md, Phase 1 step 1): measure the material, focus itself,
// its cameras, how Start sends a job. Read from its driver's descriptor (pidev/drivers.ts), the driver options its
// device picked and the data its device carries, never from its manufacturer or model name. The UI asks here.
import { driverOf, type DriverCaps, type MeasureKind } from "./pidev/drivers";
import { xtoolProfileFor } from "./laserCatalog";
import type { Machine } from "./types";
import type { XtoolProfile } from "./xcamAlign";

/** A Measure request as the laser's session takes it (Rust `session::MeasureHow`): how, and that way's value. */
export type MeasureHow =
  | { kind: "atPoint"; bedBelowFocus: number }
  | { kind: "center"; bedZ: number }
  | { kind: "bedLift" }
  | { kind: "sensor" };

/** How to ask this laser to measure, from its capabilities (null: it doesn't; type the height). */
export function measureHow(c: Caps): MeasureHow | null {
  switch (c.measure) {
    case "atPoint": return c.cameraData ? { kind: "atPoint", bedBelowFocus: c.cameraData.bedBelowFocus } : null;
    case "center": return { kind: "center", bedZ: c.bedZ };
    case "bedLift": return { kind: "bedLift" };
    default: return null;
  }
}

export interface Caps {
  /** sets its own focus from the material height (the Material height box) */
  ownFocus: boolean;
  /** how it measures the material ("none": type the height) */
  measure: MeasureKind;
  /** "center" measures: the lift position it reports on the bare bed, mm */
  bedZ: number;
  /** its Auto focus setting gives a Focus button, so Laser Settings shows the switch */
  autoFocusSetting: boolean;
  /** the camera its driver brings: on the head (aligned with the device's camera data), a field camera the laser
   *  straightens itself, or none (a camera of its own is then the laser's Camera setting) */
  camera: "none" | "head" | "field";
  /** the device's camera data: targets, red dot and Measure level, measured on a real machine */
  cameraData: XtoolProfile | null;
}

type M = Pick<Machine, "controller" | "family" | "motion"> & Partial<Pick<Machine, "maker" | "model" | "options" | "bedZ">>;

/** The driver's capabilities for this laser, with the device's option choices applied. */
function driverCaps(m: M): DriverCaps {
  const d = driverOf(m);
  if (!d?.caps) return {};
  // a driver with profiles drives only the protocol families its profiles name
  if (d.profiles && !Object.values(d.profiles).some((p) => p.family === m.family)) return {};
  let c: DriverCaps = d.caps;
  for (const [k, spec] of Object.entries(d.options ?? {})) {
    const more = spec.caps?.[m.options?.[k] ?? spec.default];
    if (more) c = { ...c, ...more, measure: { ...c.measure, ...more.measure } };
  }
  return c;
}

export function capsFor(m: M | null | undefined): Caps {
  if (!m) return { ownFocus: false, measure: "none", bedZ: 0, autoFocusSetting: false, camera: "none", cameraData: null };
  const c = driverCaps(m);
  const cameraData = xtoolProfileFor(m);
  let measure: MeasureKind = (c.ownFocus && c.measure?.[m.motion]) || "none";
  // a red-dot measure needs the dot's bed level, from the device's camera data
  if (measure === "atPoint" && !cameraData) measure = "none";
  const camera = c.cameras || cameraData ? (m.motion === "gantry" && cameraData ? "head" : "field") : "none";
  return { ownFocus: !!c.ownFocus, measure, bedZ: m.bedZ ?? c.bedZ ?? 0, autoFocusSetting: !!c.autoFocus, camera, cameraData };
}

/** What a connection does (by `connKind`): a laser that takes the whole job as a file (Start uploads it first),
 *  whose button resumes a paused job, and over which the driver's tools (Measure, the head camera) work. */
const LINKS: Record<string, { upload?: boolean; buttonResumes?: boolean; tools?: boolean; autoFocus?: boolean }> = {
  "xtool-v2": { upload: true, buttonResumes: true, tools: true },
  "xtool-wifi": { upload: true },
  "usb-galvo": { autoFocus: true },
};

export interface LinkCaps {
  upload: boolean;
  buttonResumes: boolean;
  /** Measure and the head camera work now */
  tools: boolean;
  /** the Focus button (the laser has auto focus, and it's on this link) */
  autoFocus: boolean;
}

export function linkCaps(s: { connKind?: string | null; machine?: Machine | null }): LinkCaps {
  const l = (s.connKind && LINKS[s.connKind]) || {};
  const m = s.machine;
  return {
    upload: !!l.upload,
    buttonResumes: !!l.buttonResumes,
    tools: !!l.tools,
    autoFocus: !!l.autoFocus && !!m && capsFor(m).autoFocusSetting && !!m.autoFocus,
  };
}
