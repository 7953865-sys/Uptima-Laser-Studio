type Dimensions = { width: number; height: number };

const positive = (size: number) => Number.isFinite(size) && size > 0;

/** The cylindrical band is measured in millimeters. No taper or rotary movement is modeled. */
export function tumblerBand(diameter: number, axialLength: number, sweepDegrees: number) {
  const circumference = Math.PI * diameter;
  if (!positive(circumference) || !positive(axialLength) || !positive(sweepDegrees) || sweepDegrees > 360) return null;
  const wrap = circumference * (sweepDegrees / 360);
  return positive(wrap) ? { circumference, wrap, axialLength } : null;
}

/** PiLight's rotary canvas runs around the tumbler along Y, and along the tumbler along X. */
export function artworkOnTumbler({ width, height }: Dimensions, rotary: boolean) {
  return rotary ? { wrap: height, axialLength: width } : { wrap: width, axialLength: height };
}

/** Uniform shrink factor for an artwork rectangle, capped at 1 so artwork is never enlarged. */
export function tumblerFit(band: { wrap: number; axialLength: number }, art: { wrap: number; axialLength: number }) {
  if (!positive(art.wrap) || !positive(art.axialLength)) return null;
  const scale = Math.min(band.wrap / art.wrap, band.axialLength / art.axialLength, 1);
  return positive(scale) ? (1 - scale < 1e-10 ? 1 : scale) : null;
}
