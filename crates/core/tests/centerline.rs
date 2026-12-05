//! Centerline tracing: strokes become single lines down their middles.

use pilight_core::centerline::centerline;
use pilight_core::model::{Path, Pt};

fn img(w: usize, h: usize, ink: impl Fn(f64, f64) -> bool) -> Vec<f32> {
    (0..w * h).map(|i| if ink((i % w) as f64 + 0.5, (i / w) as f64 + 0.5) { 0.0 } else { 1.0 }).collect()
}
fn run(g: &[f32], w: usize, h: usize) -> Vec<Path> {
    centerline(g, w, h, 0.5, 6.0, 0.7, |x, y| Pt::new(x, y))
}
fn length(p: &Path) -> f64 {
    let n = p.pts.len();
    let segs = if p.closed { n } else { n - 1 };
    (0..segs).map(|i| p.pts[i].dist(p.pts[(i + 1) % n])).sum()
}

#[test]
fn a_thick_bar_becomes_one_line_down_its_middle() {
    let (w, h) = (80, 30);
    let g = img(w, h, |x, y| (10.0..70.0).contains(&x) && (12.0..19.0).contains(&y));
    let ps = run(&g, w, h);
    assert_eq!(ps.len(), 1, "{ps:?}");
    let p = &ps[0];
    assert!(!p.closed);
    assert!(p.pts.iter().all(|q| (q.y - 15.5).abs() <= 1.0), "{:?}", p.pts);
    assert!(length(p) > 50.0 && length(p) < 61.0, "length {}", length(p));
}

#[test]
fn a_plus_sign_becomes_four_arms_from_the_middle() {
    let (w, h) = (61, 61);
    let g = img(w, h, |x, y| ((x - 30.5).abs() <= 3.0 && (5.0..56.0).contains(&y)) || ((y - 30.5).abs() <= 3.0 && (5.0..56.0).contains(&x)));
    let ps = run(&g, w, h);
    let long: Vec<&Path> = ps.iter().filter(|p| length(p) > 10.0).collect();
    assert_eq!(long.len(), 4, "{} paths: {:?}", ps.len(), ps.iter().map(length).collect::<Vec<_>>());
    // every point sits on one of the two center lines
    for p in &ps {
        for q in &p.pts {
            assert!((q.x - 30.5).abs() <= 1.5 || (q.y - 30.5).abs() <= 1.5, "off-center point {q:?}");
        }
    }
    let total: f64 = ps.iter().map(length).sum();
    assert!(total > 85.0 && total < 102.0, "total {total}");
}

#[test]
fn a_thick_ring_becomes_one_closed_loop() {
    let (w, h) = (60, 60);
    let g = img(w, h, |x, y| { let r = (x - 30.0).hypot(y - 30.0); (17.0..23.0).contains(&r) });
    let ps = run(&g, w, h);
    let loops: Vec<&Path> = ps.iter().filter(|p| p.closed).collect();
    assert_eq!(loops.len(), 1, "{ps:?}");
    assert!(loops[0].pts.iter().all(|q| ((q.x - 30.0).hypot(q.y - 30.0) - 20.0).abs() < 1.6), "{:?}", loops[0].pts);
    assert!(ps.iter().filter(|p| !p.closed).all(|p| length(p) < 3.0), "no real stray lines");
}

#[test]
fn blank_images_give_nothing() {
    assert!(run(&vec![1.0; 400], 20, 20).is_empty());
}
