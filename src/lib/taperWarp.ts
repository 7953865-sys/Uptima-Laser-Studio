type Point = { x: number; y: number };
type Outline = { pts: Point[]; closed: boolean };
type Bounds = { minX: number; maxX: number; minY: number; maxY: number };
export type TaperTop = "top" | "bottom" | "left" | "right";

type TaperSettings = {
  topDiameter: number;
  bottomDiameter: number;
  length: number;
  offset: number | null;
  seam: number;
  top: TaperTop;
};

export function taperBounds(paths: Outline[]): Bounds | null {
  const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const { pts } of paths) {
    for (const { x, y } of pts) {
      bounds.minX = Math.min(bounds.minX, x);
      bounds.maxX = Math.max(bounds.maxX, x);
      bounds.minY = Math.min(bounds.minY, y);
      bounds.maxY = Math.max(bounds.maxY, y);
    }
  }
  return Object.values(bounds).every(Number.isFinite) ? bounds : null;
}

export function taperWarp(paths: Outline[], { topDiameter, bottomDiameter, length, offset, seam, top }: TaperSettings) {
  const lower = Math.min(topDiameter, bottomDiameter);
  const reference = Math.max(topDiameter, bottomDiameter);
  const turn = Math.PI * reference;
  if (![lower, turn, length, seam].every(Number.isFinite) || lower <= 0 || length <= 0 || seam < 0 || seam >= 360) {
    return { error: "Enter two positive diameters, a positive band length, and a seam allowance from 0° to under 360°." } as const;
  }
  const bounds = taperBounds(paths);
  if (!bounds) return { error: "Select vector artwork on the canvas." } as const;
  const alongX = top === "left" || top === "right";
  const forward = top === "left" || top === "top";
  const start = alongX ? (forward ? bounds.minX : bounds.maxX) : (forward ? bounds.minY : bounds.maxY);
  const size = alongX ? bounds.maxX - bounds.minX : bounds.maxY - bounds.minY;
  const center = alongX ? bounds.minY + (bounds.maxY - bounds.minY) / 2 : bounds.minX + (bounds.maxX - bounds.minX) / 2;
  const fromTop = offset ?? (length - size) / 2;
  const toBottom = length - fromTop - size;
  const precision = 1e-9 * length;
  if (!Number.isFinite(fromTop) || fromTop < -precision || toBottom < -precision) {
    return { error: "The artwork extends beyond the measured band. Adjust the offset or use shorter artwork." } as const;
  }
  // Artwork size is measured along the surface around each row. At its local diameter,
  // convert that distance to an angle, expressed as mm at the chuck's reference diameter.
  const project = (point: Point): Point => {
    const along = alongX ? point.x : point.y;
    const around = alongX ? point.y : point.x;
    const z = Math.min(1, Math.max(0, (fromTop + (forward ? along - start : start - along)) / length));
    const diameter = topDiameter * (1 - z) + bottomDiameter * z;
    const warped = center + (around - center) * (reference / diameter);
    return alongX ? { x: along, y: warped } : { x: warped, y: along };
  };
  // Along each straight outline segment the scale is a ratio of linear functions, so
  // its extrema occur at the endpoints. Segment resampling is only needed for rendering.
  const warped = taperBounds(paths.map(({ pts, closed }) => ({ pts: pts.map(project), closed })));
  if (!warped) return { error: "The artwork or taper measurements are outside the supported range." } as const;
  const sweep = ((alongX ? warped.maxY - warped.minY : warped.maxX - warped.minX) / turn) * 360;
  if (!Number.isFinite(sweep)) return { error: "The artwork or taper measurements are outside the supported range." } as const;
  const clearance = 360 - sweep;
  return {
    bounds, warped, project, reference, sweep, clearance, around: alongX ? "Y" : "X",
    fromTop: Math.max(0, fromTop), toBottom: Math.max(0, toBottom),
    fits: clearance >= -1e-7 && clearance + 1e-7 >= seam,
  } as const;
}

export function taperPathData(paths: Outline[], origin: Point = { x: 0, y: 0 }, scale = 1) {
  return paths.map(({ pts, closed }) => {
    const line = pts.map(({ x, y }, i) => `${i ? "L" : "M"}${((x - origin.x) * scale).toFixed(5)} ${((y - origin.y) * scale).toFixed(5)}`).join(" ");
    return closed ? `${line} Z` : line;
  }).join(" ");
}

export function taperSvg(groups: Outline[][], bounds: Bounds) {
  const width = Math.max(0.01, bounds.maxX - bounds.minX).toFixed(5);
  const height = Math.max(0.01, bounds.maxY - bounds.minY).toFixed(5);
  const origin = { x: bounds.minX, y: bounds.minY };
  const outlines = groups.map((paths) => `<path d="${taperPathData(paths, origin)}"/>`).join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}" fill="none" stroke="#000000" stroke-width="0.01">\n${outlines}\n</svg>\n`;
}
