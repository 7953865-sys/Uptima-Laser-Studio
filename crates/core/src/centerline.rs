//! Centreline tracing: turn strokes in a bitmap (line art, handwriting,
//! signatures) into single lines down their middles, for one-pass engraving.
//!
//! 1. threshold to dark / light,
//! 2. thin every stroke to a one-pixel skeleton (Zhang–Suen),
//! 3. walk the skeleton from its ends and junctions into polylines (closed
//!    loops come out closed),
//! 4. drop short spurs that thinning leaves on thick strokes, simplify.

use std::collections::HashSet;

use crate::geom::{rdp, rdp_closed};
use crate::model::{Path, Pt};

const NB: [(i64, i64); 8] = [(0, -1), (1, -1), (1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1)];

/// Zhang–Suen thinning on a padded grid (true = ink). Changes `g` in place.
fn thin(g: &mut [bool], w: usize, h: usize) {
    let at = |g: &[bool], x: usize, y: usize, k: usize| {
        let (dx, dy) = NB[k];
        g[(y as i64 + dy) as usize * w + (x as i64 + dx) as usize]
    };
    loop {
        let mut changed = false;
        for step in 0..2 {
            let mut kill = Vec::new();
            for y in 1..h - 1 {
                for x in 1..w - 1 {
                    if !g[y * w + x] {
                        continue;
                    }
                    let p: [bool; 8] = std::array::from_fn(|k| at(g, x, y, k));
                    let b = p.iter().filter(|v| **v).count();
                    if !(2..=6).contains(&b) {
                        continue;
                    }
                    let a = (0..8).filter(|&k| !p[k] && p[(k + 1) % 8]).count();
                    if a != 1 {
                        continue;
                    }
                    // p[0]=N p[2]=E p[4]=S p[6]=W
                    let ok = if step == 0 {
                        !(p[0] && p[2] && p[4]) && !(p[2] && p[4] && p[6])
                    } else {
                        !(p[0] && p[2] && p[6]) && !(p[0] && p[4] && p[6])
                    };
                    if ok {
                        kill.push(y * w + x);
                    }
                }
            }
            if !kill.is_empty() {
                changed = true;
                for i in kill {
                    g[i] = false;
                }
            }
        }
        if !changed {
            break;
        }
    }
}

/// Single-line paths down the middle of the dark strokes (gray < threshold).
/// `spur_px`: side branches shorter than this many pixels are dropped.
/// `simplify_px`: straight runs within this many pixels become one segment.
/// `map` turns pixel coordinates (centre of pixel = +0.5) into mm.
pub fn centerline(gray: &[f32], w: usize, h: usize, threshold: f32, spur_px: f64, simplify_px: f64, map: impl Fn(f64, f64) -> Pt) -> Vec<Path> {
    // 1-pixel blank border so neighbours always exist
    let (pw, ph) = (w + 2, h + 2);
    let mut g = vec![false; pw * ph];
    for y in 0..h {
        for x in 0..w {
            g[(y + 1) * pw + x + 1] = gray[y * w + x] < threshold;
        }
    }
    thin(&mut g, pw, ph);

    let idx = |x: usize, y: usize| y * pw + x;
    // mixed ("m-") adjacency: a diagonal neighbour only counts when no
    // straight path joins the two pixels, so staircases on slanted strokes
    // read as simple chains rather than clusters of junctions
    let nbrs = |g: &[bool], i: usize| -> Vec<usize> {
        let (x, y) = ((i % pw) as i64, (i / pw) as i64);
        let at = |dx: i64, dy: i64| g[((y + dy) as usize) * pw + (x + dx) as usize];
        NB.iter()
            .filter(|&&(dx, dy)| at(dx, dy) && (dx == 0 || dy == 0 || (!at(dx, 0) && !at(0, dy))))
            .map(|(dx, dy)| ((y + dy) as usize) * pw + (x + dx) as usize)
            .collect()
    };
    let degree = |g: &[bool], i: usize| nbrs(g, i).len();
    let is_node = |g: &[bool], i: usize| degree(g, i) != 2;

    let mut runs: Vec<(Vec<usize>, bool)> = Vec::new(); // (pixels, closed)
    let mut used_edge: HashSet<(usize, usize)> = HashSet::new();
    let edge = |a: usize, b: usize| (a.min(b), a.max(b));
    // walk from every end / junction along each unused direction
    for y in 1..ph - 1 {
        for x in 1..pw - 1 {
            let s = idx(x, y);
            if !g[s] || !is_node(&g, s) {
                continue;
            }
            for first in nbrs(&g, s) {
                if used_edge.contains(&edge(s, first)) {
                    continue;
                }
                let mut run = vec![s];
                let (mut prev, mut cur) = (s, first);
                used_edge.insert(edge(prev, cur));
                loop {
                    run.push(cur);
                    if is_node(&g, cur) {
                        break;
                    }
                    let next = nbrs(&g, cur).into_iter().find(|&n| n != prev && !used_edge.contains(&edge(cur, n)));
                    let Some(n) = next else { break };
                    used_edge.insert(edge(cur, n));
                    prev = cur;
                    cur = n;
                }
                runs.push((run, false));
            }
            if degree(&g, s) == 0 {
                runs.push((vec![s], false)); // an isolated dot
            }
        }
    }
    // what's left is loops with no ends (an "O"): walk each once, closed
    for y in 1..ph - 1 {
        for x in 1..pw - 1 {
            let s = idx(x, y);
            if !g[s] || is_node(&g, s) {
                continue;
            }
            let Some(&first) = nbrs(&g, s).iter().find(|&&n| !used_edge.contains(&edge(s, n))) else { continue };
            let mut run = vec![s];
            let (mut prev, mut cur) = (s, first);
            used_edge.insert(edge(s, first));
            while cur != s {
                run.push(cur);
                let next = nbrs(&g, cur).into_iter().find(|&n| n != prev && !used_edge.contains(&edge(cur, n)));
                let Some(n) = next else { break };
                used_edge.insert(edge(cur, n));
                prev = cur;
                cur = n;
            }
            runs.push((run, true));
        }
    }

    // spurs: short runs with a free end that hang off a junction
    let len = |r: &[usize]| r.windows(2).map(|p| {
        let (a, b) = (p[0], p[1]);
        (((a % pw) as f64 - (b % pw) as f64).powi(2) + ((a / pw) as f64 - (b / pw) as f64).powi(2)).sqrt()
    }).sum::<f64>();
    let free_end = |i: usize| degree(&g, i) <= 1;
    let junction = |i: usize| degree(&g, i) >= 3;
    let keep: Vec<&(Vec<usize>, bool)> = runs
        .iter()
        .filter(|(r, closed)| {
            if *closed || r.len() < 2 {
                return r.len() >= 2 || *closed;
            }
            let (a, b) = (r[0], r[r.len() - 1]);
            let spur = (free_end(a) && junction(b)) || (free_end(b) && junction(a));
            !(spur && len(r) < spur_px)
        })
        .collect();

    keep.into_iter()
        .map(|(r, closed)| {
            let pts: Vec<Pt> = r.iter().map(|&i| Pt::new((i % pw) as f64 - 1.0 + 0.5, (i / pw) as f64 - 1.0 + 0.5)).collect();
            let pts = if *closed { rdp_closed(&pts, simplify_px) } else { rdp(&pts, simplify_px) };
            Path::new(pts.into_iter().map(|p| map(p.x, p.y)).collect(), *closed)
        })
        .filter(|p| p.pts.len() >= 2)
        .collect()
}
