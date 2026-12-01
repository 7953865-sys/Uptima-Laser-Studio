//! Clean-up: joining broken outlines and removing double-cut lines.

use pilight_core::cleanup::{dedupe, join};
use pilight_core::model::{CurveNode, Path, Pt};

fn line(a: (f64, f64), b: (f64, f64)) -> Path {
    Path::new(vec![Pt::new(a.0, a.1), Pt::new(b.0, b.1)], false)
}
fn rect(x: f64, y: f64, w: f64, h: f64) -> Path {
    Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true)
}
fn length(ps: &[Path]) -> f64 {
    ps.iter()
        .map(|p| {
            let n = p.pts.len();
            let segs = if p.closed { n } else { n - 1 };
            (0..segs).map(|i| p.pts[i].dist(p.pts[(i + 1) % n])).sum::<f64>()
        })
        .sum()
}

#[test]
fn join_rebuilds_a_square_from_loose_lines() {
    // four sides, out of order, one backwards, with tiny gaps
    let parts = vec![
        line((10.0, 10.005), (10.0, 0.0)),
        line((0.0, 0.0), (10.0, 0.0)),
        line((0.0, 10.0), (0.0, 0.004)),
        line((10.0, 10.0), (0.003, 10.0)),
    ];
    let (out, rep) = join(&parts, 0.01);
    assert_eq!(out.len(), 1);
    assert!(out[0].closed);
    assert_eq!((rep.open_before, rep.open_after), (4, 0));
    assert!((length(&out) - 40.0).abs() < 0.05);
}

#[test]
fn join_keeps_curves() {
    // two halves of a circle as cubic Béziers
    let k = 0.5523 * 10.0;
    let n = |x: f64, y: f64, cin: Option<(f64, f64)>, out: Option<(f64, f64)>| CurveNode {
        x,
        y,
        cin: cin.map(|(a, b)| Pt::new(a, b)),
        out: out.map(|(a, b)| Pt::new(a, b)),
        smooth: true,
    };
    let half = |nodes: Vec<CurveNode>| Path { pts: nodes.iter().map(|n| Pt::new(n.x, n.y)).collect(), closed: false, nodes: Some(nodes) };
    let top = half(vec![n(10.0, 0.0, None, Some((10.0, -k))), n(0.0, -10.0, Some((k, -10.0)), Some((-k, -10.0))), n(-10.0, 0.0, Some((-10.0, -k)), None)]);
    let bottom = half(vec![n(-10.0, 0.0, None, Some((-10.0, k))), n(0.0, 10.0, Some((-k, 10.0)), Some((k, 10.0))), n(10.0, 0.0, Some((10.0, k)), None)]);
    let (out, _) = join(&[top, bottom], 0.01);
    assert_eq!(out.len(), 1);
    assert!(out[0].closed);
    let nodes = out[0].nodes.as_ref().expect("still curves");
    assert_eq!(nodes.len(), 4);
    // flattened outline is round
    assert!(out[0].pts.iter().all(|q| (q.x.hypot(q.y) - 10.0).abs() < 0.05));
}

#[test]
fn dedupe_drops_repeated_paths() {
    let a = rect(0.0, 0.0, 10.0, 10.0);
    // same square, reversed and starting at another corner
    let b = Path::new(vec![Pt::new(10.0, 10.0), Pt::new(10.0, 0.0), Pt::new(0.0, 0.0), Pt::new(0.0, 10.0)], true);
    let c = rect(30.0, 0.0, 10.0, 10.0);
    let (out, rep) = dedupe(&[a, b, c.clone(), c], 0.01);
    assert_eq!(out.len(), 2);
    assert_eq!(rep.duplicates_removed, 2);
}

#[test]
fn dedupe_trims_a_shared_edge() {
    let (out, rep) = dedupe(&[rect(0.0, 0.0, 10.0, 10.0), rect(10.0, 0.0, 10.0, 10.0)], 0.01);
    assert!((length(&out) - 70.0).abs() < 1e-6, "{}", length(&out));
    assert!((rep.overlap_mm - 10.0).abs() < 1e-6);
    // the first square is untouched; the second is one open U
    assert!(out[0].closed);
    assert_eq!(out.len(), 2);
    assert!(!out[1].closed);
    assert!((length(&out[1..]) - 30.0).abs() < 1e-6);
}

#[test]
fn dedupe_trims_a_partial_overlap() {
    let (out, rep) = dedupe(&[line((0.0, 0.0), (10.0, 0.0)), line((5.0, 0.0), (15.0, 0.0))], 0.01);
    assert_eq!(out.len(), 2);
    assert!((rep.overlap_mm - 5.0).abs() < 1e-6);
    let p = &out[1].pts;
    let (lo, hi) = (p[0].x.min(p[p.len() - 1].x), p[0].x.max(p[p.len() - 1].x));
    assert!((lo - 10.0).abs() < 1e-6 && (hi - 15.0).abs() < 1e-6, "{p:?}");
}

#[test]
fn dedupe_leaves_separate_shapes_alone() {
    let shapes = vec![rect(0.0, 0.0, 10.0, 10.0), rect(10.5, 0.0, 10.0, 10.0)];
    let (out, rep) = dedupe(&shapes, 0.01);
    assert_eq!(out.len(), 2);
    assert!(out.iter().zip(&shapes).all(|(a, b)| a.closed == b.closed && a.pts.len() == b.pts.len() && a.pts.iter().zip(&b.pts).all(|(p, q)| p.dist(*q) < 1e-12)));
    assert_eq!((rep.duplicates_removed, rep.overlap_mm), (0, 0.0));
}
