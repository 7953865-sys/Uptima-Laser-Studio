// Geometry for showing a rotary job on a turning cylinder in the 3D view.
//
// "s" is distance along the object's surface (mm) — the same quantity as the
// design's Y on a rotary job. The cylinder's axis runs along the bed's X; the
// laser sits over its top. When the surface position under the laser is s,
// the cylinder has turned by φ = s / r.
import { rotarySteps } from "./rotarySteps";
import type { Machine } from "./types";

export const rotaryOn = (m: Machine | null): boolean => !!m && m.motion === "gantry" && !!m.rotary?.enabled;

/** Machine units (Y mm or A degrees) per mm along the surface — same formula as the Rust core. */
export function unitsPerSurfaceMm(m: Machine): number {
  const r = m.rotary;
  const surf = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
  const perTurn = r.axis === "y" ? rotarySteps(r) / Math.max(r.yStepsPerMm, 1e-9) : 360;
  return perTurn / Math.max(surf, 1e-9);
}

/**
 * Surface position from the machine: on the Y port, the design-space Y the
 * controller reports (already origin-corrected); on an A axis, the A value.
 */
export function surfaceFrom(m: Machine, designY: number, a: number, y0 = 0): number {
  // inverse of the G-code mapping (y' = y0 + sign·k·(s − y0), or A = sign·k·(s − y0))
  const k = unitsPerSurfaceMm(m);
  const sign = m.rotary.reverse ? -1 : 1;
  return m.rotary.axis === "a" ? y0 + (sign * a) / k : y0 + (sign * (designY - y0)) / k;
}

export const circumference = (m: Machine) => Math.PI * m.rotary.objectDiameter;

/**
 * Cylinder rotation about its axis (radians, three.js rotation.x) for surface position s. Negative: the top of
 * the cylinder turns away from the front, so lines already burned move to the back and later ones are burned
 * nearer the front, as on the flat bed (design top = back). The other way round mirrored the text (2026-12-04).
 */
export const angleFor = (m: Machine, s: number) => -s / (m.rotary.objectDiameter / 2);

/**
 * Where surface position s lands on the cylinder's texture, as a fraction
 * 0..1 around it. three.js' CylinderGeometry (axis laid along X) puts u = 0.75
 * at the top before any rotation, u growing towards the front; turning by −φ (angleFor) brings
 * u = 0.75 + φ/2π to the top.
 */
export function aroundFraction(m: Machine, s: number): number {
  const f = 0.75 + s / circumference(m);
  return f - Math.floor(f);
}
