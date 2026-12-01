//! Nesting: parts land on the sheet, keep their gap, never overlap, and use
//! concave space (true-shape, not bounding boxes).

use pilight_core::model::{Path, Pt};
use pilight_core::nest::{nest, NestOptions, Placement};

fn rect(x: f64, y: f64, w: f64, h: f64) -> Vec<Path> {
    vec![Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true)]
}

fn apply(part: &[Path], p: &Placement) -> Vec<Pt> {
    let pts: Vec<Pt> = part.iter().flat_map(|q| q.pts.iter().copied()).collect();
    let (x0, x1) = pts.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |a, q| (a.0.min(q.x), a.1.max(q.x)));
    let (y0, y1) = pts.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |a, q| (a.0.min(q.y), a.1.max(q.y)));
    let (cx, cy) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
    let (s, c) = p.rotation.to_radians().sin_cos();
    pts.iter()
        .map(|q| {
            let (x, y) = (q.x - cx, q.y - cy);
            Pt::new(cx + x * c - y * s + p.dx, cy + x * s + y * c + p.dy)
        })
        .collect()
}

fn bbox(pts: &[Pt]) -> (f64, f64, f64, f64) {
    pts.iter().fold((f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY), |b, q| (b.0.min(q.x), b.1.min(q.y), b.2.max(q.x), b.3.max(q.y)))
}

/// Gap between two axis-aligned boxes (negative = overlap).
fn gap(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64)) -> f64 {
    let dx = (b.0 - a.2).max(a.0 - b.2);
    let dy = (b.1 - a.3).max(a.1 - b.3);
    dx.max(dy)
}

#[test]
fn squares_fill_a_grid_with_gaps() {
    let parts: Vec<Vec<Path>> = (0..16).map(|i| rect(i as f64 * 7.0, 300.0, 50.0, 50.0)).collect();
    let o = NestOptions { sheet_w: 200.0, sheet_h: 200.0, margin: 0.0, spacing: 2.0, rotations: 1, ..Default::default() };
    let r = nest(&parts, &o);
    let placed: Vec<_> = r.iter().zip(&parts).filter_map(|(p, part)| p.map(|p| bbox(&apply(part, &p)))).collect();
    assert_eq!(placed.len(), 9, "3 × 3 fit with 2 mm gaps, a 4th column doesn't");
    for b in &placed {
        assert!(b.0 >= -1e-6 && b.1 >= -1e-6 && b.2 <= 200.0 + 1e-6 && b.3 <= 200.0 + 1e-6, "off sheet {b:?}");
    }
    for i in 0..placed.len() {
        for j in i + 1..placed.len() {
            assert!(gap(placed[i], placed[j]) >= 2.0 - 1e-6, "gap {} between {i} and {j}", gap(placed[i], placed[j]));
        }
    }
}

#[test]
fn margin_keeps_parts_off_the_edge() {
    let parts = vec![rect(0.0, 0.0, 30.0, 30.0)];
    let o = NestOptions { sheet_x: 100.0, sheet_y: 50.0, sheet_w: 100.0, sheet_h: 100.0, margin: 5.0, spacing: 1.0, rotations: 1, ..Default::default() };
    let b = bbox(&apply(&parts[0], &nest(&parts, &o)[0].unwrap()));
    assert!(b.0 >= 105.0 - 1e-6 && b.1 >= 55.0 - 1e-6, "{b:?}");
    assert!(b.0 < 106.0 && b.1 < 56.0, "goes to the top-left corner: {b:?}");
}

#[test]
fn long_part_turns_to_fit() {
    let parts = vec![rect(0.0, 0.0, 180.0, 20.0)];
    let narrow = NestOptions { sheet_w: 50.0, sheet_h: 200.0, margin: 0.0, spacing: 1.0, rotations: 1, ..Default::default() };
    assert!(nest(&parts, &narrow)[0].is_none());
    let p = nest(&parts, &NestOptions { rotations: 4, ..narrow })[0].expect("fits when turned");
    assert!((p.rotation - 90.0).abs() < 1e-9 || (p.rotation - 270.0).abs() < 1e-9, "{}", p.rotation);
    let b = bbox(&apply(&parts[0], &p));
    assert!(b.2 - b.0 < 21.0 && b.3 <= 200.0 + 1e-6);
}

#[test]
fn small_part_tucks_into_a_notch() {
    // a U: 100 × 100 with a 60 × 80 notch open at the top
    let u = vec![Path::new(
        vec![Pt::new(0.0, 0.0), Pt::new(20.0, 0.0), Pt::new(20.0, 80.0), Pt::new(80.0, 80.0), Pt::new(80.0, 0.0), Pt::new(100.0, 0.0), Pt::new(100.0, 100.0), Pt::new(0.0, 100.0)],
        true,
    )];
    let small = rect(500.0, 500.0, 40.0, 60.0);
    let parts = vec![u.clone(), small.clone()];
    let o = NestOptions { sheet_w: 102.0, sheet_h: 102.0, margin: 0.0, spacing: 2.0, rotations: 1, ..Default::default() };
    let r = nest(&parts, &o);
    let pu = r[0].expect("U placed");
    let ps = r[1].expect("the small part goes in the notch — no other room on the sheet");
    let bu = bbox(&apply(&u, &pu));
    let bs = bbox(&apply(&small, &ps));
    // inside the notch, clear of its walls by the spacing
    assert!(bs.0 >= bu.0 + 22.0 - 1e-6 && bs.2 <= bu.0 + 78.0 + 1e-6 && bs.3 <= bu.1 + 78.0 + 1e-6, "U {bu:?} small {bs:?}");
}

#[test]
fn holes_are_not_used() {
    // a frame with a big hole, and a part that would only fit in the hole
    let frame = vec![
        Path::new(vec![Pt::new(0.0, 0.0), Pt::new(100.0, 0.0), Pt::new(100.0, 100.0), Pt::new(0.0, 100.0)], true),
        Path::new(vec![Pt::new(10.0, 10.0), Pt::new(90.0, 10.0), Pt::new(90.0, 90.0), Pt::new(10.0, 90.0)], true),
    ];
    let parts = vec![frame, rect(0.0, 0.0, 50.0, 50.0)];
    let o = NestOptions { sheet_w: 102.0, sheet_h: 102.0, margin: 0.0, spacing: 2.0, rotations: 1, ..Default::default() };
    let r = nest(&parts, &o);
    assert!(r[0].is_some());
    assert!(r[1].is_none(), "the hole's centre drops out when cut — nothing is nested there");
}

#[test]
fn many_irregular_parts_are_quick_enough() {
    // 60 wobbly blobs, 8 rotations, 400 mm sheet
    let parts: Vec<Vec<Path>> = (0..60)
        .map(|i| {
            let r = 12.0 + (i % 7) as f64 * 3.0;
            vec![Path::new(
                (0..90)
                    .map(|k| {
                        let t = k as f64 / 90.0 * std::f64::consts::TAU;
                        let rr = r * (1.0 + 0.3 * (3.0 * t + i as f64).sin());
                        Pt::new(rr * t.cos() * 1.6, rr * t.sin())
                    })
                    .collect(),
                true,
            )]
        })
        .collect();
    let t = std::time::Instant::now();
    let r = nest(&parts, &NestOptions { rotations: 8, ..Default::default() });
    let ms = t.elapsed().as_millis();
    let n = r.iter().filter(|p| p.is_some()).count();
    eprintln!("nested {n}/60 in {ms} ms");
    assert!(n > 20);
}

/// Distance from p to the nearest edge of the polygons, and whether it's inside (even-odd).
fn inside_and_clearance(p: Pt, polys: &[Path]) -> (bool, f64) {
    let mut inside = false;
    let mut best = f64::INFINITY;
    for poly in polys {
        let n = poly.pts.len();
        for i in 0..n {
            let (a, b) = (poly.pts[i], poly.pts[(i + 1) % n]);
            if (a.y > p.y) != (b.y > p.y) && p.x < a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y) {
                inside = !inside;
            }
            let (dx, dy) = (b.x - a.x, b.y - a.y);
            let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
            best = best.min((p.x - a.x - t * dx).hypot(p.y - a.y - t * dy));
        }
    }
    (inside, best)
}

#[test]
fn parts_nest_inside_a_scrap_and_clear_of_its_hole() {
    // an L-shaped offcut (200 × 200 with the top-right 110 × 110 gone) with a 30 mm hole
    let l = Path::new(
        vec![Pt::new(0.0, 0.0), Pt::new(90.0, 0.0), Pt::new(90.0, 110.0), Pt::new(200.0, 110.0), Pt::new(200.0, 200.0), Pt::new(0.0, 200.0)],
        true,
    );
    let hole = Path::new((0..48).map(|k| {
        let t = k as f64 / 48.0 * std::f64::consts::TAU;
        Pt::new(45.0 + 15.0 * t.cos(), 150.0 + 15.0 * t.sin())
    }).collect(), true);
    let scrap = vec![l, hole];
    let parts: Vec<Vec<Path>> = (0..12).map(|i| rect(500.0 + i as f64, 0.0, 30.0, 30.0)).collect();
    let o = NestOptions { margin: 3.0, spacing: 2.0, rotations: 1, sheet_outline: scrap.clone(), ..Default::default() };
    let r = nest(&parts, &o);
    let placed: Vec<Vec<Pt>> = r.iter().zip(&parts).filter_map(|(p, part)| p.map(|p| apply(part, &p))).collect();
    assert!(placed.len() >= 8, "only {} fit", placed.len());
    for pts in &placed {
        // corners and edge midpoints: inside the L, out of the hole, at least the margin from every edge
        let b = bbox(pts);
        for q in [Pt::new(b.0, b.1), Pt::new(b.2, b.1), Pt::new(b.2, b.3), Pt::new(b.0, b.3), Pt::new((b.0 + b.2) / 2.0, b.1), Pt::new(b.2, (b.1 + b.3) / 2.0), Pt::new((b.0 + b.2) / 2.0, b.3), Pt::new(b.0, (b.1 + b.3) / 2.0)] {
            let (inside, clear) = inside_and_clearance(q, &scrap);
            assert!(inside && clear >= 3.0 - 1e-6, "part at {b:?}: point ({:.1},{:.1}) inside {inside}, {clear:.2} mm from the edge", q.x, q.y);
        }
        // and nothing sits over the missing corner
        assert!(!(b.2 > 90.0 && b.1 < 110.0), "part in the cut-away corner: {b:?}");
    }
}

#[test]
fn margin_bigger_than_the_scrap_places_nothing() {
    let tiny = vec![Path::new(vec![Pt::new(0.0, 0.0), Pt::new(10.0, 0.0), Pt::new(10.0, 10.0), Pt::new(0.0, 10.0)], true)];
    let r = nest(&[rect(0.0, 0.0, 2.0, 2.0)], &NestOptions { margin: 6.0, sheet_outline: tiny, ..Default::default() });
    assert!(r[0].is_none());
}
