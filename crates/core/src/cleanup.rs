//! Clean-up for imported artwork: join broken outlines, and remove lines that
//! would be cut twice.
//!
//! * `join` welds open paths whose ends touch (within a tolerance) into longer
//!   runs, closing any that come back to their start. Curves keep their nodes.
//! * `dedupe` removes whole paths that repeat an earlier one (either
//!   direction, any start point), then trims straight runs that lie on top of
//!   an earlier path's — the shared edge of two touching rectangles, say — so
//!   every line is cut once. Paths that overlap nothing are left untouched.

use std::collections::HashMap;

use serde::Serialize;

use crate::import::{chain, node, to_path, Piece};
use crate::model::{Path, Pt};

#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CleanReport {
    pub paths_before: usize,
    pub paths_after: usize,
    pub open_before: usize,
    pub open_after: usize,
    /// dedupe: whole paths removed
    pub duplicates_removed: usize,
    /// dedupe: mm of overlapping line trimmed
    pub overlap_mm: f64,
}

fn to_piece(p: &Path) -> Piece {
    let nodes = match &p.nodes {
        Some(n) if !n.is_empty() => n.clone(),
        _ => p.pts.iter().map(|&q| node(q)).collect(),
    };
    Piece { nodes, closed: p.closed }
}

/// Join touching open paths. Closed paths pass through unchanged.
pub fn join(paths: &[Path], tol: f64) -> (Vec<Path>, CleanReport) {
    let pieces: Vec<Piece> = paths.iter().filter(|p| p.pts.len() >= 2).map(to_piece).collect();
    let joined: Vec<Path> = chain(pieces, tol.max(1e-6)).iter().map(to_path).collect();
    let rep = CleanReport {
        paths_before: paths.len(),
        paths_after: joined.len(),
        open_before: paths.iter().filter(|p| !p.closed).count(),
        open_after: joined.iter().filter(|p| !p.closed).count(),
        ..Default::default()
    };
    (joined, rep)
}

/// The points of a path as a loop / run, for comparing paths.
fn pts_of(p: &Path) -> Vec<Pt> {
    let mut v = p.pts.clone();
    if p.closed && v.len() > 1 && v[0].dist(*v.last().unwrap()) < 1e-9 {
        v.pop();
    }
    v
}

/// Same shape, either direction, any start point (closed), within tol.
fn same_path(a: &Path, b: &Path, tol: f64) -> bool {
    if a.closed != b.closed {
        return false;
    }
    let (pa, pb) = (pts_of(a), pts_of(b));
    let n = pa.len();
    if n != pb.len() || n == 0 {
        return false;
    }
    let eq = |off: usize, rev: bool| (0..n).all(|i| {
        let j = if rev { (off + n - i) % n } else { (off + i) % n };
        pa[i].dist(pb[j]) <= tol
    });
    if !a.closed {
        return eq(0, false) || (0..n).all(|i| pa[i].dist(pb[n - 1 - i]) <= tol);
    }
    (0..n).filter(|&off| pa[0].dist(pb[off]) <= tol).any(|off| eq(off, false) || eq(off, true))
}

struct Seg {
    a: Pt,
    b: Pt,
}

/// Grid of segments for "what's near here" lookups.
struct SegGrid {
    cell: f64,
    map: HashMap<(i64, i64), Vec<usize>>,
    segs: Vec<Seg>,
}

impl SegGrid {
    fn new(cell: f64) -> Self {
        Self { cell, map: HashMap::new(), segs: Vec::new() }
    }
    fn cells(&self, a: Pt, b: Pt, pad: f64) -> impl Iterator<Item = (i64, i64)> {
        let c = self.cell;
        let (x0, x1) = (((a.x.min(b.x) - pad) / c).floor() as i64, ((a.x.max(b.x) + pad) / c).floor() as i64);
        let (y0, y1) = (((a.y.min(b.y) - pad) / c).floor() as i64, ((a.y.max(b.y) + pad) / c).floor() as i64);
        (x0..=x1).flat_map(move |x| (y0..=y1).map(move |y| (x, y)))
    }
    fn add(&mut self, a: Pt, b: Pt) {
        let i = self.segs.len();
        self.segs.push(Seg { a, b });
        let cells: Vec<_> = self.cells(a, b, 0.0).collect();
        for k in cells {
            self.map.entry(k).or_default().push(i);
        }
    }
    /// Parts of a→b (as 0..1 intervals) lying on earlier segments.
    fn covered(&self, a: Pt, b: Pt, tol: f64) -> Vec<(f64, f64)> {
        let len = a.dist(b);
        if len < 1e-9 {
            return vec![];
        }
        let (ux, uy) = ((b.x - a.x) / len, (b.y - a.y) / len);
        let off_line = |p: Pt| ((p.x - a.x) * uy - (p.y - a.y) * ux).abs();
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for k in self.cells(a, b, tol) {
            for &i in self.map.get(&k).map(|v| v.as_slice()).unwrap_or(&[]) {
                if !seen.insert(i) {
                    continue;
                }
                let s = &self.segs[i];
                if off_line(s.a) > tol || off_line(s.b) > tol {
                    continue;
                }
                let t = |p: Pt| ((p.x - a.x) * ux + (p.y - a.y) * uy) / len;
                let (t0, t1) = { let (p, q) = (t(s.a), t(s.b)); (p.min(q), p.max(q)) };
                let (lo, hi) = (t0.max(0.0), t1.min(1.0));
                if hi - lo > tol / len {
                    out.push((lo, hi));
                }
            }
        }
        out
    }
}

/// Remove repeated paths and trim lines lying on earlier ones.
pub fn dedupe(paths: &[Path], tol: f64) -> (Vec<Path>, CleanReport) {
    let tol = tol.max(1e-6);
    let mut rep = CleanReport { paths_before: paths.len(), open_before: paths.iter().filter(|p| !p.closed).count(), ..Default::default() };
    // 1. whole duplicates (cheap check on bounding boxes first)
    let bbox = |p: &Path| p.pts.iter().fold((f64::MAX, f64::MAX, f64::MIN, f64::MIN), |b, q| (b.0.min(q.x), b.1.min(q.y), b.2.max(q.x), b.3.max(q.y)));
    let mut kept: Vec<Path> = Vec::new();
    let mut boxes: Vec<(f64, f64, f64, f64)> = Vec::new();
    for p in paths.iter().filter(|p| p.pts.len() >= 2) {
        let b = bbox(p);
        let dup = kept.iter().zip(&boxes).any(|(k, kb)| {
            (b.0 - kb.0).abs() <= tol && (b.1 - kb.1).abs() <= tol && (b.2 - kb.2).abs() <= tol && (b.3 - kb.3).abs() <= tol && same_path(p, k, tol)
        });
        if dup {
            rep.duplicates_removed += 1;
        } else {
            kept.push(p.clone());
            boxes.push(b);
        }
    }
    // 2. overlapping straight runs: trim later paths where they lie on earlier ones
    let span = boxes.iter().fold(0.0f64, |m, b| m.max(b.2 - b.0).max(b.3 - b.1));
    let mut grid = SegGrid::new((span / 64.0).max(1.0));
    let mut out: Vec<Path> = Vec::new();
    for p in kept {
        let pts = &p.pts;
        let n = pts.len();
        let segs = if p.closed { n } else { n - 1 };
        let mut pieces: Vec<Vec<Pt>> = Vec::new();
        let mut cur: Vec<Pt> = Vec::new();
        let mut trimmed = false;
        for i in 0..segs {
            let (a, b) = (pts[i], pts[(i + 1) % n]);
            let mut cov = grid.covered(a, b, tol);
            cov.sort_by(|x, y| x.0.partial_cmp(&y.0).unwrap());
            // free intervals = [0,1] minus the covered ones
            let mut free = Vec::new();
            let mut t = 0.0;
            for (lo, hi) in cov {
                if lo > t {
                    free.push((t, lo));
                }
                t = t.max(hi);
            }
            if t < 1.0 {
                free.push((t, 1.0));
            }
            let at = |u: f64| Pt::new(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u);
            let len = a.dist(b);
            let covered_len: f64 = len * (1.0 - free.iter().map(|f| f.1 - f.0).sum::<f64>());
            if covered_len > tol {
                trimmed = true;
                rep.overlap_mm += covered_len;
            }
            for (k, &(lo, hi)) in free.iter().enumerate() {
                if (hi - lo) * len <= tol {
                    continue;
                }
                let (s, e) = (at(lo), at(hi));
                // continue the current run only if this free piece starts where it ended
                if !(k == 0 && lo <= 1e-12 && cur.last().map_or(false, |l| l.dist(s) < 1e-9)) {
                    if cur.len() >= 2 {
                        pieces.push(std::mem::take(&mut cur));
                    }
                    cur = vec![s];
                }
                cur.push(e);
                if hi < 1.0 - 1e-12 {
                    pieces.push(std::mem::take(&mut cur));
                }
            }
        }
        if cur.len() >= 2 {
            pieces.push(cur);
        }
        for i in 0..segs {
            grid.add(pts[i], pts[(i + 1) % n]);
        }
        if !trimmed {
            out.push(p);
            continue;
        }
        // what's left of this path, rejoined into runs
        let left: Vec<Piece> = pieces.into_iter().map(|v| Piece { nodes: v.into_iter().map(node).collect(), closed: false }).collect();
        out.extend(chain(left, tol).iter().map(to_path));
    }
    rep.paths_after = out.len();
    rep.open_after = out.iter().filter(|p| !p.closed).count();
    (out, rep)
}
