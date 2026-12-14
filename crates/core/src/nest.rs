//! Nesting: pack parts by their real outlines into the smallest rectangle.
//!
//! Each part is rasterized (conservatively: every cell its outline touches is
//! taken, and holes are filled so nothing is placed inside a part) at the angles
//! the packing style allows. A layout drops the parts one by one into a strip of
//! some width, each at the angle and spot that keeps its bottom edge highest (then
//! furthest left). Many layouts are tried (strip widths, orders, sets of angles);
//! the one whose rectangle has the smallest area wins, the squarer one when two
//! are as good. The grid leaves more room than asked, so the best few layouts are then
//! closed up with the real outlines (`close_up`): the gap is exactly the margin.
//! Nothing is random: the same parts always pack the same way.
//!
//! Collision tests use per-row prefix sums of the strip's occupancy, so a test
//! costs one lookup per run of cells in the part, and a collision lets the
//! scan jump straight past the blocking cell.

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

use serde::{Deserialize, Serialize};

use crate::model::{Path, Pt};

/// Which way parts may be turned.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum PackStyle {
    /// any angle: along each part's own tightest box, and every 15° from there
    #[default]
    Any,
    /// 0, 90, 180 and 270°
    Right,
    /// as they are
    Keep,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NestOptions {
    /// the room there is (the work area), mm; the packed rectangle is never bigger
    pub area_w: f64,
    pub area_h: f64,
    /// the least distance between any two parts' outlines, mm (0 = touching)
    pub margin: f64,
    pub style: PackStyle,
}

impl Default for NestOptions {
    fn default() -> Self {
        Self { area_w: 400.0, area_h: 400.0, margin: 2.0, style: PackStyle::Any }
    }
}

/// Rotate the part by `rotation` degrees about its bounding-box center, then move it by (dx, dy).
#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    pub rotation: f64,
    pub dx: f64,
    pub dy: f64,
}

/// A part as runs of filled cells per row.
struct Mask {
    w: usize,
    h: usize,
    rows: Vec<Vec<(usize, usize)>>,
    /// where cell (0, 0)'s corner is, in the rotated part's coordinates
    ox: f64,
    oy: f64,
    cells: usize,
}

fn rot(p: Pt, c: Pt, deg: f64) -> Pt {
    let (s, co) = deg.to_radians().sin_cos();
    let (x, y) = (p.x - c.x, p.y - c.y);
    Pt::new(c.x + x * co - y * s, c.y + x * s + y * co)
}

fn center(paths: &[Path]) -> Option<Pt> {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for q in paths.iter().flat_map(|p| p.pts.iter()) {
        x0 = x0.min(q.x);
        y0 = y0.min(q.y);
        x1 = x1.max(q.x);
        y1 = y1.max(q.y);
    }
    (x0 <= x1).then(|| Pt::new((x0 + x1) / 2.0, (y0 + y1) / 2.0))
}

/// Rasterize paths (already rotated) into a filled, hole-free mask, grown by `grow` cells.
fn mask(paths: &[Path], res: f64, grow: usize) -> Option<Mask> {
    let pts = || paths.iter().flat_map(|p| p.pts.iter());
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for q in pts() {
        x0 = x0.min(q.x);
        y0 = y0.min(q.y);
        x1 = x1.max(q.x);
        y1 = y1.max(q.y);
    }
    if x0 > x1 {
        return None;
    }
    // one spare cell all round for the outline, plus the growth
    let pad = 1 + grow;
    let ox = x0 - pad as f64 * res;
    let oy = y0 - pad as f64 * res;
    let w = ((x1 - x0) / res).ceil() as usize + 1 + 2 * pad;
    let h = ((y1 - y0) / res).ceil() as usize + 1 + 2 * pad;
    let mut g = vec![false; w * h];
    let cell = |x: f64, y: f64| (((x - ox) / res).floor() as isize, ((y - oy) / res).floor() as isize);

    // interior: even-odd scanlines through the cell centers
    let mut xs: Vec<f64> = Vec::new();
    for r in 0..h {
        let yc = oy + (r as f64 + 0.5) * res;
        xs.clear();
        for p in paths.iter().filter(|p| p.closed && p.pts.len() >= 3) {
            let n = p.pts.len();
            for i in 0..n {
                let (a, b) = (p.pts[i], p.pts[(i + 1) % n]);
                if (a.y <= yc && b.y > yc) || (b.y <= yc && a.y > yc) {
                    xs.push(a.x + (yc - a.y) * (b.x - a.x) / (b.y - a.y));
                }
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        for pair in xs.chunks_exact(2) {
            let c0 = (((pair[0] - ox) / res) - 0.5).ceil().max(0.0) as usize;
            let c1 = (((pair[1] - ox) / res) - 0.5).floor().min(w as f64 - 1.0);
            if c1 < 0.0 {
                continue;
            }
            for c in c0..=(c1 as usize) {
                g[r * w + c] = true;
            }
        }
    }
    // outline: every cell a segment passes through, and its neighbors
    for p in paths {
        let n = p.pts.len();
        let segs = if p.closed { n } else { n.saturating_sub(1) };
        for i in 0..segs {
            let (a, b) = (p.pts[i], p.pts[(i + 1) % n]);
            let steps = ((a.dist(b) / (res * 0.4)).ceil() as usize).max(1);
            for k in 0..=steps {
                let t = k as f64 / steps as f64;
                let (cx, cy) = cell(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
                for dy in -1..=1 {
                    for dx in -1..=1 {
                        let (x, y) = (cx + dx, cy + dy);
                        if x >= 0 && y >= 0 && (x as usize) < w && (y as usize) < h {
                            g[y as usize * w + x as usize] = true;
                        }
                    }
                }
            }
        }
    }
    // fill holes: anything the outside can't reach is part of the part
    let mut outside = vec![false; w * h];
    let mut stack: Vec<usize> = Vec::new();
    for x in 0..w {
        stack.push(x);
        stack.push((h - 1) * w + x);
    }
    for y in 0..h {
        stack.push(y * w);
        stack.push(y * w + w - 1);
    }
    while let Some(i) = stack.pop() {
        if outside[i] || g[i] {
            continue;
        }
        outside[i] = true;
        let (x, y) = (i % w, i / w);
        if x > 0 { stack.push(i - 1) }
        if x + 1 < w { stack.push(i + 1) }
        if y > 0 { stack.push(i - w) }
        if y + 1 < h { stack.push(i + w) }
    }
    let mut g: Vec<bool> = outside.iter().map(|o| !o).collect();
    // grow by `grow` cells (round brush) for spacing
    if grow > 0 {
        let src = g.clone();
        let r2 = (grow * grow) as isize + grow as isize; // a touch rounder than a true disc
        let offs: Vec<(isize, isize)> = (-(grow as isize)..=grow as isize)
            .flat_map(|dy| (-(grow as isize)..=grow as isize).map(move |dx| (dx, dy)))
            .filter(|(dx, dy)| dx * dx + dy * dy <= r2)
            .collect();
        for y in 0..h {
            for x in 0..w {
                if !src[y * w + x] {
                    continue;
                }
                // only the edge of the shape needs stamping
                let edge = x == 0 || y == 0 || x + 1 == w || y + 1 == h
                    || !src[y * w + x - 1] || !src[y * w + x + 1] || !src[(y - 1) * w + x] || !src[(y + 1) * w + x];
                if !edge {
                    continue;
                }
                for &(dx, dy) in &offs {
                    let (nx, ny) = (x as isize + dx, y as isize + dy);
                    if nx >= 0 && ny >= 0 && (nx as usize) < w && (ny as usize) < h {
                        g[ny as usize * w + nx as usize] = true;
                    }
                }
            }
        }
    }
    // trim empty border rows / columns
    let (mut cx0, mut cy0, mut cx1, mut cy1) = (w, h, 0, 0);
    for y in 0..h {
        for x in 0..w {
            if g[y * w + x] {
                cx0 = cx0.min(x);
                cy0 = cy0.min(y);
                cx1 = cx1.max(x);
                cy1 = cy1.max(y);
            }
        }
    }
    if cx0 > cx1 {
        return None;
    }
    let (mw, mh) = (cx1 - cx0 + 1, cy1 - cy0 + 1);
    let mut rows = Vec::with_capacity(mh);
    let mut cells = 0;
    for y in cy0..=cy1 {
        let mut runs = Vec::new();
        let mut x = cx0;
        while x <= cx1 {
            if g[y * w + x] {
                let s = x;
                while x <= cx1 && g[y * w + x] {
                    x += 1;
                }
                runs.push((s - cx0, x - cx0));
                cells += x - s;
            } else {
                x += 1;
            }
        }
        rows.push(runs);
    }
    Some(Mask { w: mw, h: mh, rows, ox: ox + cx0 as f64 * res, oy: oy + cy0 as f64 * res, cells })
}

/// Sheet occupancy with per-row prefix sums.
struct Sheet {
    w: usize,
    h: usize,
    occ: Vec<Vec<u8>>,
    pre: Vec<Vec<u32>>,
}

impl Sheet {
    fn new(w: usize, h: usize) -> Self {
        Self { w, h, occ: vec![vec![0; w]; h], pre: vec![vec![0; w + 1]; h] }
    }
    fn rebuild(&mut self, y: usize) {
        let (o, p) = (&self.occ[y], &mut self.pre[y]);
        for x in 0..self.w {
            p[x + 1] = p[x] + o[x] as u32;
        }
    }
    fn place(&mut self, m: &Mask, x: usize, y: usize) {
        for (r, runs) in m.rows.iter().enumerate() {
            for &(a, b) in runs {
                for c in &mut self.occ[y + r][x + a..x + b] {
                    *c = 1;
                }
            }
            self.rebuild(y + r);
        }
    }
}

/// A part at one angle.
struct Cand {
    rot: f64,
    solid: Mask,
    grown: Mask,
    /// its exact box there (min x, min y, width, height)
    bx: (f64, f64, f64, f64),
}

/// One way to lay the parts out: a strip width (cells), the order to place them in, and the angles allowed.
struct Trial<'a> {
    width: usize,
    order: &'a [usize],
    set: &'a [Vec<usize>],
    /// how many times over the area counts: plainer angles win when it makes no real difference
    weight: f64,
}

struct Layout {
    placed: Vec<Option<(usize, Placement)>>,
    missed: usize,
    score: f64,
}

fn turned(part: &[Path], c: Pt, deg: f64) -> Vec<Path> {
    part.iter().map(|p| Path::new(p.pts.iter().map(|&q| rot(q, c, deg)).collect(), p.closed)).collect()
}

fn bounds(pts: impl Iterator<Item = Pt>) -> (f64, f64, f64, f64) {
    let b = pts.fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY), |b, q| (b.0.min(q.x), b.1.min(q.y), b.2.max(q.x), b.3.max(q.y)));
    (b.0, b.1, b.2 - b.0, b.3 - b.1)
}

/// The turn (0 up to 90°) that gives the part its smallest box: one side of its hull lies along that box.
fn tightest_angle(part: &[Path]) -> f64 {
    let mut pts: Vec<Pt> = part.iter().flat_map(|p| p.pts.iter().copied()).collect();
    pts.sort_by(|a, b| (a.x, a.y).partial_cmp(&(b.x, b.y)).unwrap());
    let mut hull: Vec<Pt> = Vec::new();
    for pass in 0..2 {
        let start = hull.len();
        for k in 0..pts.len() {
            let q = if pass == 0 { pts[k] } else { pts[pts.len() - 1 - k] };
            while hull.len() >= start + 2 {
                let (a, b) = (hull[hull.len() - 2], hull[hull.len() - 1]);
                if (b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x) > 0.0 { break }
                hull.pop();
            }
            hull.push(q);
        }
        hull.pop();
    }
    let area = |deg: f64| { let b = bounds(hull.iter().map(|&q| rot(q, Pt::new(0.0, 0.0), deg))); b.2 * b.3 };
    let mut best = (area(0.0) * 0.999, 0.0); // straight already: leave it
    for i in 0..hull.len() {
        let (a, b) = (hull[i], hull[(i + 1) % hull.len()]);
        let deg = (-(b.y - a.y).atan2(b.x - a.x).to_degrees()).rem_euclid(90.0);
        let v = area(deg);
        if v < best.0 { best = (v, deg) }
    }
    best.1
}

/// Place each part (a list of flattened paths) so that together they take the smallest rectangle, whose top-left corner
/// is about 0, 0; None = no room for it.
pub fn nest(parts: &[Vec<Path>], o: &NestOptions) -> Vec<Option<Placement>> {
    let none = || vec![None; parts.len()];
    if o.area_w <= 0.0 || o.area_h <= 0.0 {
        return none();
    }
    let gap = o.margin.max(0.0);
    let centers: Vec<(usize, Pt)> = parts.iter().enumerate().filter_map(|(i, p)| center(p).map(|c| (i, c))).collect();
    if centers.is_empty() {
        return none();
    }
    // the angles to try, and the sets of them a layout may use: the plainest first
    let angles: Vec<Vec<f64>> = centers.iter().map(|&(i, _)| match o.style {
        PackStyle::Keep => vec![0.0],
        PackStyle::Right => (0..4).map(|k| k as f64 * 90.0).collect(),
        PackStyle::Any => {
            let base = tightest_angle(&parts[i]);
            (0..4).map(|k| k as f64 * 90.0).chain((0..4).map(|k| base + k as f64 * 90.0))
                .chain((0..24).filter(|k| k % 6 != 0).map(|k| (base + k as f64 * 15.0) % 360.0)).collect()
        }
    }).collect();
    let set_sizes: &[std::ops::Range<usize>] = match o.style {
        PackStyle::Keep => &[0..1],
        PackStyle::Right => &[0..1, 0..4],
        PackStyle::Any => &[0..1, 0..4, 4..8, 4..26],
    };
    // a grid cell: fine beside the parts, however big the work area is
    let boxes: Vec<(f64, f64)> = centers.iter().zip(&angles).map(|(&(i, c), a)| {
        let deg = if a.len() > 8 { a[4] } else { 0.0 };
        let b = bounds(turned(&parts[i], c, deg).iter().flat_map(|p| p.pts.iter().copied()));
        (b.2 + gap, b.3 + gap)
    }).collect();
    let total: f64 = boxes.iter().map(|b| b.0 * b.1).sum();
    let res = (total.min(o.area_w * o.area_h).sqrt() / 400.0).clamp(0.1, 2.0);
    let grow = (gap / res).ceil() as usize;

    let work: Vec<(usize, f64)> = angles.iter().enumerate().flat_map(|(k, a)| a.iter().map(move |&d| (k, d))).collect();
    let made = in_parallel(work.len(), |w| {
        let (k, deg) = work[w];
        let (i, c) = centers[k];
        let rp = turned(&parts[i], c, deg);
        let bx = bounds(rp.iter().flat_map(|p| p.pts.iter().copied()));
        Some(Cand { rot: deg % 360.0, solid: mask(&rp, res, 0)?, grown: mask(&rp, res, grow)?, bx })
    });
    let mut made = made.into_iter();
    let cands: Vec<Vec<Cand>> = angles.iter().map(|a| made.by_ref().take(a.len()).flatten().collect()).collect();

    // which angles each set allows, and the orders: biggest first, longest first
    let sets: Vec<Vec<Vec<usize>>> = set_sizes.iter().map(|r| cands.iter().map(|c| r.clone().filter(|&k| k < c.len()).collect()).collect()).collect();
    let order_by = |key: &dyn Fn(usize) -> f64| {
        let mut v: Vec<usize> = (0..cands.len()).filter(|&k| !cands[k].is_empty()).collect();
        v.sort_by(|&a, &b| key(b).partial_cmp(&key(a)).unwrap());
        v
    };
    let mut orders = vec![order_by(&|k| cands[k][0].solid.cells as f64), order_by(&|k| boxes[k].0.max(boxes[k].1))];
    orders.dedup();

    // With slack first: the grid rounds sizes up, so parts that just fit the work area would be refused. Closing up
    // takes that out again, and what's still too big then doesn't count.
    let across = (cands.len() as f64).sqrt().ceil() as usize;
    let shapes: Vec<Vec<Option<Outline>>> = cands.iter().map(|c| c.iter().map(|_| None).collect()).collect();
    let shapes = std::sync::Mutex::new(shapes);
    let mut win: Option<Layout> = None;
    for slack in [4 * across + 4, 4, 0] {
        let (full_w, full_h) = ((o.area_w / res).floor() as usize + slack, (o.area_h / res).floor() as usize + slack);
        let mut trials = Vec::new();
        for (si, set) in sets.iter().enumerate() {
            // from the narrowest strip the parts fit in to all of them in a row
            let least = cands.iter().enumerate().filter_map(|(k, c)| set[k].iter().map(|&j| c[j].solid.w).min()).filter(|&w| w <= full_w).max().unwrap_or(1);
            let row: usize = cands.iter().enumerate().filter_map(|(k, c)| set[k].iter().map(|&j| c[j].solid.w + grow).max()).sum();
            let ideal = total.sqrt() / res;
            let mut widths: Vec<usize> = (0..20).map(|k| (ideal * 0.5 * 1.1f64.powi(k)) as usize).chain([least, row, full_w]).map(|w| w.clamp(least.min(full_w), row.max(least).min(full_w))).collect();
            widths.sort_unstable();
            widths.dedup();
            for order in &orders {
                for &width in &widths {
                    trials.push(Trial { width, order, set, weight: 1.0 + 0.002 * si as f64 });
                }
            }
        }
        // the best whole layout so far, so hopeless ones stop early. Only those within `CLOSE` of it are looked at
        // below, and they never stop early, so the result is always the same
        let best = AtomicU64::new(f64::INFINITY.to_bits());
        let found = in_parallel(trials.len(), |t| {
            let l = lay_out(&trials[t], &cands, full_h, res, gap, &best)?;
            if l.missed == 0 {
                best.fetch_min(l.score.to_bits(), Ordering::Relaxed); // positive numbers' bits sort as the numbers do
            }
            Some((l, trials[t].weight))
        });
        // fewest parts left over, then the smallest; the first of equals
        let mut found: Vec<(Layout, f64)> = found.into_iter().flatten().collect();
        found.sort_by(|a, b| (a.0.missed, a.0.score).partial_cmp(&(b.0.missed, b.0.score)).unwrap());
        let Some((missed, score)) = found.first().map(|(l, _)| (l.missed, l.score)) else { continue };
        found.retain(|(l, _)| l.missed == missed && l.score <= score * CLOSE);
        found.truncate(16);
        // each closed up both ways round
        let closed = in_parallel(found.len() * 2, |n| {
            let (l, weight) = &found[n / 2];
            let mut at: Vec<(usize, Outline, (f64, f64))> = Vec::new();
            for (k, p) in l.placed.iter().enumerate() {
                let Some((ci, p)) = p else { continue };
                let known = shapes.lock().unwrap()[k][*ci].clone();
                let shape = known.unwrap_or_else(|| {
                    let made = Outline::new(&turned(&parts[centers[k].0], centers[k].1, cands[k][*ci].rot));
                    shapes.lock().unwrap()[k][*ci] = Some(made.clone());
                    made
                });
                at.push((k, shape, (p.dx, p.dy)));
            }
            close_up(&mut at, gap, n % 2 == 1);
            let used = at.iter().fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY), |u, (_, s, d)| {
                (u.0.min(s.bx.0 + d.0), u.1.min(s.bx.1 + d.1), u.2.max(s.bx.2 + d.0), u.3.max(s.bx.3 + d.1))
            });
            if used.2 - used.0 > o.area_w + 1e-3 || used.3 - used.1 > o.area_h + 1e-3 {
                return None;
            }
            let mut placed = l.placed.clone();
            for (k, _, d) in &at {
                if let Some((_, p)) = &mut placed[*k] {
                    (p.dx, p.dy) = *d;
                }
            }
            Some(Layout { placed, missed: l.missed, score: score_of(used, gap, *weight) })
        });
        for l in closed.into_iter().flatten() {
            if win.as_ref().map_or(true, |w| (l.missed, l.score) < (w.missed, w.score)) {
                win = Some(l);
            }
        }
        if win.as_ref().is_some_and(|w| w.missed == 0) {
            break;
        }
    }
    let mut out = none();
    for (k, p) in win.iter().flat_map(|l| l.placed.iter().enumerate()) {
        out[centers[k].0] = p.map(|(_, p)| p);
    }
    out
}

/// How near the best a layout must be, on the grid, to be closed up and compared exactly.
const CLOSE: f64 = 1.08;

/// How good a layout is (less is better): its area with the gap counted in, so a long row isn't "smaller" than a block
/// of the same parts; a block wins a near tie.
fn score_of(u: (f64, f64, f64, f64), gap: f64, weight: f64) -> f64 {
    let (w, h) = (u.2 - u.0 + gap, u.3 - u.1 + gap);
    w * h * weight * (1.0 + 0.004 * (w.max(h) / w.min(h).max(1e-6) - 1.0).min(5.0))
}

/// A turned part's real outline.
#[derive(Clone)]
struct Outline {
    segs: std::sync::Arc<Vec<(Pt, Pt)>>,
    /// its points, sorted along x and along y
    by_x: std::sync::Arc<Vec<Pt>>,
    by_y: std::sync::Arc<Vec<Pt>>,
    /// min x, min y, max x, max y
    bx: (f64, f64, f64, f64),
}

impl Outline {
    fn new(paths: &[Path]) -> Self {
        let mut segs = Vec::new();
        let mut pts: Vec<Pt> = Vec::new();
        for p in paths.iter().filter(|p| !p.pts.is_empty()) {
            pts.extend(&p.pts);
            segs.extend(p.pts.windows(2).map(|w| (w[0], w[1])));
            if p.closed || p.pts.len() == 1 {
                segs.push((p.pts[p.pts.len() - 1], p.pts[0]));
            }
        }
        let b = bounds(pts.iter().copied());
        let sorted = |key: fn(&Pt) -> f64| { let mut v = pts.clone(); v.sort_by(|a, b| key(a).partial_cmp(&key(b)).unwrap()); std::sync::Arc::new(v) };
        Self { by_x: sorted(|p| p.x), by_y: sorted(|p| p.y), segs: std::sync::Arc::new(segs), bx: (b.0, b.1, b.0 + b.2, b.1 + b.3) }
    }
}

/// Where the line across at `q` runs through everything within `r` of the segment a–b: (from, to) along it.
/// Points are (along, across).
fn through(q: f64, a: (f64, f64), b: (f64, f64), r: f64) -> Option<(f64, f64)> {
    let mut hit: Option<(f64, f64)> = None;
    let mut add = |s: f64| hit = Some(hit.map_or((s, s), |h| (h.0.min(s), h.1.max(s))));
    for c in [a, b] {
        let d = r * r - (q - c.1) * (q - c.1);
        if d > 0.0 {
            add(c.0 - d.sqrt());
            add(c.0 + d.sqrt());
        }
    }
    let (ds, dq) = (b.0 - a.0, b.1 - a.1);
    let len = ds.hypot(dq);
    if len > 0.0 && dq != 0.0 {
        for side in [-r, r] {
            let (os, oq) = (-dq / len * side, ds / len * side);
            let u = (q - a.1 - oq) / dq;
            if (0.0..=1.0).contains(&u) {
                add(a.0 + os + u * ds);
            }
        }
    }
    hit
}

/// How far part `i` can slide up (or left) before it's at the gap from another part, or at the edge.
fn slide(at: &[(usize, Outline, (f64, f64))], i: usize, gap: f64, up: bool) -> f64 {
    let (_, me, d) = &at[i];
    // (along, across), along growing the way it slides
    let turn = |p: Pt, d: (f64, f64)| if up { (-(p.y + d.1), p.x + d.0) } else { (-(p.x + d.0), p.y + d.1) };
    let boxed = |o: &Outline, d: (f64, f64)| if up { (-(o.bx.3 + d.1), -(o.bx.1 + d.1), o.bx.0 + d.0, o.bx.2 + d.0) } else { (-(o.bx.2 + d.0), -(o.bx.0 + d.0), o.bx.1 + d.1, o.bx.3 + d.1) };
    let mine = boxed(me, *d);
    let mut room = -mine.1; // to the edge
    for (j, (_, other, od)) in at.iter().enumerate() {
        let its = boxed(other, *od);
        if j == i || its.1 + gap < mine.0 || its.0 - gap - mine.1 >= room || its.3 + gap < mine.2 || its.2 - gap > mine.3 {
            continue;
        }
        // the first time two outlines come within the gap, it's a corner of one and a side of the other
        for (pts, pd, segs, sd, mine_moves) in [(me, d, other, od, true), (other, od, me, d, false)] {
            let sorted = if up { &pts.by_x } else { &pts.by_y };
            let across = |p: &Pt| if up { p.x + pd.0 } else { p.y + pd.1 };
            for &(a, b) in segs.segs.iter() {
                let (a, b) = (turn(a, *sd), turn(b, *sd));
                let (lo, hi) = (a.1.min(b.1) - gap, a.1.max(b.1) + gap);
                let from = sorted.partition_point(|p| across(p) < lo);
                for p in sorted[from..].iter().take_while(|p| across(p) <= hi) {
                    let v = turn(*p, *pd);
                    let Some((near, far)) = through(v.1, a, b, gap) else { continue };
                    if mine_moves && near >= v.0 {
                        room = room.min(near - v.0);
                    } else if !mine_moves && far <= v.0 {
                        room = room.min(v.0 - far);
                    }
                }
            }
        }
    }
    room
}

/// Slide every part up and left until its real outline is the gap away from another's, or at the edge.
fn close_up(at: &mut [(usize, Outline, (f64, f64))], gap: f64, left_first: bool) {
    // parts that touch are a hair apart (10 nm), so they can still slide along each other
    let gap = gap.max(1e-5);
    const HAIR: f64 = 1e-7;
    for round in 0..40 {
        let mut most: f64 = 0.0;
        for turn in 0..2 {
            let up = (turn == 0) != left_first;
            // the furthest ahead go first, making room for the rest
            let mut order: Vec<usize> = (0..at.len()).collect();
            let ahead = |i: usize| if up { at[i].1.bx.1 + at[i].2.1 } else { at[i].1.bx.0 + at[i].2.0 };
            order.sort_by(|&a, &b| ahead(a).partial_cmp(&ahead(b)).unwrap());
            for i in order {
                let by = slide(at, i, gap, up) - HAIR;
                if by > 0.0 {
                    if up { at[i].2.1 -= by } else { at[i].2.0 -= by }
                    most = most.max(by);
                }
            }
        }
        if most < 1e-3 && round > 0 {
            break;
        }
    }
}

/// Run `n` jobs over the computer's cores; results in order.
fn in_parallel<T: Send>(n: usize, f: impl Fn(usize) -> Option<T> + Sync) -> Vec<Option<T>> {
    let next = AtomicUsize::new(0);
    let threads = std::thread::available_parallelism().map_or(4, |c| c.get()).min(n.max(1));
    let mut out: Vec<Option<T>> = (0..n).map(|_| None).collect();
    let parts: Vec<Vec<(usize, Option<T>)>> = std::thread::scope(|s| {
        let hs: Vec<_> = (0..threads).map(|_| s.spawn(|| {
            let mut mine = Vec::new();
            loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= n { return mine }
                mine.push((i, f(i)));
            }
        })).collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    for (i, v) in parts.into_iter().flatten() {
        out[i] = v;
    }
    out
}

/// One layout on the grid; None if it can't come near `best`.
fn lay_out(t: &Trial, cands: &[Vec<Cand>], full_h: usize, res: f64, gap: f64, best: &AtomicU64) -> Option<Layout> {
    let mut sheet = Sheet::new(t.width, full_h);
    let mut placed = vec![None; cands.len()];
    let mut missed = 0;
    let mut used = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &k in t.order {
        let mut spot: Option<(usize, usize, usize, usize)> = None; // (bottom, x, cand, y)
        for &ci in &t.set[k] {
            let c = &cands[k][ci];
            // test with the grown mask (keeps the gap), but the strip's edge only limits the solid part
            let g = (c.grown.w.saturating_sub(c.solid.w)) / 2;
            let lowest = spot.map_or(full_h, |b| b.0);
            if let Some((x, y)) = first_fit_grown(&sheet, &c.grown, &c.solid, g, lowest) {
                let bottom = y + c.solid.h;
                if spot.map_or(true, |b| (bottom, x) < (b.0, b.1)) {
                    spot = Some((bottom, x, ci, y));
                }
            }
        }
        let Some((_, x, ci, y)) = spot else { missed += 1; continue };
        let c = &cands[k][ci];
        sheet.place(&c.solid, x, y);
        // the solid mask's corner lands on cell (x, y)
        let p = Placement { rotation: c.rot, dx: x as f64 * res - c.solid.ox, dy: y as f64 * res - c.solid.oy };
        let (bx, by) = (c.bx.0 + p.dx, c.bx.1 + p.dy);
        used = (used.0.min(bx), used.1.min(by), used.2.max(bx + c.bx.2), used.3.max(by + c.bx.3));
        placed[k] = Some((ci, p));
        // the area only grows (its shape penalty may shrink, so that's left out here)
        if (used.2 - used.0 + gap) * (used.3 - used.1 + gap) * t.weight > f64::from_bits(best.load(Ordering::Relaxed)) * (CLOSE + 0.02) {
            return None;
        }
    }
    if placed.iter().all(|p| p.is_none()) {
        return None;
    }
    Some(Layout { placed, missed, score: score_of(used, gap, t.weight) })
}

/// First spot (bottom edge no lower than `lowest`) where the grown mask is clear of other parts and the solid mask is on the sheet.
/// The grown mask may hang `g` cells over the sheet edge (the gap only matters between parts).
fn first_fit_grown(sheet: &Sheet, grown: &Mask, solid: &Mask, g: usize, lowest: usize) -> Option<(usize, usize)> {
    let deep = sheet.h.min(lowest);
    if solid.w > sheet.w || solid.h > deep {
        return None;
    }
    // the grown mask is the solid one plus g cells all round (same grid), so it
    // sits g cells up and left of the solid core
    for y in 0..=(deep - solid.h) {
        let mut x = 0;
        while x + solid.w <= sheet.w {
            match test_padded(sheet, grown, x, y, g) {
                Ok(()) => return Some((x, y)),
                Err(nx) => x = nx.max(x + 1),
            }
        }
    }
    None
}

/// Test a grown mask whose solid core would sit at (x, y); cells off the sheet count as free.
fn test_padded(sheet: &Sheet, m: &Mask, x: usize, y: usize, g: usize) -> Result<(), usize> {
    for (r, runs) in m.rows.iter().enumerate() {
        let yy = y as isize + r as isize - g as isize;
        if yy < 0 || yy as usize >= sheet.h {
            continue;
        }
        let p = &sheet.pre[yy as usize];
        for &(a, b) in runs {
            let lo = (x as isize + a as isize - g as isize).max(0) as usize;
            let hi = ((x as isize + b as isize - g as isize).max(0) as usize).min(sheet.w);
            if hi <= lo {
                continue;
            }
            if p[hi] - p[lo] > 0 {
                let target = p[hi];
                let (mut l, mut h) = (lo, hi);
                while h - l > 1 {
                    let mid = (l + h) / 2;
                    if p[mid] < target { l = mid } else { h = mid }
                }
                // shift so this run starts just past the blocking cell
                let nx = (l as isize + 1 - a as isize + g as isize).max(x as isize + 1) as usize;
                return Err(nx);
            }
        }
    }
    Ok(())
}
