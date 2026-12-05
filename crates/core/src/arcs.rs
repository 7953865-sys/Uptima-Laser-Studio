//! Arc fitting: replace runs of short line segments that lie on a circle with
//! single G2/G3 arcs. Works in machine coordinates (Y up), so the clockwise /
//! counter-clockwise decision matches what the controller expects.

pub type P = [f64; 2];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Seg {
    Line(P),
    /// end point, center, counter-clockwise (G3) when true
    Arc { end: P, center: P, ccw: bool },
}

const MIN_SEGS: usize = 3; // an arc must replace at least this many lines
const MAX_PTS: usize = 400;
const MIN_R: f64 = 0.05;
const MAX_R: f64 = 2000.0;

fn circle(a: P, b: P, c: P) -> Option<(P, f64)> {
    let d = 2.0 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if d.abs() < 1e-12 {
        return None;
    }
    let (a2, b2, c2) = (a[0] * a[0] + a[1] * a[1], b[0] * b[0] + b[1] * b[1], c[0] * c[0] + c[1] * c[1]);
    let ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
    let uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
    let r = ((a[0] - ux).powi(2) + (a[1] - uy).powi(2)).sqrt();
    Some(([ux, uy], r))
}

/// Does the polyline p[i..=j] sit on the circle within `tol`, turning one way,
/// sweeping less than a full turn, with every chord close to the arc?
fn fits(p: &[P], i: usize, j: usize, c: P, r: f64, tol: f64) -> Option<bool> {
    let mut sign = 0.0f64;
    let mut sweep = 0.0;
    for k in i..=j {
        let d = ((p[k][0] - c[0]).powi(2) + (p[k][1] - c[1]).powi(2)).sqrt();
        if (d - r).abs() > tol {
            return None;
        }
        if k < j {
            let (ax, ay) = (p[k][0] - c[0], p[k][1] - c[1]);
            let (bx, by) = (p[k + 1][0] - c[0], p[k + 1][1] - c[1]);
            let cross = ax * by - ay * bx;
            let ang = cross.atan2(ax * bx + ay * by);
            if ang.abs() < 1e-12 {
                return None;
            }
            if sign == 0.0 {
                sign = ang.signum();
            } else if ang.signum() != sign {
                return None;
            }
            sweep += ang.abs();
            // sagitta: how far the arc bulges past this chord
            let half = ((p[k + 1][0] - p[k][0]).powi(2) + (p[k + 1][1] - p[k][1]).powi(2)).sqrt() / 2.0;
            if half >= r || r - (r * r - half * half).sqrt() > tol {
                return None;
            }
        }
    }
    if sweep > std::f64::consts::TAU - 0.05 {
        return None;
    }
    Some(sign > 0.0)
}

/// `p[0]` is the current position; returns segments ending at p[1..].
pub fn fit_arcs(p: &[P], tol: f64) -> Vec<Seg> {
    let mut out = Vec::new();
    let mut i = 0;
    while i + 1 < p.len() {
        let mut best: Option<(usize, P, bool)> = None;
        let mut j = i + MIN_SEGS;
        while j < p.len() && j - i <= MAX_PTS {
            let m = (i + j) / 2;
            let ok = circle(p[i], p[m], p[j])
                .filter(|(_, r)| *r > MIN_R && *r < MAX_R)
                .and_then(|(c, r)| fits(p, i, j, c, r, tol).map(|ccw| (c, ccw)));
            match ok {
                Some((c, ccw)) => {
                    best = Some((j, c, ccw));
                    j += 1;
                }
                None => break,
            }
        }
        match best {
            Some((j, center, ccw)) => {
                out.push(Seg::Arc { end: p[j], center, ccw });
                i = j;
            }
            None => {
                out.push(Seg::Line(p[i + 1]));
                i += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn circle_polyline_becomes_arcs() {
        // 72-gon on r=10 (5° steps): one full circle needs ≥2 arcs
        let mut p: Vec<P> = (0..=72).map(|k| {
            let a = (k as f64) * 5f64.to_radians();
            [10.0 * a.cos(), 10.0 * a.sin()]
        }).collect();
        p[72] = p[0];
        let segs = fit_arcs(&p, 0.1);
        let arcs = segs.iter().filter(|s| matches!(s, Seg::Arc { .. })).count();
        assert!(arcs >= 1 && segs.len() <= 3, "{segs:?}");
        assert!(segs.iter().all(|s| matches!(s, Seg::Arc { ccw: true, .. } | Seg::Line(_))));
    }

    #[test]
    fn square_stays_lines() {
        let p = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]];
        assert!(fit_arcs(&p, 0.02).iter().all(|s| matches!(s, Seg::Line(_))));
    }

    #[test]
    fn clockwise_detected() {
        let p: Vec<P> = (0..=20).map(|k| {
            let a = -(k as f64) * 4f64.to_radians();
            [5.0 * a.cos(), 5.0 * a.sin()]
        }).collect();
        let segs = fit_arcs(&p, 0.01);
        assert_eq!(segs.len(), 1);
        assert!(matches!(segs[0], Seg::Arc { ccw: false, .. }));
    }
}
