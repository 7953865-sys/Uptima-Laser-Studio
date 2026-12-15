// Tools ▸ Tangent Circles: with three circles selected, show every circle that touches all three; a click adds
// the one under the mouse (Shift-click adds it and keeps the rest on offer), Esc stops.
import { shapePaths } from "../geom";
import { t } from "../i18n";
import { addItems, getState, layerFor, newId, selectedItems, setState, toast } from "../store";
import { circleOf, tangentCircles, type Circle } from "../tangent";
import type { ShapeSpec, VectorItem } from "../types";

export function startTangentCircles() {
  const circles = selectedItems().map(circleOf).filter((c): c is Circle => !!c);
  if (circles.length !== 3 || selectedItems().length !== 3) {
    toast(t("Select exactly three circles first (shapes as wide as they are tall)."));
    return;
  }
  const options = tangentCircles(circles as [Circle, Circle, Circle]);
  if (!options.length) {
    toast(t("No circle touches all three of these."));
    return;
  }
  setState({ view: "design", tangentPick: options });
  toast(t("Click a red circle to add it (Shift-click to add more). Esc when done."));
}

export function stopTangentCircles() {
  if (getState().tangentPick) setState({ tangentPick: null });
}

/** The offered circle whose outline is nearest `p`, if it's within `tol` mm. */
export function tangentAt(p: { x: number; y: number }, tol: number): Circle | null {
  let best: Circle | null = null, bd = tol;
  for (const c of getState().tangentPick ?? []) {
    const d = Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - c.r);
    if (d <= bd) { bd = d; best = c; }
  }
  return best;
}

/** Add an offered circle as a circle shape; `more` keeps the other offers up. */
export function addTangentCircle(c: Circle, more: boolean) {
  const spec: ShapeSpec = { type: "ellipse", x: c.x - c.r, y: c.y - c.r, w: 2 * c.r, h: 2 * c.r, radius: 0, sides: 0, inner: 0 };
  const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("line"), name: t("Tangent circle"), paths: shapePaths(spec), shape: spec };
  addItems([it]);
  const rest = (getState().tangentPick ?? []).filter((o) => o !== c);
  setState({ tangentPick: more && rest.length ? rest : null, ...(more ? {} : { selection: [it.id] }) });
}
