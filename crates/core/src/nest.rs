//! Nesting: pack parts onto a sheet by their real outlines.
//!
//! Each part is rasterised (conservatively: every cell its outline touches is
//! taken, and holes are filled so nothing is placed inside a part) at a few
//! rotations. Parts go largest first, each at the rotation and spot that keeps
//! its bottom edge highest on the sheet (then furthest left) — a bottom-left
//! fill in design space, where y grows toward the front of the bed.
//!
//! Collision tests use per-row prefix sums of the sheet's occupancy, so a test
//! costs one lookup per run of cells in the part, and a collision lets the
//! scan jump straight past the blocking cell.

use serde::{Deserialize, Serialize};

use crate::model::{Path, Pt};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NestOptions {
    /// sheet rectangle, design mm
    pub sheet_x: f64,
    pub sheet_y: f64,
    pub sheet_w: f64,
    pub sheet_h: f64,
    /// keep-out border inside the sheet, mm
    pub margin: f64,
    /// minimum gap between parts, mm
    pub spacing: f64,
    /// how many rotations to try: 1 (none), 2 (0/180), 4 (90° steps), 8 (45° steps)…
    pub rotations: u32,
    /// grid cell, mm (0 = automatic)
    pub resolution: f64,
    /// nest inside this shape instead of the rectangle (an offcut / scrap);
    /// its holes are kept clear, and the margin is measured from its edges
    pub sheet_outline: Vec<Path>,
}

impl Default for NestOptions {
    fn default() -> Self {
        Self { sheet_x: 0.0, sheet_y: 0.0, sheet_w: 400.0, sheet_h: 400.0, margin: 2.0, spacing: 2.0, rotations: 4, resolution: 0.0, sheet_outline: Vec::new() }
    }
}

/// Rotate the part by `rotation` degrees about its bounding-box centre, then move it by (dx, dy).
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

fn centre(paths: &[Path]) -> Option<Pt> {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for q in paths.iter().flat_map(|p| p.pts.iter()) {
        x0 = x0.min(q.x);
        y0 = y0.min(q.y);
        x1 = x1.max(q.x);
        y1 = y1.max(q.y);
    }
    (x0 <= x1).then(|| Pt::new((x0 + x1) / 2.0, (y0 + y1) / 2.0))
}

/// Rasterise paths (already rotated) into a filled, hole-free mask, grown by `grow` cells.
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

    // interior: even-odd scanlines through the cell centres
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
    // outline: every cell a segment passes through, and its neighbours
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

fn centre_box(paths: &[Path]) -> Option<(f64, f64, f64, f64)> {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for q in paths.iter().flat_map(|p| p.pts.iter()) {
        x0 = x0.min(q.x);
        y0 = y0.min(q.y);
        x1 = x1.max(q.x);
        y1 = y1.max(q.y);
    }
    (x0 < x1 && y0 < y1).then_some((x0, y0, x1, y1))
}

/// Mark every cell that isn't wholly inside the scrap (even-odd, so its holes
/// count as outside) as taken. Cells the edge passes through are taken too.
fn block_outside(sheet: &mut Sheet, outline: &[Path], sx: f64, sy: f64, res: f64) {
    let mut xs: Vec<f64> = Vec::new();
    for r in 0..sheet.h {
        let yc = sy + (r as f64 + 0.5) * res;
        xs.clear();
        for p in outline {
            let n = p.pts.len();
            for i in 0..n {
                let (a, b) = (p.pts[i], p.pts[(i + 1) % n]);
                if (a.y <= yc && b.y > yc) || (b.y <= yc && a.y > yc) {
                    xs.push(a.x + (yc - a.y) * (b.x - a.x) / (b.y - a.y));
                }
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        for c in 0..sheet.w {
            let xc = sx + (c as f64 + 0.5) * res;
            let inside = xs.iter().filter(|&&x| x < xc).count() % 2 == 1;
            if !inside {
                sheet.occ[r][c] = 1;
            }
        }
    }
    // the edge itself, with a cell either side
    for p in outline {
        let n = p.pts.len();
        for i in 0..n {
            let (a, b) = (p.pts[i], p.pts[(i + 1) % n]);
            let steps = ((a.dist(b) / (res * 0.4)).ceil() as usize).max(1);
            for k in 0..=steps {
                let t = k as f64 / steps as f64;
                let (x, y) = (a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
                let (cx, cy) = (((x - sx) / res).floor() as isize, ((y - sy) / res).floor() as isize);
                for dy in -1..=1 {
                    for dx in -1..=1 {
                        let (xx, yy) = (cx + dx, cy + dy);
                        if xx >= 0 && yy >= 0 && (xx as usize) < sheet.w && (yy as usize) < sheet.h {
                            sheet.occ[yy as usize][xx as usize] = 1;
                        }
                    }
                }
            }
        }
    }
    for r in 0..sheet.h {
        sheet.rebuild(r);
    }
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

/// Grid cell to use for a sheet when the caller leaves it automatic.
pub fn auto_resolution(o: &NestOptions) -> f64 {
    if o.resolution > 0.0 {
        return o.resolution;
    }
    ((o.sheet_w * o.sheet_h).sqrt() / 700.0).clamp(0.2, 2.0)
}

/// Place each part (a list of flattened paths) on the sheet; None = didn't fit.
pub fn nest(parts: &[Vec<Path>], o: &NestOptions) -> Vec<Option<Placement>> {
    let mut out = vec![None; parts.len()];
    // a scrap outline: pull it in by the margin; its bounding box becomes the grid
    let usable: Vec<Path> = {
        let closed: Vec<Path> = o.sheet_outline.iter().filter(|p| p.closed && p.pts.len() >= 3).cloned().collect();
        if closed.is_empty() || o.margin <= 0.0 { closed } else { crate::shapes::offset(&closed, -o.margin, true) }
    };
    if !o.sheet_outline.is_empty() && usable.is_empty() {
        return out; // the margin swallowed the whole scrap
    }
    let (sx, sy, inner_w, inner_h) = match centre_box(&usable) {
        Some((x0, y0, x1, y1)) => (x0, y0, x1 - x0, y1 - y0),
        None => (o.sheet_x + o.margin, o.sheet_y + o.margin, o.sheet_w - 2.0 * o.margin, o.sheet_h - 2.0 * o.margin),
    };
    if inner_w <= 0.0 || inner_h <= 0.0 {
        return out;
    }
    let res = auto_resolution(&NestOptions { sheet_w: inner_w, sheet_h: inner_h, ..o.clone() });
    let mut sheet = Sheet::new((inner_w / res).floor() as usize, (inner_h / res).floor() as usize);
    if !usable.is_empty() {
        block_outside(&mut sheet, &usable, sx, sy, res);
    }
    let grow = (o.spacing.max(0.0) / res).ceil() as usize;
    let n_rot = o.rotations.max(1);

    struct Cand {
        rot: f64,
        solid: Mask,
        grown: Mask,
    }
    // masks for every part and rotation
    let mut prepared: Vec<(usize, Vec<Cand>)> = Vec::new();
    for (i, part) in parts.iter().enumerate() {
        let Some(c) = centre(part) else { continue };
        let mut cands = Vec::new();
        for k in 0..n_rot {
            let deg = 360.0 * k as f64 / n_rot as f64;
            let rp: Vec<Path> = part.iter().map(|p| Path::new(p.pts.iter().map(|&q| rot(q, c, deg)).collect(), p.closed)).collect();
            let (Some(solid), Some(grown)) = (mask(&rp, res, 0), mask(&rp, res, grow)) else { continue };
            cands.push(Cand { rot: deg, solid, grown });
        }
        if !cands.is_empty() {
            prepared.push((i, cands));
        }
    }
    // biggest first
    prepared.sort_by(|a, b| b.1[0].solid.cells.cmp(&a.1[0].solid.cells));

    for (i, cands) in &prepared {
        let mut best: Option<(usize, usize, usize, usize)> = None; // (bottom, x, cand, y)
        for (ci, cand) in cands.iter().enumerate() {
            // test with the grown mask (keeps the gap), but the sheet edge only limits the solid part
            let g = (cand.grown.w.saturating_sub(cand.solid.w)) / 2;
            let fit = first_fit_grown(&sheet, &cand.grown, &cand.solid, g);
            if let Some((x, y)) = fit {
                let bottom = y + cand.solid.h;
                if best.map_or(true, |b| (bottom, x) < (b.0, b.1)) {
                    best = Some((bottom, x, ci, y));
                }
            }
        }
        let Some((_, x, ci, y)) = best else { continue };
        let cand = &cands[ci];
        sheet.place(&cand.solid, x, y);
        // the solid mask's corner lands on cell (x, y)
        let (tx, ty) = (sx + x as f64 * res, sy + y as f64 * res);
        out[*i] = Some(Placement { rotation: cand.rot, dx: tx - cand.solid.ox, dy: ty - cand.solid.oy });
    }
    out
}

/// First spot where the grown mask is clear of other parts and the solid mask is on the sheet.
/// The grown mask may hang `g` cells over the sheet edge (the gap only matters between parts).
fn first_fit_grown(sheet: &Sheet, grown: &Mask, solid: &Mask, g: usize) -> Option<(usize, usize)> {
    if solid.w > sheet.w || solid.h > sheet.h {
        return None;
    }
    // the grown mask is the solid one plus g cells all round (same grid), so it
    // sits g cells up and left of the solid core
    for y in 0..=(sheet.h - solid.h) {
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
