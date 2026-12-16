//! The eraser: swipe through shapes and what it passes over goes. A closed shape stays closed: its outline runs along
//! both sides of the swipe. So does an outline with an opening in it, which keeps its opening. Loose lines are connected
//! along both sides too, two by two in the order the swipe crosses them, also when they're different objects of one layer.
//! A line with no other to connect to just gets a gap. Gaps from earlier erasing are mended first, so what's left is whole
//! shapes without old trails (`mend`). A swipe that runs along a line instead of across only takes the line away (`follows`). Whatever the eraser doesn't touch stays exactly as it was,
//! curves and all; what it does touch gets its curves fitted again.

use i_overlay::core::fill_rule::FillRule;
use i_overlay::float::simplify::SimplifyShape;
use serde::{Deserialize, Serialize};

use crate::fit::{fit_paths, FitOptions};
use crate::geom::polygon_area;
use crate::model::{Path, Pt};
use crate::shapes::{boolean, BoolOp};

/// Curves are flattened this finely before cutting, and the result is fitted this closely, mm: under any laser's spot.
const FLAT_TOL: f64 = 0.004;
const FIT_TOL: f64 = 0.015;

#[derive(Clone, Debug, Deserialize)]
pub struct EraseItem {
    pub paths: Vec<Path>,
    /// its inside is engraved, so a swipe there makes a hole; otherwise only its lines can be hit
    pub filled: bool,
    /// loose lines are only connected to others of their own layer
    #[serde(default)]
    pub layer: String,
}

/// What's left of an object the eraser touched. Nothing in either: it's all gone.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Erased {
    /// still one object: what wasn't touched, and what was but didn't come apart
    pub rest: Vec<Path>,
    /// the pieces of what came apart, each an object of its own (with its holes)
    pub pieces: Vec<Vec<Path>>,
}

impl Erased {
    /// What's left of one part of the object.
    fn put(&mut self, mut pieces: Vec<Vec<Path>>) {
        if pieces.len() > 1 {
            self.pieces.append(&mut pieces);
        } else {
            self.rest.extend(pieces.into_iter().flatten());
        }
    }
}

/// Distance from `p` to the line a–b.
fn seg_dist(p: Pt, a: Pt, b: Pt) -> f64 {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let l = dx * dx + dy * dy;
    let u = if l > 0.0 { (((p.x - a.x) * dx + (p.y - a.y) * dy) / l).clamp(0.0, 1.0) } else { 0.0 };
    p.dist(Pt::new(a.x + u * dx, a.y + u * dy))
}

/// The swipe: the eraser's middle as it went, and half its width.
struct Swipe {
    segs: Vec<(Pt, Pt)>,
    r: f64,
    min: Pt,
    max: Pt,
}

impl Swipe {
    fn new(line: &[Pt], r: f64) -> Option<Swipe> {
        let first = *line.first()?;
        if !(r > 0.0) || line.iter().any(|p| !p.x.is_finite() || !p.y.is_finite()) {
            return None;
        }
        let mut segs: Vec<(Pt, Pt)> = line.windows(2).filter(|w| w[0].dist(w[1]) > 1e-9).map(|w| (w[0], w[1])).collect();
        if segs.is_empty() {
            segs.push((first, first)); // a click: one round dab
        }
        let (mut min, mut max) = (first, first);
        for p in line {
            min = Pt::new(min.x.min(p.x), min.y.min(p.y));
            max = Pt::new(max.x.max(p.x), max.y.max(p.y));
        }
        Some(Swipe { segs, r, min: Pt::new(min.x - r, min.y - r), max: Pt::new(max.x + r, max.y + r) })
    }

    /// Could the line a–b be within reach? (its box against the swipe's)
    fn near(&self, a: Pt, b: Pt) -> bool {
        a.x.min(b.x) <= self.max.x && a.x.max(b.x) >= self.min.x && a.y.min(b.y) <= self.max.y && a.y.max(b.y) >= self.min.y
    }

    /// The parts of the line a–b the eraser passes over, as (from, to) with 0 = a and 1 = b, in order and apart.
    fn over(&self, a: Pt, b: Pt) -> Vec<(f64, f64)> {
        if !self.near(a, b) {
            return vec![];
        }
        let at = |t: f64| Pt::new(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
        let r = self.r;
        let mut hits: Vec<(f64, f64)> = vec![];
        for &(s, e) in &self.segs {
            if a.x.min(b.x) > s.x.max(e.x) + r || a.x.max(b.x) < s.x.min(e.x) - r || a.y.min(b.y) > s.y.max(e.y) + r || a.y.max(b.y) < s.y.min(e.y) - r {
                continue;
            }
            // the distance to a straight piece of the swipe falls, then rises: find the bottom, then where it crosses r
            let d = |t: f64| seg_dist(at(t), s, e);
            let (mut lo, mut hi) = (0.0, 1.0);
            for _ in 0..60 {
                let (m1, m2) = (lo + (hi - lo) / 3.0, hi - (hi - lo) / 3.0);
                if d(m1) <= d(m2) { hi = m2 } else { lo = m1 }
            }
            let mid = [0.0, (lo + hi) / 2.0, 1.0].into_iter().min_by(|x, y| d(*x).total_cmp(&d(*y))).unwrap();
            if d(mid) >= r {
                continue;
            }
            let edge = |mut inside: f64, mut outside: f64| {
                if d(outside) < r {
                    return outside;
                }
                for _ in 0..50 {
                    let m = (inside + outside) / 2.0;
                    if d(m) < r { inside = m } else { outside = m }
                }
                (inside + outside) / 2.0
            };
            hits.push((edge(mid, 0.0), edge(mid, 1.0)));
        }
        hits.sort_by(|x, y| x.0.total_cmp(&y.0));
        let mut out: Vec<(f64, f64)> = vec![];
        for h in hits {
            match out.last_mut() {
                Some(l) if h.0 <= l.1 + 1e-9 => l.1 = l.1.max(h.1),
                _ => out.push(h),
            }
        }
        out
    }

    /// Where along the swipe a point beside it is, and on which side. None beyond its two ends.
    fn beside(&self, p: Pt) -> Option<(f64, bool)> {
        let (mut best, mut at, mut gone) = (f64::MAX, None, 0.0);
        let last = self.segs.len() - 1;
        for (i, &(a, b)) in self.segs.iter().enumerate() {
            let (dx, dy) = (b.x - a.x, b.y - a.y);
            let l = dx.hypot(dy);
            if l > 0.0 {
                let u = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (l * l);
                let d = seg_dist(p, a, b);
                if d < best {
                    best = d;
                    let beyond = (i == 0 && u < 0.0) || (i == last && u > 1.0);
                    at = (!beyond).then(|| (gone + u.clamp(0.0, 1.0) * l, dx * (p.y - a.y) - dy * (p.x - a.x) > 0.0));
                }
            }
            gone += l;
        }
        at
    }

    /// Does the swipe run along a line, rather than across? Then it's there to take the line away, not to cut.
    fn follows(&self, lines: &[&Path]) -> bool {
        let reach = self.r * 0.8;
        // (a, b, direction) of every piece of line near the swipe
        let segs: Vec<(Pt, Pt, Pt)> = lines
            .iter()
            .flat_map(|p| {
                let n = p.pts.len();
                (0..if p.closed { n } else { n.saturating_sub(1) }).map(move |i| (p.pts[i], p.pts[(i + 1) % n]))
            })
            .filter(|&(a, b)| self.near(a, b))
            .filter_map(|(a, b)| {
                let l = a.dist(b);
                (l > 1e-9).then(|| (a, b, Pt::new((b.x - a.x) / l, (b.y - a.y) / l)))
            })
            .collect();
        let len: f64 = self.segs.iter().map(|s| s.0.dist(s.1)).sum();
        if segs.is_empty() || len < self.r * 0.6 {
            return false;
        }
        const N: usize = 80;
        let (mut on, mut k, mut gone) = (0, 0, 0.0);
        for i in 0..N {
            let s = len * (i as f64 + 0.5) / N as f64;
            while k + 1 < self.segs.len() && gone + self.segs[k].0.dist(self.segs[k].1) < s {
                gone += self.segs[k].0.dist(self.segs[k].1);
                k += 1;
            }
            let (a, b) = self.segs[k];
            let l = a.dist(b).max(1e-9);
            let dir = Pt::new((b.x - a.x) / l, (b.y - a.y) / l);
            let at = Pt::new(a.x + dir.x * (s - gone), a.y + dir.y * (s - gone));
            // the nearest line going its way (within 35 degrees) on either side
            let mut side = [f64::MAX; 2];
            for &(p, q, d) in &segs {
                if (d.x * dir.x + d.y * dir.y).abs() > 0.82 {
                    let dist = seg_dist(at, p, q);
                    let left = (dir.x * (p.y - at.y) - dir.y * (p.x - at.x)) + (dir.x * (q.y - at.y) - dir.y * (q.x - at.x)) > 0.0;
                    side[left as usize] = side[left as usize].min(dist);
                }
            }
            // one on both sides, well apart: down the middle of something narrow, which is a cut
            let middle = side[0] < self.r && side[1] < self.r && side[0].min(side[1]) > self.r * 0.25;
            on += (side[0].min(side[1]) < reach && !middle) as usize;
        }
        let share = on as f64 / N as f64;
        share >= 0.85 || (share >= 0.5 && share * len >= self.r * 3.0)
    }

    fn touches(&self, p: &Path) -> bool {
        let n = p.pts.len();
        let ends = if p.closed { n } else { n.saturating_sub(1) };
        (0..ends).any(|i| !self.over(p.pts[i], p.pts[(i + 1) % n]).is_empty())
    }

    /// Everything it passed over, as closed outlines.
    fn area(&self) -> Vec<Path> {
        // flat sides short enough that the round ends look round at any size
        let step = 2.0 * (1.0 - (FLAT_TOL / self.r).min(0.5)).acos();
        let k = ((std::f64::consts::PI / step).ceil() as usize).clamp(6, 90);
        let caps: Vec<Vec<[f64; 2]>> = self
            .segs
            .iter()
            .map(|&(a, b)| {
                let dir = (b.y - a.y).atan2(b.x - a.x);
                let arc = |c: Pt, from: f64| (0..=k).map(move |i| from + std::f64::consts::PI * i as f64 / k as f64).map(move |t| [c.x + self.r * t.cos(), c.y + self.r * t.sin()]);
                arc(b, dir - std::f64::consts::FRAC_PI_2).chain(arc(a, dir + std::f64::consts::FRAC_PI_2)).collect()
            })
            .collect();
        caps.simplify_shape(FillRule::NonZero)
            .into_iter()
            .flatten()
            .map(|c| Path::new(c.into_iter().map(|p| Pt::new(p[0], p[1])).collect(), true))
            .collect()
    }

    /// What's left of a line, open or closed, with a gap wherever the eraser passed over it.
    fn gap(&self, p: &Path) -> Vec<Path> {
        if p.closed && p.pts.len() > 1 {
            let start = p.pts[0];
            let mut round = p.pts.clone();
            round.push(start);
            let mut parts = self.gap(&Path::new(round, false));
            // the last part runs on into the first, unless the start itself was erased
            if parts.len() > 1 && parts[0].pts[0].dist(start) < 1e-9 && parts[parts.len() - 1].pts.last().is_some_and(|q| q.dist(start) < 1e-9) {
                let first = parts.remove(0);
                parts.last_mut().unwrap().pts.extend(first.pts.into_iter().skip(1));
            }
            return parts;
        }
        let mut parts: Vec<Vec<Pt>> = vec![];
        let mut cur: Vec<Pt> = vec![];
        let add = |cur: &mut Vec<Pt>, q: Pt| {
            if cur.last().is_none_or(|l| l.dist(q) > 1e-9) {
                cur.push(q);
            }
        };
        for w in p.pts.windows(2) {
            let at = |t: f64| Pt::new(w[0].x + (w[1].x - w[0].x) * t, w[0].y + (w[1].y - w[0].y) * t);
            let mut t = 0.0;
            for (a, b) in self.over(w[0], w[1]) {
                if a > t {
                    add(&mut cur, at(t));
                    add(&mut cur, at(a));
                }
                parts.push(std::mem::take(&mut cur));
                t = b;
            }
            if t < 1.0 {
                add(&mut cur, at(t));
                add(&mut cur, w[1]);
            }
        }
        parts.push(cur);
        let long = |c: &[Pt]| c.windows(2).map(|w| w[0].dist(w[1])).sum::<f64>() > 0.01;
        parts.into_iter().filter(|c| c.len() > 1 && long(c)).map(|c| Path::new(c, false)).collect()
    }
}

/// Does an open outline have an inside? Closing it mustn't cross it (so not a squiggle or handwriting), and the swipe goes
/// through two sides of it, or its opening is clearly shorter than it is (a square without one side, a V, a half circle; not a line with a bend).
fn has_inside(p: &Path, two_sides: bool) -> bool {
    let n = p.pts.len();
    if n < 3 {
        return false;
    }
    let long: f64 = p.pts.windows(2).map(|w| w[0].dist(w[1])).sum();
    if !two_sides && p.pts[0].dist(p.pts[n - 1]) > long * 0.7 {
        return false;
    }
    let area = polygon_area(&p.pts).abs();
    let one = boolean(&[vec![Path::new(p.pts.clone(), true)]], BoolOp::Union);
    area > 1e-3 && one.len() == 1 && (polygon_area(&one[0].pts).abs() - area).abs() < 1e-3 * area.max(1.0)
}

/// A closed outline without the parts of it that lie on the line a–b (an opening that was closed only to cut it).
fn reopen(p: Path, a: Pt, b: Pt) -> Vec<Path> {
    let l = a.dist(b);
    if l < 1e-3 {
        return vec![p];
    }
    let (ux, uy) = ((b.x - a.x) / l, (b.y - a.y) / l);
    let along = |q: Pt| (q.x - a.x) * ux + (q.y - a.y) * uy;
    let off = |q: Pt| ((q.x - a.x) * uy - (q.y - a.y) * ux).abs();
    let n = p.pts.len();
    let mut parts: Vec<Vec<Pt>> = vec![vec![]];
    for i in 0..n {
        let (q, r) = (p.pts[i], p.pts[(i + 1) % n]);
        let (tq, tr) = (along(q), along(r));
        let (lo, hi) = (tq.min(tr).max(0.0), tq.max(tr).min(l));
        let cur = parts.last_mut().unwrap();
        if cur.is_empty() {
            cur.push(q);
        }
        if off(q) < 2e-3 && off(r) < 2e-3 && hi - lo > 2e-3 {
            let at = |t: f64| Pt::new(a.x + ux * t, a.y + uy * t);
            let (first, next) = if tq < tr { (lo, hi) } else { (hi, lo) };
            if (first - tq).abs() > 2e-3 {
                cur.push(at(first));
            }
            parts.push(if (next - tr).abs() > 2e-3 { vec![at(next)] } else { vec![] });
        }
        let cur = parts.last_mut().unwrap();
        if cur.last().is_none_or(|c| c.dist(r) > 1e-9) {
            cur.push(r);
        }
    }
    if parts.len() == 1 {
        return vec![p];
    }
    // round the start: the last part runs on into the first
    let first = parts.remove(0);
    parts.last_mut().unwrap().extend(first.into_iter().skip(1));
    parts.into_iter().filter(|c| c.windows(2).map(|w| w[0].dist(w[1])).sum::<f64>() > 0.01).map(|c| Path::new(c, false)).collect()
}

/// One end of an open line.
struct End {
    at: Pt,
    /// the way the line would go on
    dir: Pt,
    long: f64,
}

fn end_of(pts: &[Pt], last: bool, long: f64) -> End {
    let n = pts.len();
    let get = |i: usize| if last { pts[n - 1 - i] } else { pts[i] };
    let at = get(0);
    // a little way back, so one tiny step at the end doesn't decide it
    let back = (long * 0.05).clamp(0.05, 2.0);
    let from = (1..n).map(get).find(|p| p.dist(at) >= back).unwrap_or(get(n - 1));
    let d = from.dist(at).max(1e-9);
    End { at, dir: Pt::new((at.x - from.x) / d, (at.y - from.y) / d), long }
}

/// Could something have been erased between these two ends? They face each other, and the gap is small beside the lines.
/// How well they fit (lower is better), or None.
fn facing(a: &End, b: &End) -> Option<f64> {
    let d = a.at.dist(b.at);
    if d < 0.05 {
        return Some(d);
    }
    if d > 0.25 * (a.long + b.long) {
        return None;
    }
    let (x, y) = ((b.at.x - a.at.x) / d, (b.at.y - a.at.y) / d);
    let (p, q) = (a.dir.x * x + a.dir.y * y, -(b.dir.x * x + b.dir.y * y));
    // 70 degrees: ends side by side, like those of parallel lines, don't face each other
    (p > 0.34 && q > 0.34).then(|| d * (3.0 - p - q))
}

/// The line as it may have run between two ends.
fn bridge(a: &End, b: &End) -> Vec<Pt> {
    let d = a.at.dist(b.at);
    if d < 0.05 {
        return vec![];
    }
    let h = d * 0.36;
    let (p, q) = (Pt::new(a.at.x + a.dir.x * h, a.at.y + a.dir.y * h), Pt::new(b.at.x + b.dir.x * h, b.at.y + b.dir.y * h));
    (1..32)
        .map(|i| i as f64 / 32.0)
        .map(|t| {
            let u = 1.0 - t;
            let (k0, k1, k2, k3) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
            Pt::new(k0 * a.at.x + k1 * p.x + k2 * q.x + k3 * b.at.x, k0 * a.at.y + k1 * p.y + k2 * q.y + k3 * b.at.y)
        })
        .collect()
}

/// Mend the outlines the swipe touches: where earlier erasing (or drawing in parts) left gaps, join them into whole shapes
/// again, also from several objects of one layer. Only when a shape comes of it, so dashes and loose lines stay as they
/// are. A mended outline goes to the first object it's from. Which objects changed is the second thing returned.
fn mend(items: &[EraseItem], swipe: &Swipe) -> (Vec<EraseItem>, Vec<bool>) {
    let mut items = items.to_vec();
    let mut changed = vec![false; items.len()];
    struct Open {
        item: usize,
        path: usize,
        pts: Vec<Pt>,
        ends: [End; 2],
        hit: bool,
        used: bool,
    }
    let mut open: Vec<Open> = vec![];
    for (n, it) in items.iter().enumerate() {
        for (i, p) in it.paths.iter().enumerate().filter(|(_, p)| !p.closed && p.pts.len() > 1) {
            let pts = p.resolved(FLAT_TOL).pts;
            let long: f64 = pts.windows(2).map(|w| w[0].dist(w[1])).sum();
            if long > 1e-6 {
                let hit = swipe.touches(&Path::new(pts.clone(), false));
                open.push(Open { item: n, path: i, ends: [end_of(&pts, false, long), end_of(&pts, true, long)], pts, hit, used: false });
            }
        }
    }
    let mut gone: Vec<(usize, usize)> = vec![];
    for seed in 0..open.len() {
        if !open[seed].hit || open[seed].used {
            continue;
        }
        let layer = items[open[seed].item].layer.clone();
        // the end that fits best, among lines not in a shape yet
        let best = |k: usize, e: usize, chain: &[(usize, bool)]| -> Option<(usize, usize)> {
            let inner = |j: usize, f: usize| chain.iter().position(|c| c.0 == j).is_some_and(|at| !((at == 0 && f == chain[0].1 as usize) || (at == chain.len() - 1 && f == !chain[at].1 as usize)));
            (0..open.len())
                .filter(|&j| !open[j].used && items[open[j].item].layer == layer)
                .flat_map(|j| [(j, 0), (j, 1)])
                .filter(|&(j, f)| (j, f) != (k, e) && !inner(j, f))
                // a line drawn with an opening of its own keeps it, unless it's small
                .filter(|&(j, f)| j != k || open[k].ends[e].at.dist(open[j].ends[f].at) <= 0.12 * open[k].ends[e].long)
                .filter_map(|(j, f)| facing(&open[k].ends[e], &open[j].ends[f]).map(|s| (s, (j, f))))
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .map(|x| x.1)
        };
        // (line, turned round): the chain starts at the first one's start and ends at the last one's end
        let mut chain = vec![(seed, false)];
        let mut closed = false;
        for _ in 0..2 {
            while !closed && chain.len() < 200 {
                let (k, turned) = chain[chain.len() - 1];
                let e = !turned as usize;
                let Some((j, f)) = best(k, e, &chain) else { break };
                if best(j, f, &chain) != Some((k, e)) {
                    break; // it has a better partner
                }
                if chain[0].0 == j && chain[0].1 as usize == f {
                    closed = true;
                } else {
                    chain.push((j, f == 1));
                }
            }
            if !closed {
                // the other way from where it started
                chain.reverse();
                chain.iter_mut().for_each(|c| c.1 = !c.1);
            }
        }
        if chain.len() == 1 && !closed {
            continue;
        }
        let mut pts: Vec<Pt> = vec![];
        let mut gaps = 0;
        for (at, &(k, turned)) in chain.iter().enumerate() {
            let o = &open[k];
            if turned { pts.extend(o.pts.iter().rev()) } else { pts.extend(o.pts.iter()) }
            if at + 1 < chain.len() || closed {
                let (j, t) = chain[(at + 1) % chain.len()];
                let b = bridge(&o.ends[!turned as usize], &open[j].ends[t as usize]);
                gaps += !b.is_empty() as usize;
                pts.extend(b);
            }
        }
        pts.dedup_by(|a, b| a.dist(*b) < 1e-9);
        if closed && pts.len() > 1 && pts[0].dist(pts[pts.len() - 1]) < 1e-6 {
            pts.pop();
        }
        // many gaps: a dashed line, drawn that way
        let whole = Path::new(pts, closed);
        if gaps > 12 || whole.pts.len() < 3 || !has_inside(&whole, closed) {
            continue;
        }
        let first = chain.iter().map(|c| (open[c.0].item, open[c.0].path)).min().unwrap();
        for &(k, _) in &chain {
            open[k].used = true;
            changed[open[k].item] = true;
            let id = (open[k].item, open[k].path);
            if id != first {
                gone.push(id);
            }
        }
        items[first.0].paths[first.1] = whole;
    }
    gone.sort();
    for (n, i) in gone.into_iter().rev() {
        items[n].paths.remove(i);
    }
    (items, changed)
}

/// Along the edge of the swept area from `a` to `b`, the short way (not round the swipe's ends). None if they aren't on one edge.
fn along_edge(area: &[Path], a: Pt, b: Pt) -> Option<Vec<Pt>> {
    area.iter().find_map(|c| {
        let n = c.pts.len();
        let on = |p: Pt| {
            let (i, d) = (0..n).map(|i| (i, seg_dist(p, c.pts[i], c.pts[(i + 1) % n]))).min_by(|x, y| x.1.total_cmp(&y.1))?;
            (d < 0.02).then_some(i)
        };
        let (i, j) = (on(a)?, on(b)?);
        let walk = |from: usize, to: usize, p: Pt, q: Pt| {
            let mut out = vec![p];
            let mut k = from;
            // on the same side of the outline, but the wrong way along it: all the way round
            if from == to && c.pts[from].dist(q) < c.pts[from].dist(p) {
                k = (k + 1) % n;
                out.push(c.pts[k]);
            }
            while k != to {
                k = (k + 1) % n;
                out.push(c.pts[k]);
            }
            out.push(q);
            out
        };
        let long = |w: &[Pt]| w.windows(2).map(|s| s[0].dist(s[1])).sum::<f64>();
        let (there, mut back) = (walk(i, j, a, b), walk(j, i, b, a));
        back.reverse();
        Some(if long(&there) <= long(&back) { there } else { back })
    })
}

/// What's left of a loose line: which object and line it's from.
struct Loose {
    item: usize,
    path: usize,
    pts: Vec<Pt>,
}

/// A line made of loose ones: closed or not, and the lines it's from.
struct Joined {
    from: Vec<(usize, usize)>,
    path: Path,
    /// has new lines along the swipe, so its curves need fitting
    drawn: bool,
}

/// Connect loose lines along both sides of the swipe, where it crosses two of them. `flat`: the objects' lines, flattened.
fn connect_loose(items: &[EraseItem], flat: &[Vec<Path>], loose: Vec<Loose>, swipe: &Swipe, area: &mut Option<Vec<Path>>) -> Vec<Joined> {
    // a crossing: the end of one piece and the start of the next one of the same line, on either side of the swipe
    struct Cross {
        s: f64,
        item: usize,
        ends: [usize; 2], // by side; an end is 2 * piece, + 1 for its last point
    }
    let mut crosses: Vec<Cross> = vec![];
    for k in 1..loose.len() {
        if (loose[k - 1].item, loose[k - 1].path) != (loose[k].item, loose[k].path) {
            continue;
        }
        let (p, q) = (loose[k - 1].pts[loose[k - 1].pts.len() - 1], loose[k].pts[0]);
        if let (Some((s, left)), Some((t, other))) = (swipe.beside(p), swipe.beside(q)) {
            if left != other {
                let (e, f) = (2 * (k - 1) + 1, 2 * k);
                crosses.push(Cross { s: (s + t) / 2.0, item: loose[k].item, ends: if left { [e, f] } else { [f, e] } });
            }
        }
    }
    crosses.sort_by(|a, b| a.s.total_cmp(&b.s));
    // two by two: lines of one object first; an open shape on its own is cut as one; then what's left over with others of its layer
    let mut pairs: Vec<(usize, usize)> = vec![];
    let mut single: Vec<usize> = vec![];
    let mut used = vec![false; loose.len()];
    let mut out: Vec<Joined> = vec![];
    for same_item in [true, false] {
        let todo: Vec<usize> = if same_item { (0..crosses.len()).collect() } else { std::mem::take(&mut single) };
        let mut open: Vec<usize> = vec![];
        for c in todo {
            let fits = |&o: &usize| if same_item { crosses[o].item == crosses[c].item } else { items[crosses[o].item].layer == items[crosses[c].item].layer };
            match open.iter().position(fits) {
                Some(k) => pairs.push((open.remove(k), c)),
                None => open.push(c),
            }
        }
        single = open;
        if same_item {
            let with = |c: &Cross| loose[c.ends[0] / 2].path;
            let paired: std::collections::BTreeSet<(usize, usize)> = pairs.iter().flat_map(|&(a, b)| [a, b]).map(|c| (crosses[c].item, with(&crosses[c]))).collect();
            for k in 0..loose.len() {
                let id = (loose[k].item, loose[k].path);
                if paired.contains(&id) || (k > 0 && id == (loose[k - 1].item, loose[k - 1].path)) {
                    continue;
                }
                if let Some(cut) = cut_open(&flat[id.0][id.1], swipe, area) {
                    out.extend(cut.into_iter().map(|path| Joined { from: vec![id], path, drawn: true }));
                    (0..loose.len()).filter(|&j| (loose[j].item, loose[j].path) == id).for_each(|j| used[j] = true);
                }
            }
            single.retain(|&c| !used[crosses[c].ends[0] / 2]);
        }
    }
    let mut link: Vec<Option<(usize, Vec<Pt>)>> = vec![None; loose.len() * 2];
    let end = |e: usize| if e % 2 == 1 { loose[e / 2].pts[loose[e / 2].pts.len() - 1] } else { loose[e / 2].pts[0] };
    for (a, b) in pairs {
        let area = area.get_or_insert_with(|| swipe.area());
        let way = |side: usize| along_edge(area, end(crosses[a].ends[side]), end(crosses[b].ends[side]));
        if let (Some(l), Some(r)) = (way(0), way(1)) {
            for (side, w) in [(0, l), (1, r)] {
                let (e, f) = (crosses[a].ends[side], crosses[b].ends[side]);
                let mut back = w.clone();
                back.reverse();
                link[e] = Some((f, w));
                link[f] = Some((e, back));
            }
        }
    }
    // follow them: first from the loose ends, then what goes round
    let starts = (0..link.len()).filter(|&e| link[e].is_none()).chain((0..link.len()).filter(|&e| link[e].is_some())).collect::<Vec<_>>();
    for start in starts {
        if used[start / 2] {
            continue;
        }
        let (mut at, mut pts, mut from, mut closed) = (start, Vec::<Pt>::new(), vec![], false);
        let mut drawn = false;
        let add = |pts: &mut Vec<Pt>, q: Pt| {
            if pts.last().is_none_or(|l| l.dist(q) > 1e-9) {
                pts.push(q);
            }
        };
        loop {
            let piece = &loose[at / 2];
            used[at / 2] = true;
            from.push((piece.item, piece.path));
            if at % 2 == 0 {
                piece.pts.iter().for_each(|q| add(&mut pts, *q));
            } else {
                piece.pts.iter().rev().for_each(|q| add(&mut pts, *q));
            }
            let Some((next, way)) = &link[at ^ 1] else { break };
            way.iter().for_each(|q| add(&mut pts, *q));
            drawn = true;
            if *next == start {
                closed = true;
                if pts.len() > 1 && pts[0].dist(pts[pts.len() - 1]) < 1e-6 {
                    pts.pop();
                }
                break;
            }
            at = *next;
        }
        from.sort();
        from.dedup();
        out.push(Joined { from, path: Path::new(pts, closed), drawn });
    }
    out
}

fn area_box(p: &[Pt]) -> [f64; 5] {
    let b = p.iter().fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |b, q| [b[0].min(q.x), b[1].min(q.y), b[2].max(q.x), b[3].max(q.y)]);
    [polygon_area(p).abs(), b[0], b[1], b[2], b[3]]
}

fn inside(p: Pt, poly: &[Pt]) -> bool {
    let n = poly.len();
    (0..n).filter(|&i| {
        let (a, b) = (poly[i], poly[(i + 1) % n]);
        (a.y > p.y) != (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x
    }).count() % 2 == 1
}

/// Is most of `a` inside `b`? (they don't cross, but may touch, and a cut edge lies on the outline it was cut from)
/// `x`, `y`: their area_box, worked out once as there can be thousands.
fn lies_in(a: &[Pt], x: &[f64; 5], b: &[Pt], y: &[f64; 5]) -> bool {
    const E: f64 = 0.01;
    if x[0] > y[0] * 1.0001 + 1e-3 || x[1] < y[1] - E || x[2] < y[2] - E || x[3] > y[3] + E || x[4] > y[4] + E {
        return false;
    }
    let n = b.len();
    a.iter().filter(|p| inside(**p, b) || (0..n).any(|i| seg_dist(**p, b[i], b[(i + 1) % n]) < E)).count() * 10 > a.len() * 9
}

/// Closed outlines that don't cross, sorted into parts: each an outer one, then its holes (as places in `c`).
fn parts(c: &[Path]) -> Vec<Vec<usize>> {
    let boxes: Vec<[f64; 5]> = c.iter().map(|p| area_box(&p.pts)).collect();
    let around: Vec<Vec<usize>> = (0..c.len()).map(|i| (0..c.len()).filter(|&j| j != i && boxes[j][0] > boxes[i][0] && lies_in(&c[i].pts, &boxes[i], &c[j].pts, &boxes[j])).collect()).collect();
    let mut out: Vec<Vec<usize>> = (0..c.len()).filter(|&i| around[i].len() % 2 == 0).map(|i| vec![i]).collect();
    for i in (0..c.len()).filter(|&i| around[i].len() % 2 == 1) {
        // the hole's own outer outline is the smallest one around it
        let owner = around[i].iter().copied().filter(|&j| around[j].len() % 2 == 0).min_by(|&a, &b| boxes[a][0].total_cmp(&boxes[b][0]));
        if let Some(p) = out.iter_mut().find(|p| Some(p[0]) == owner) {
            p.push(i);
        }
    }
    out
}

/// Swipe an eraser `width` mm wide along `line` over some objects. For each: None when it isn't touched, else what's
/// left of it. `connect`: draw lines along both sides of the swipe, so shapes stay closed; otherwise the lines it crosses
/// are only disconnected, and the inside of a shape doesn't count.
pub fn erase(items: &[EraseItem], line: &[Pt], width: f64, connect: bool) -> Vec<Option<Erased>> {
    // the hand's path as smooth curves, so the new edges are smooth too and need few nodes
    let smooth = if line.len() > 2 && width > 0.0 && line.iter().all(|p| p.x.is_finite() && p.y.is_finite()) {
        fit_paths(&[Path::new(line.to_vec(), false)], FitOptions { tolerance: width * 0.05, corner_angle: 60.0 }).first().map(|p| p.resolved(FLAT_TOL / 4.0).pts)
    } else {
        None
    };
    let Some(swipe) = Swipe::new(smooth.as_deref().filter(|p| p.len() > 1).unwrap_or(line), width / 2.0) else { return items.iter().map(|_| None).collect() };
    // a filled shape's edge is always cut: without its outline its inside would go too
    let along = connect && {
        let flat: Vec<Path> = items.iter().filter(|it| !it.filled).flat_map(|it| &it.paths).map(|p| p.resolved(FLAT_TOL)).collect();
        swipe.follows(&flat.iter().collect::<Vec<_>>())
    };
    let (mended, changed) = if connect && !along { mend(items, &swipe) } else { (items.to_vec(), vec![false; items.len()]) };
    let items = &mended[..];
    let mut area: Option<Vec<Path>> = None;
    let mut loose: Vec<Loose> = vec![];
    let flats: Vec<Vec<Path>> = items.iter().map(|it| it.paths.iter().map(|p| p.resolved(FLAT_TOL)).collect()).collect();
    let mut all: Vec<Option<Erased>> = items
        .iter()
        .enumerate()
        .map(|(n, it)| {
            let flat = &flats[n];
            let connect = connect && (it.filled || !along);
            let hit: Vec<bool> = flat.iter().map(|p| swipe.touches(p)).collect();
            let in_reach = connect && it.filled && flat.iter().any(|p| p.closed && p.pts.len() > 2 && {
                let b = area_box(&p.pts);
                swipe.near(Pt::new(b[1], b[2]), Pt::new(b[3], b[4]))
            });
            if !in_reach && !hit.iter().any(|h| *h) {
                return None;
            }
            if !connect {
                let mut out = Erased::default();
                for (i, p) in flat.iter().enumerate() {
                    if !hit[i] {
                        out.rest.push(it.paths[i].clone());
                    } else {
                        let curved = it.paths[i].nodes.is_some();
                        out.put(swipe.gap(p).into_iter().map(|g| if curved { refit(g) } else { vec![g] }).collect());
                    }
                }
                return Some(out);
            }
            // the closed outlines together: one can be a hole in another
            let shut: Vec<usize> = (0..flat.len()).filter(|&i| flat[i].closed).collect();
            let shut_hit = shut.iter().any(|&i| hit[i]);
            let mut out = Erased::default();
            let mut changed = hit.iter().any(|h| *h);
            if shut_hit || in_reach {
                let before: Vec<Path> = shut.iter().map(|&i| flat[i].clone()).collect();
                let cut = boolean(&[before.clone(), area.get_or_insert_with(|| swipe.area()).clone()], BoolOp::Subtract);
                let was = boolean(&[before], BoolOp::Union);
                if !shut_hit {
                    // a swipe inside: only a change if there was something to erase there
                    let total = |ps: &[Path]| ps.iter().map(|p| polygon_area(&p.pts)).sum::<f64>().abs();
                    if cut.len() != was.len() || (total(&cut) - total(&was)).abs() > 1e-4 {
                        changed = true;
                    } else if !changed {
                        return None;
                    }
                }
                // an outline the eraser missed goes back as it was, with its own nodes
                let mut whole: Vec<(usize, [f64; 5])> = shut.iter().filter(|&&i| !hit[i]).map(|&i| (i, area_box(&flat[i].pts))).collect();
                let cut: Vec<Path> = cut.into_iter().filter(|p| polygon_area(&p.pts).abs() > 1e-3).collect(); // no crumbs
                let before_parts = parts(&was);
                let outer: Vec<(&[Pt], [f64; 5])> = before_parts.iter().map(|p| (&was[p[0]].pts[..], area_box(&was[p[0]].pts))).collect();
                // what's left, by the part of the object it's left of
                let mut left: Vec<Vec<Vec<Path>>> = vec![vec![]; before_parts.len() + 1];
                for part in parts(&cut) {
                    let own = area_box(&cut[part[0]].pts);
                    let from = (0..outer.len())
                        .filter(|&k| lies_in(&cut[part[0]].pts, &own, outer[k].0, &outer[k].1))
                        .min_by(|&x, &y| outer[x].1[0].total_cmp(&outer[y].1[0]))
                        .unwrap_or(outer.len());
                    let mut piece = vec![];
                    for i in part {
                        let b = area_box(&cut[i].pts);
                        let same = whole.iter().position(|(_, w)| (w[0] - b[0]).abs() < 1e-3 * w[0].max(1.0) && (1..5).all(|k| (w[k] - b[k]).abs() < 1e-3));
                        match same {
                            Some(k) => piece.push(it.paths[whole.swap_remove(k).0].clone()),
                            None => piece.extend(refit(cut[i].clone())),
                        }
                    }
                    left[from].push(piece);
                }
                left.into_iter().for_each(|l| out.put(l));
            } else {
                out.rest.extend(shut.iter().map(|&i| it.paths[i].clone()));
            }
            if !changed {
                return None;
            }
            for (i, p) in flat.iter().enumerate().filter(|(_, p)| !p.closed) {
                if !hit[i] {
                    out.rest.push(it.paths[i].clone());
                    continue;
                }
                let left = swipe.gap(p);
                // crossed once: it may be one side of a shape made of several lines (connect_loose)
                if let Some(cut) = (left.len() > 2).then(|| cut_open(p, &swipe, &mut area)).flatten() {
                    out.put(cut.into_iter().map(refit).collect());
                } else {
                    loose.extend(left.into_iter().map(|g| Loose { item: n, path: i, pts: g.pts }));
                }
            }
            Some(out)
        })
        .collect();
    // the loose lines, connected where they can be; a line made of several goes with the first object it's from
    let mut single: std::collections::BTreeMap<(usize, usize), Vec<Vec<Path>>> = Default::default();
    let mut joined: std::collections::BTreeMap<usize, Vec<Vec<Path>>> = Default::default();
    for j in connect_loose(items, &flats, loose, &swipe, &mut area) {
        let (n, i) = j.from[0];
        let plain = !j.drawn && items[n].paths[i].nodes.is_none();
        let path = if plain { vec![j.path] } else { refit(j.path) };
        if j.from.len() == 1 { single.entry((n, i)).or_default().push(path) } else { joined.entry(n).or_default().push(path) }
    }
    for (n, pieces) in single.into_iter().map(|((n, _), p)| (n, p)).chain(joined) {
        all[n].get_or_insert_with(Erased::default).put(pieces);
    }
    // what gave its lines to a mended shape, and wasn't touched itself
    for n in (0..all.len()).filter(|&n| changed[n]) {
        all[n].get_or_insert_with(|| Erased { rest: items[n].paths.clone(), pieces: vec![] });
    }
    all
}

/// An outline with an opening, cut like a closed shape. None when it's only a line. The new lines
/// run as far as the opening when the swipe goes through that.
fn cut_open(p: &Path, swipe: &Swipe, area: &mut Option<Vec<Path>>) -> Option<Vec<Path>> {
    let (a, b) = (p.pts[0], p.pts[p.pts.len() - 1]);
    if !has_inside(p, swipe.gap(p).len() > 2) {
        return None;
    }
    let rub = area.get_or_insert_with(|| swipe.area()).clone();
    let cut = boolean(&[vec![Path::new(p.pts.clone(), true)], rub], BoolOp::Subtract);
    Some(cut.into_iter().filter(|c| polygon_area(&c.pts).abs() > 1e-3).flat_map(|c| reopen(c, a, b)).collect())
}

/// Curves with few nodes again, corners and straight sides kept.
fn refit(p: Path) -> Vec<Path> {
    let out = fit_paths(std::slice::from_ref(&p), FitOptions { tolerance: FIT_TOL, corner_angle: 30.0 });
    if out.is_empty() { vec![p] } else { out }
}
