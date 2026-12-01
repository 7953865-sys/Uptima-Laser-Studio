//! Bitmap → vector tracing (used for "Trace image" and for converting text
//! rendered by the UI into cut-ready outlines).

use std::collections::HashMap;

use crate::geom::{polygon_area, rdp_closed};
use crate::model::{Path, Pt};

/// Trace the dark regions (gray < threshold) of a bitmap into closed loops.
/// The result is in pixel units; `map` converts each pixel coordinate to mm.
pub fn trace(
    gray: &[f32],
    w: usize,
    h: usize,
    threshold: f32,
    simplify_px: f64,
    map: impl Fn(f64, f64) -> Pt,
) -> Vec<Path> {
    let inside = |x: i64, y: i64| -> bool {
        x >= 0 && y >= 0 && (x as usize) < w && (y as usize) < h && gray[y as usize * w + x as usize] < threshold
    };
    let vw = w + 1;
    let key = |x: usize, y: usize| y * vw + x;
    let mut out: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut add = |a: usize, b: usize| out.entry(a).or_default().push(b);

    // Follow pixel cracks; each boundary edge is directed so loops close.
    for y in 0..h {
        for x in 0..w {
            let (xi, yi) = (x as i64, y as i64);
            if !inside(xi, yi) {
                continue;
            }
            if !inside(xi, yi - 1) {
                add(key(x + 1, y), key(x, y));
            }
            if !inside(xi - 1, yi) {
                add(key(x, y), key(x, y + 1));
            }
            if !inside(xi, yi + 1) {
                add(key(x, y + 1), key(x + 1, y + 1));
            }
            if !inside(xi + 1, yi) {
                add(key(x + 1, y + 1), key(x + 1, y));
            }
        }
    }

    let mut starts: Vec<usize> = out.keys().copied().collect();
    starts.sort_unstable();
    let mut paths = Vec::new();
    for s in starts {
        loop {
            let Some(first) = out.get_mut(&s).and_then(|v| v.pop()) else { break };
            let mut loop_keys = vec![s];
            let mut cur = first;
            let mut guard = 0usize;
            while cur != s && guard < 10_000_000 {
                loop_keys.push(cur);
                match out.get_mut(&cur).and_then(|v| v.pop()) {
                    Some(n) => cur = n,
                    None => break,
                }
                guard += 1;
            }
            // drop collinear vertices before simplifying
            let raw: Vec<Pt> = loop_keys.iter().map(|k| Pt::new((k % vw) as f64, (k / vw) as f64)).collect();
            let n = raw.len();
            let mut corners = Vec::with_capacity(n / 2);
            for i in 0..n {
                let a = raw[(i + n - 1) % n];
                let b = raw[i];
                let c = raw[(i + 1) % n];
                if (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) != 0.0 {
                    corners.push(b);
                }
            }
            if corners.len() < 3 || polygon_area(&corners).abs() < 2.0 {
                continue;
            }
            let simp = if simplify_px > 0.0 { rdp_closed(&corners, simplify_px) } else { corners };
            if simp.len() < 3 {
                continue;
            }
            paths.push(Path::new(simp.into_iter().map(|p| map(p.x, p.y)).collect(), true));
        }
    }
    paths
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn traces_square_with_hole() {
        let (w, h) = (20, 20);
        let mut g = vec![1.0f32; w * h];
        for y in 4..16 {
            for x in 4..16 {
                g[y * w + x] = 0.0;
            }
        }
        for y in 8..12 {
            for x in 8..12 {
                g[y * w + x] = 1.0;
            }
        }
        let p = trace(&g, w, h, 0.5, 0.5, |x, y| Pt::new(x, y));
        assert_eq!(p.len(), 2);
        assert!(p.iter().all(|q| q.pts.len() == 4));
    }
}
