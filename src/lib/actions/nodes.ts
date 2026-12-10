// Node editing: delete, break, join, simplify, smooth, corner radius.
import { fmtLen } from "../units";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { pathSpec, radiusCapable, shapePaths, simplifyPts } from "../geom";
import { libInfo } from "../shapeLibrary";
import { autoSmooth, hasHandles, insertAt, nodesOf, pathHasCurves, withNodes } from "../bezier";
import { commit, getState, selectedItems, toast } from "../store";
import type { CurveNode, Item, Path, Pt, VectorItem } from "../types";

// ---------------------------------------------------------------- node editing
// Node ops work on Bézier nodes. Plain polylines are treated as corner nodes
// and stay plain polylines unless a handle is added.

export const nodeKey = (pi: number, ki: number) => `${pi}:${ki}`;
export const parseKey = (k: string) => k.split(":").map(Number) as [number, number];

/** Path from nodes: keeps curves when there are handles, else a plain polyline. */
export function fromNodes(nodes: CurveNode[], closed: boolean): Path {
  return nodes.some(hasHandles) ? withNodes(nodes, closed) : { closed, pts: nodes.map((n) => ({ x: n.x, y: n.y })) };
}

/** Replace an item's paths, turning editable shapes / text into plain paths. */
export function setPaths(id: string, paths: Path[], extra: Partial<import("../store").AppState> = {}) {
  const doc = getState().doc;
  commit(
    {
      ...doc,
      items: doc.items.map((it) => {
        if (it.id !== id || it.kind !== "vector") return it;
        const { shape: _s, text: _t, ...rest } = it;
        return { ...rest, paths };
      }),
    },
    extra,
  );
}

const editTarget = () => {
  const s = getState();
  const it = s.doc.items.find((i) => i.id === s.selection[0]);
  return it?.kind === "vector" ? it : null;
};

/** Group selected node keys by path index (sorted). */
function keysByPath(keys: string[]) {
  const m = new Map<number, number[]>();
  for (const k of keys) {
    const [pi, ki] = parseKey(k);
    m.set(pi, [...(m.get(pi) ?? []), ki].sort((a, b) => a - b));
  }
  return m;
}

/** Apply fn to the nodes of every path that has selected nodes (or all paths). */
function editNodes(fn: (nodes: CurveNode[], sel: Set<number>, p: Path) => Path[] | Path | null, allIfNone = false, extra = {}) {
  const it = editTarget();
  if (!it) return;
  const by = keysByPath(getState().nodeSel);
  const out: Path[] = [];
  it.paths.forEach((p, pi) => {
    const ks = by.get(pi);
    if (!ks && !(allIfNone && by.size === 0)) return out.push(p);
    const r = fn(nodesOf(p), new Set(ks ?? []), p);
    if (r) Array.isArray(r) ? out.push(...r) : out.push(r);
  });
  const kept = out.filter((p) => (p.nodes ?? p.pts).length >= 2);
  if (!kept.length) {
    commit({ ...getState().doc, items: getState().doc.items.filter((i) => i.id !== it.id) }, { selection: [], nodeSel: [] });
    return;
  }
  setPaths(it.id, kept, extra);
}

export function deleteNodes() {
  if (!getState().nodeSel.length) return;
  editNodes((nodes, sel, p) => {
    const left = nodes.filter((_, i) => !sel.has(i));
    return fromNodes(left, p.closed && left.length >= 3);
  }, false, { nodeSel: [] });
}

/** Open a closed path at the node, or split an open path in two there. */
export function breakAtNode() {
  if (!getState().nodeSel.length) return toast("Select a node to break the path at.");
  editNodes((nodes, sel, p) => {
    const k = Math.min(...sel);
    if (p.closed) {
      const first = { ...nodes[k], in: undefined };
      const last = { ...nodes[k], out: undefined };
      return fromNodes([first, ...nodes.slice(k + 1), ...nodes.slice(0, k), last], false);
    }
    if (k > 0 && k < nodes.length - 1)
      return [fromNodes([...nodes.slice(0, k), { ...nodes[k], out: undefined }], false), fromNodes([{ ...nodes[k], in: undefined }, ...nodes.slice(k + 1)], false)];
    return fromNodes(nodes, false);
  }, false, { nodeSel: [] });
}

/** Close open paths (or open closed ones) that contain a selected node — all paths if none selected. */
export function toggleClosed() {
  editNodes((nodes, _sel, p) => fromNodes(nodes, nodes.length >= 3 ? !p.closed : p.closed), true);
}

const reverseNodes = (ns: CurveNode[]) => [...ns].reverse().map((n) => ({ ...n, in: n.out, out: n.in }));

/** Join the two selected end nodes of open paths into one path. */
export function joinEnds() {
  const it = editTarget();
  const keys = getState().nodeSel.map(parseKey);
  if (!it || keys.length !== 2) return toast("Select exactly two end nodes to join.");
  const [[pa, ka], [pb, kb]] = keys;
  const A = it.paths[pa], B = it.paths[pb];
  const na = nodesOf(A), nb = nodesOf(B);
  const isEnd = (p: Path, n: CurveNode[], k: number) => !p.closed && (k === 0 || k === n.length - 1);
  if (!isEnd(A, na, ka) || !isEnd(B, nb, kb)) return toast("Both nodes must be ends of open paths.");
  if (pa === pb) return setPaths(it.id, it.paths.map((p, i) => (i === pa ? fromNodes(na, true) : p)), { nodeSel: [] });
  const a = ka === 0 ? reverseNodes(na) : na; // a ends at the picked node
  const b = kb === 0 ? nb : reverseNodes(nb); // b starts at the picked node
  setPaths(it.id, [...it.paths.filter((_, i) => i !== pa && i !== pb), fromNodes([...a, ...b], false)], { nodeSel: [] });
}

/** Remove near-collinear nodes. Paths that already have curves are left alone. */
export function simplifyNodes(tol: number) {
  const it = editTarget();
  if (!it) return;
  let before = 0, after = 0, skipped = 0;
  const paths = it.paths.map((p) => {
    if (pathHasCurves(p)) { skipped++; return p; }
    before += p.pts.length;
    const pts = simplifyPts(p.pts, tol, p.closed);
    after += pts.length;
    return { closed: p.closed, pts };
  });
  setPaths(it.id, paths, { nodeSel: [] });
  toast(`Simplified ${before.toLocaleString()} → ${after.toLocaleString()} nodes${skipped ? ` (${skipped} curved path(s) left as is)` : ""}`);
}

export function insertNodeAt(pi: number, seg: number, t: number) {
  const it = editTarget();
  if (!it) return;
  const paths = it.paths.map((p, i) => (i === pi ? fromNodes(insertAt(nodesOf(p), seg, t), p.closed) : p));
  setPaths(it.id, paths, { nodeSel: [nodeKey(pi, seg + 1)] });
}

export function nudgeNodes(dx: number, dy: number) {
  if (!getState().nodeSel.length) return;
  const mv = (q?: Pt) => q && { x: q.x + dx, y: q.y + dy };
  editNodes((nodes, sel, p) => fromNodes(nodes.map((n, i) => (sel.has(i) ? { ...n, x: n.x + dx, y: n.y + dy, in: mv(n.in), out: mv(n.out) } : n)), p.closed));
}

/** Smooth: give selected nodes (or all) smooth handles. Corner: remove their handles. */
export function setNodeKind(kind: "smooth" | "corner") {
  editNodes((nodes, sel, p) => {
    const all = sel.size === 0;
    const out = nodes.map((n, i) => {
      if (!all && !sel.has(i)) return n;
      if (kind === "corner") return { x: n.x, y: n.y };
      return autoSmooth(nodes, i, p.closed);
    });
    return fromNodes(out, p.closed);
  }, true);
}

/** Set an exact node position (moves its handles with it). */
export function moveNodeTo(pi: number, ki: number, x: number, y: number) {
  const it = editTarget();
  if (!it) return;
  const ns = nodesOf(it.paths[pi]);
  const n = ns[ki];
  const dx = x - n.x, dy = y - n.y;
  const mv = (q?: Pt) => q && { x: q.x + dx, y: q.y + dy };
  ns[ki] = { ...n, x, y, in: mv(n.in), out: mv(n.out) };
  setPaths(it.id, it.paths.map((p, i) => (i === pi ? fromNodes(ns, p.closed) : p)));
}

/** Can this item take a corner radius? (closed vector shapes, not ellipses or text) */
export function canRound(it: Item): boolean {
  if (it.kind !== "vector" || it.text) return false;
  if (it.shape) return radiusCapable(it.shape.type);
  // free-form curves keep their own shape; only straight-edged outlines get fillets
  return it.paths.some((p) => p.closed && p.pts.length >= 3) && !it.paths.some(pathHasCurves);
}

export const radiusOf = (it: Item) => (it.kind === "vector" && it.shape ? it.shape.radius : 0);

/** Shapes with a count: polygon sides, star points, and library shapes with one (gear teeth, scallops, spiral
 *  turns). The rail's count box sets it, while drawing and on the selection (the user, 2026-12-10: all of these
 *  shapes must work the same). */
export const hasCount = (type: string | undefined) => type === "polygon" || type === "star" || !!(type && libInfo(type)?.sidesLabel);
/** the count's range: spirals go down to 1 turn, everything else needs 3 */
export const countRange = (type: string) => (type === "spiral" ? { min: 1, max: 30 } : { min: 3, max: 64 });
/** Selected items whose count the rail's box sets. */
export const sidedShapes = (items: Item[]) =>
  items.filter((it): it is VectorItem => it.kind === "vector" && hasCount(it.shape?.type));

/** Set the count on every selected shape that has one, each kept in its own range. */
export function setShapeSides(sides: number) {
  const ids = new Set(getState().selection);
  const doc = getState().doc;
  let changed = false;
  const items = doc.items.map((it) => {
    if (!ids.has(it.id) || !sidedShapes([it]).length) return it;
    const shape = (it as VectorItem).shape!;
    const { min, max } = countRange(shape.type);
    const n = Math.min(max, Math.max(min, Math.round(sides)));
    if (shape.sides === n) return it;
    changed = true;
    const next = { ...shape, sides: n };
    return { ...it, shape: next, paths: shapePaths(next) };
  });
  if (changed) commit({ ...doc, items });
}

/** Set the corner radius on every selected item that supports one. */
export function setCornerRadius(radius: number) {
  const r = Math.max(0, radius);
  const ids = new Set(getState().selection);
  const doc = getState().doc;
  let changed = false;
  const items = doc.items.map((it) => {
    if (!ids.has(it.id) || !canRound(it) || it.kind !== "vector") return it;
    const shape = it.shape ?? pathSpec(it.paths);
    if (!shape) return it;
    changed = true;
    const next = { ...shape, radius: shape.type === "rect" ? Math.min(r, shape.w / 2, shape.h / 2) : r };
    return { ...it, shape: next, paths: shapePaths(next) };
  });
  if (changed) commit({ ...doc, items });
}

/** Replace selected vector shapes' outlines with fitted smooth curves. */
export async function smoothSelection(tolerance: number, cornerAngle = 50) {
  const items = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  if (!items.length) return toast("Select vector shapes to smooth.");
  let before = 0, after = 0;
  const done = new Map<string, Path[]>();
  for (const it of items) {
    const fitted = await api.fitCurves(it.paths, tolerance, cornerAngle);
    before += it.paths.reduce((n, p) => n + (p.nodes?.length ?? p.pts.length), 0);
    after += fitted.reduce((n, p) => n + (p.nodes?.length ?? p.pts.length), 0);
    done.set(it.id, fitted);
  }
  const doc = getState().doc;
  commit({
    ...doc,
    items: doc.items.map((it) => {
      const p = done.get(it.id);
      if (!p || it.kind !== "vector") return it;
      const { shape: _s, ...rest } = it;
      return { ...rest, paths: p };
    }),
  });
  toast(`Smoothed: ${before.toLocaleString()} → ${after.toLocaleString()} nodes (within ${fmtLen(tolerance, getState().units)}).`);
}

export const shapePathsOf = (it: Item): Path[] => (it.kind === "vector" ? it.paths : []);
