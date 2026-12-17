type Point = { x: number; y: number };
type Contour = { pts: Point[]; closed: boolean };
type Axis = "x" | "y";

export function cylinderProjection(diameter: number, mirrorDistance: number, axis: Axis) {
  const radius = diameter / 2;
  if (!(radius > 0 && mirrorDistance > 0) || !Number.isFinite(radius + mirrorDistance)) return null;

  // Centered pinhole model for the outside of a stationary cylinder. The far edge is the
  // tangent ray from the mirror; points beyond it are hidden by the cylinder itself.
  const limit = radius * Math.acos(radius / (mirrorDistance + radius));
  return {
    limit,
    project(point: Point): Point | null {
      const around = point[axis];
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || Math.abs(around) > limit) return null;
      const angle = around / radius;
      const sag = 2 * radius * Math.sin(angle / 2) ** 2;
      const magnification = 1 / (1 + sag / mirrorDistance);
      const across = radius * Math.sin(angle) * magnification;
      return axis === "x" ? { x: across, y: point.y * magnification } : { x: point.x * magnification, y: across };
    },
  };
}

/** Resample straight artwork segments so a bowed edge is visible between its original nodes. */
export function projectContour(contour: Contour, project: (point: Point) => Point | null): Contour | null {
  const { pts, closed } = contour;
  if (pts.length === 0) return null;
  const first = project(pts[0]);
  if (!first) return null;
  const mapped = [first];
  const edgeCount = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < edgeCount; i++) {
    const start = pts[i];
    const end = pts[(i + 1) % pts.length];
    const last = project(end);
    if (!last) return null;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const segments = Math.max(1, Math.min(64, Math.ceil(Math.hypot(dx, dy) / 2)));
    for (let step = 1; step < segments; step++) {
      const part = step / segments;
      const pt = project({ x: start.x + dx * part, y: start.y + dy * part });
      if (!pt) return null;
      mapped.push(pt);
    }
    mapped.push(last);
  }
  if (closed) mapped.pop();
  return { pts: mapped, closed };
}
