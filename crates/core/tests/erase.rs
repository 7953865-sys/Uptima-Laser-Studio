use pilight_core::erase::{erase, EraseItem, Erased};
use pilight_core::geom::polygon_area;
use pilight_core::model::{flatten_nodes, CurveNode, Path, Pt};

fn path(closed: bool, p: &[(f64, f64)]) -> Path {
    Path::new(p.iter().map(|q| Pt::new(q.0, q.1)).collect(), closed)
}
fn square() -> Path {
    path(true, &[(0.0, 0.0), (40.0, 0.0), (40.0, 40.0), (0.0, 40.0)])
}
fn line(p: &[(f64, f64)]) -> Vec<Pt> {
    path(false, p).pts
}
fn circle(x: f64, y: f64, r: f64) -> Path {
    let k = r * 0.5522847498;
    let n = |x: f64, y: f64, dx: f64, dy: f64| CurveNode { x, y, cin: Some(Pt::new(x - dx, y - dy)), out: Some(Pt::new(x + dx, y + dy)), smooth: true };
    let nodes = vec![n(x + r, y, 0.0, k), n(x, y + r, -k, 0.0), n(x - r, y, 0.0, -k), n(x, y - r, k, 0.0)];
    Path { pts: flatten_nodes(&nodes, true, 0.02), closed: true, nodes: Some(nodes) }
}
fn one(paths: Vec<Path>, filled: bool, l: &[Pt], w: f64) -> Option<Vec<Path>> {
    split(paths, filled, l, w).map(|e| e.rest.into_iter().chain(e.pieces.into_iter().flatten()).collect())
}
fn split(paths: Vec<Path>, filled: bool, l: &[Pt], w: f64) -> Option<Erased> {
    erase(&[EraseItem { paths, filled, layer: String::new() }], l, w, true).remove(0)
}
fn area(p: &Path) -> f64 {
    polygon_area(&p.resolved(0.005).pts).abs()
}

#[test]
fn through_a_square_leaves_two_closed_halves() {
    for filled in [false, true] {
        let out = one(vec![square()], filled, &line(&[(20.0, -10.0), (20.0, 50.0)]), 4.0).unwrap();
        assert_eq!(out.len(), 2);
        for p in &out {
            assert!(p.closed && (area(p) - 18.0 * 40.0).abs() < 0.1, "{p:?}");
            assert_eq!(p.pts.len(), 4, "straight sides stay straight: {p:?}");
        }
    }
}

#[test]
fn into_a_square_leaves_a_notch() {
    let out = one(vec![square()], false, &line(&[(20.0, -10.0), (20.0, 20.0)]), 4.0).unwrap();
    assert_eq!(out.len(), 1);
    assert!(out[0].closed);
    // a slot 4 wide and 20 deep with a round end
    assert!((area(&out[0]) - (1600.0 - 80.0 - std::f64::consts::PI * 2.0)).abs() < 0.2, "{}", area(&out[0]));
    assert!(out[0].nodes.as_ref().unwrap().len() < 14, "few nodes: {}", out[0].nodes.as_ref().unwrap().len());
}

#[test]
fn inside_only_a_filled_shape_gets_a_hole() {
    let l = line(&[(15.0, 20.0), (25.0, 20.0)]);
    assert!(one(vec![square()], false, &l, 4.0).is_none());
    let out = one(vec![square()], true, &l, 4.0).unwrap();
    assert_eq!(out.len(), 2);
    assert!(out.iter().all(|p| p.closed));
    // in a hole there's nothing to erase
    let hole = path(true, &[(5.0, 5.0), (35.0, 5.0), (35.0, 35.0), (5.0, 35.0)]);
    assert!(one(vec![square(), hole], true, &l, 4.0).is_none());
}

#[test]
fn open_lines_get_a_gap() {
    let out = one(vec![path(false, &[(0.0, 0.0), (40.0, 0.0), (40.0, 40.0)])], false, &line(&[(20.0, -9.0), (20.0, 9.0)]), 4.0).unwrap();
    assert_eq!(out.len(), 2);
    assert!(out.iter().all(|p| !p.closed && p.nodes.is_none()));
    assert!((out[0].pts[1].x - 18.0).abs() < 1e-6 && (out[1].pts[0].x - 22.0).abs() < 1e-6);
    assert_eq!(out[1].pts.len(), 3);
    // off the end: shorter, not split; over a corner: one gap
    assert_eq!(one(vec![path(false, &[(0.0, 0.0), (40.0, 0.0)])], false, &line(&[(40.0, -9.0), (40.0, 9.0)]), 4.0).unwrap().len(), 1);
    assert_eq!(one(vec![path(false, &[(0.0, 0.0), (40.0, 0.0), (40.0, 40.0)])], false, &line(&[(40.0, 0.0)]), 4.0).unwrap().len(), 2);
}

#[test]
fn circles_stay_round_and_the_rest_is_untouched() {
    let far = circle(100.0, 0.0, 10.0);
    let out = one(vec![circle(0.0, 0.0, 20.0), far.clone()], false, &line(&[(0.0, -30.0), (0.0, 30.0)]), 2.0).unwrap();
    assert_eq!(out.len(), 3);
    assert!(out.iter().any(|p| p.nodes == far.nodes), "the circle it missed keeps its own nodes");
    for p in out.iter().filter(|p| p.nodes != far.nodes) {
        assert!(p.closed && p.nodes.as_ref().unwrap().len() < 10, "{}", p.nodes.as_ref().unwrap().len());
        for q in p.pts.iter().filter(|q| q.x.abs() > 1.1) {
            assert!((q.x.hypot(q.y) - 20.0).abs() < 0.03, "{q:?}");
        }
    }
}

#[test]
fn missed_all_gone_and_odd_input() {
    assert!(one(vec![square()], true, &line(&[(100.0, 0.0), (100.0, 50.0)]), 4.0).is_none());
    assert_eq!(one(vec![circle(0.0, 0.0, 1.0)], false, &line(&[(-5.0, 0.0), (5.0, 0.0)]), 6.0).unwrap().len(), 0);
    assert!(one(vec![square()], false, &[], 4.0).is_none());
    assert!(one(vec![square()], false, &line(&[(0.0, 0.0)]), 0.0).is_none());
    // a scribble over itself
    let z: Vec<Pt> = (0..300).map(|i| Pt::new(20.0 + 25.0 * (i as f64 * 0.3).sin(), i as f64 * 0.13)).collect();
    let t = std::time::Instant::now();
    let out = one(vec![square()], false, &z, 3.0).unwrap();
    assert!(out.iter().all(|p| p.closed));
    assert!(t.elapsed().as_secs_f64() < 2.0, "{:?}", t.elapsed());
}

#[test]
fn a_wavy_swipe_leaves_few_nodes() {
    // whole-pixel mouse positions, 0.6 mm each
    let px = |v: f64| (v / 0.6).round() * 0.6;
    let l: Vec<Pt> = (0..80).map(|i| i as f64 / 79.0).map(|t| Pt::new(px(-10.0 + 140.0 * t), px(60.0 + 15.0 * (t * 9.0).sin()))).collect();
    let big = path(true, &[(0.0, 0.0), (120.0, 0.0), (120.0, 120.0), (0.0, 120.0)]);
    let t = std::time::Instant::now();
    let out = one(vec![big], true, &l, 12.0).unwrap();
    assert_eq!(out.len(), 2);
    for p in &out {
        let n = p.nodes.as_ref().unwrap().len();
        println!("{n} nodes, {:?}", t.elapsed());
        assert!(n < 30, "{n} nodes");
    }
}

#[test]
fn an_outline_with_an_opening_is_cut_like_a_shape() {
    // a square with an opening in its left side; a swipe through top and bottom
    let gap = path(false, &[(0.0, 10.0), (0.0, 0.0), (40.0, 0.0), (40.0, 40.0), (0.0, 40.0), (0.0, 30.0)]);
    let out = one(vec![gap.clone()], false, &line(&[(20.0, -10.0), (20.0, 50.0)]), 4.0).unwrap();
    assert_eq!(out.len(), 2, "{out:?}");
    let right = out.iter().find(|p| p.closed).expect("the far side is closed");
    assert!((area(right) - 18.0 * 40.0).abs() < 0.1);
    // the side with the opening is connected along the swipe, and keeps its opening
    let left = out.iter().find(|p| !p.closed).unwrap();
    let ends = [left.pts[0], *left.pts.last().unwrap()];
    assert!(ends.iter().all(|e| e.x.abs() < 0.01) && (ends[0].dist(ends[1]) - 20.0).abs() < 0.01, "{ends:?}");
    assert!(left.pts.windows(2).any(|w| (w[0].x - 18.0).abs() < 0.01 && (w[1].x - 18.0).abs() < 0.01 && w[0].dist(w[1]) > 39.0), "{left:?}");
    // a side missing altogether
    let u = path(false, &[(0.0, 0.0), (40.0, 0.0), (40.0, 40.0), (0.0, 40.0)]);
    assert!(one(vec![u], false, &line(&[(20.0, -10.0), (20.0, 50.0)]), 4.0).unwrap().iter().any(|p| p.closed));
    // wide open, but both sides are crossed: a V
    let v = path(false, &[(0.0, 0.0), (20.0, 40.0), (40.0, 0.0)]);
    let out = one(vec![v.clone()], false, &line(&[(-5.0, 20.0), (45.0, 20.0)]), 4.0).unwrap();
    assert_eq!((out.len(), out.iter().filter(|p| p.closed).count()), (2, 1), "{out:?}");
    // one side of it: a notch, still one line
    let out = one(vec![v], false, &line(&[(0.0, 20.0), (15.0, 20.0)]), 4.0).unwrap();
    assert!(out.len() == 1 && !out[0].closed, "{out:?}");
    // a wavy swipe through it leaves few nodes
    let wavy: Vec<(f64, f64)> = (0..60).map(|i| i as f64 / 59.0).map(|t| (-10.0 + 60.0 * t, 20.0 + 3.0 * (t * 9.0).sin())).collect();
    for p in one(vec![gap.clone()], false, &line(&wavy), 4.0).unwrap() {
        assert!(p.nodes.as_ref().is_some_and(|n| n.len() < 20), "{}", p.pts.len());
    }
    // through the opening: the lines run across to it
    let out = one(vec![gap], false, &line(&[(-10.0, 20.0), (50.0, 20.0)]), 4.0).unwrap();
    assert_eq!(out.len(), 2, "{out:?}");
    for p in &out {
        let y = if p.pts.iter().any(|q| q.y < 1.0) { 18.0 } else { 22.0 };
        assert!(!p.closed && p.pts.windows(2).any(|w| (w[0].y - y).abs() < 0.01 && (w[1].y - y).abs() < 0.01 && w[0].dist(w[1]) > 39.9), "{p:?}");
    }
}

#[test]
fn a_line_with_nothing_to_connect_to_gets_a_gap() {
    let arc = path(false, &(0..100).map(|i| 1.0 + i as f64 / 99.0).map(|t| (20.0 * t.cos(), 20.0 * t.sin())).collect::<Vec<_>>());
    let out = one(vec![arc], false, &line(&[(0.0, 30.0), (0.0, 12.0)]), 2.0).unwrap();
    assert!(out.len() == 2 && out.iter().all(|p| !p.closed));
}

#[test]
fn loose_lines_are_connected_along_both_sides() {
    let item = |p: Vec<Path>, layer: &str| EraseItem { paths: p, filled: false, layer: layer.into() };
    let top = || path(false, &[(0.0, 0.0), (40.0, 0.0)]);
    let bottom = || path(false, &[(40.0, 30.0), (0.0, 30.0)]); // drawn the other way
    let down = line(&[(20.0, -10.0), (20.0, 40.0)]);
    let ok = |ps: &[Path]| {
        assert_eq!(ps.len(), 2, "{ps:?}");
        for p in ps {
            let long: f64 = p.pts.windows(2).map(|w| w[0].dist(w[1])).sum();
            assert!(!p.closed && (long - (18.0 + 30.0 + 18.0)).abs() < 0.05, "{long} {p:?}");
            let x = if p.pts[0].x < 20.0 { 18.0 } else { 22.0 };
            assert!(p.pts.windows(2).any(|w| (w[0].x - x).abs() < 0.02 && (w[1].x - x).abs() < 0.02 && w[0].dist(w[1]) > 29.0), "{p:?}");
        }
    };
    // two lines of one object
    ok(&one(vec![top(), bottom()], false, &down, 4.0).unwrap());
    // two objects of one layer: the two pieces belong to the first, the second is used up
    let e = erase(&[item(vec![top()], "a"), item(vec![bottom()], "a")], &down, 4.0, true);
    let a = e[0].as_ref().unwrap();
    assert!(a.rest.is_empty() && a.pieces.len() == 2);
    ok(&a.pieces.concat());
    assert!(e[1].as_ref().is_some_and(|b| b.rest.is_empty() && b.pieces.is_empty()));
    // of two layers, or only disconnecting: gaps
    for (l, connect) in [("b", true), ("a", false)] {
        let e = erase(&[item(vec![top()], "a"), item(vec![bottom()], l)], &down, 4.0, connect);
        assert!(e.iter().flatten().all(|x| x.pieces.len() == 2 && x.pieces.iter().flatten().all(|p| p.pts.len() == 2)), "{e:?}");
    }
    // a swipe that ends between them crosses only one
    let out = one(vec![top(), bottom()], false, &line(&[(20.0, -10.0), (20.0, 15.0)]), 4.0).unwrap();
    assert!(out.len() == 3 && out.iter().all(|p| p.pts.len() == 2));
    // a shape in two loose halves, cut across both: the far side closes up, and a curved swipe is followed
    let l = path(false, &[(20.0, 0.0), (0.0, 0.0), (0.0, 30.0), (60.0, 30.0)]);
    let r = path(false, &[(30.0, 0.0), (60.0, 0.0), (60.0, 28.0)]);
    let bend: Vec<(f64, f64)> = (0..60).map(|i| i as f64 / 59.0).map(|t| (45.0 + 4.0 * (t * 6.0).sin(), -8.0 + 46.0 * t)).collect();
    let out = one(vec![l, r], false, &line(&bend), 4.0).unwrap();
    assert_eq!(out.len(), 2);
    for p in &out {
        assert!(p.nodes.as_ref().is_none_or(|n| n.len() < 25), "{}", p.nodes.as_ref().unwrap().len());
        let mid = p.resolved(0.005);
        assert!(mid.pts.iter().filter(|q| q.y > 3.0 && q.y < 27.0 && q.x > 35.0 && q.x < 55.0).count() > 3, "follows the bend");
    }
    // a wave: every bump is closed off
    let wave = path(false, &(0..200).map(|i| i as f64 / 199.0).map(|t| (t * 100.0, 20.0 * (t * 20.0).sin())).collect::<Vec<_>>());
    let out = one(vec![wave], false, &line(&[(-5.0, 10.0), (105.0, 10.0)]), 2.0).unwrap();
    assert!(out.iter().filter(|p| p.closed).count() >= 3, "{}", out.len());
}

#[test]
fn what_comes_apart_becomes_objects_of_its_own() {
    let at = |p: Path, dx: f64| Path::new(p.pts.iter().map(|q| Pt::new(q.x + dx, q.y)).collect(), p.closed);
    let hole = path(true, &[(5.0, 5.0), (35.0, 5.0), (35.0, 35.0), (5.0, 35.0)]);
    let down = line(&[(20.0, -10.0), (20.0, 50.0)]);
    let sizes = |e: &Erased| (e.rest.len(), e.pieces.iter().map(|p| p.len()).collect::<Vec<_>>());
    // one shape, two objects
    assert_eq!(sizes(&split(vec![square()], false, &down, 4.0).unwrap()), (0, vec![1, 1]));
    // a notch doesn't split it
    assert_eq!(sizes(&split(vec![square()], false, &line(&[(20.0, -10.0), (20.0, 20.0)]), 4.0).unwrap()), (1, vec![]));
    // the shape beside it (with its hole) stays as it was
    let e = split(vec![square(), at(square(), 60.0), at(hole.clone(), 60.0)], true, &down, 4.0).unwrap();
    assert_eq!(sizes(&e), (2, vec![1, 1]));
    // a piece keeps its hole: cut to the right of it
    let small = path(true, &[(5.0, 5.0), (15.0, 5.0), (15.0, 15.0), (5.0, 15.0)]);
    let mut n = sizes(&split(vec![square(), small], true, &line(&[(30.0, -10.0), (30.0, 50.0)]), 4.0).unwrap());
    n.1.sort();
    assert_eq!(n, (0, vec![1, 2]));
    // an island in a hole is a part of its own
    let island = path(true, &[(10.0, 10.0), (30.0, 10.0), (30.0, 30.0), (10.0, 30.0)]);
    assert_eq!(sizes(&split(vec![square(), hole, island], true, &line(&[(20.0, 8.0), (20.0, 32.0)]), 4.0).unwrap()), (2, vec![1, 1]));
    // an open line, and one it misses
    let e = split(vec![path(false, &[(0.0, 0.0), (40.0, 0.0)]), path(false, &[(0.0, 90.0), (40.0, 90.0)])], false, &down, 4.0).unwrap();
    assert_eq!(sizes(&e), (1, vec![1, 1]));
}

#[test]
fn big_artwork_is_quick() {
    let mut all = vec![path(true, &[(-10.0, -10.0), (610.0, -10.0), (610.0, 610.0), (-10.0, 610.0)])];
    all.extend((0..3600).map(|i| circle(((i % 60) * 10) as f64, ((i / 60) * 10) as f64, 3.0)));
    let t = std::time::Instant::now();
    let e = split(all, true, &line(&[(-20.0, 300.0), (620.0, 300.0)]), 1.0).unwrap();
    println!("{:?}", t.elapsed());
    assert_eq!(e.pieces.len(), 2); // above and below; the holes it crossed are part of their edges
    assert_eq!(e.pieces.iter().map(|p| p.len()).sum::<usize>(), 2 + 3600 - 60);
    assert!(t.elapsed().as_secs_f64() < 15.0, "{:?}", t.elapsed());
}

#[test]
fn disconnecting_only_makes_gaps() {
    let cut = |p: Vec<Path>, filled: bool, l: &[(f64, f64)]| erase(&[EraseItem { paths: p, filled, layer: String::new() }], &line(l), 4.0, false).remove(0);
    let through = [(20.0, -10.0), (20.0, 50.0)];
    // a square becomes two open lines, each an object: round the corners, nothing along the swipe
    let e = cut(vec![square()], true, &through).unwrap();
    assert!(e.rest.is_empty() && e.pieces.len() == 2, "{e:?}");
    for p in e.pieces.iter().flatten() {
        assert!(!p.closed && p.pts.windows(2).map(|w| w[0].dist(w[1])).sum::<f64>() > 75.9, "{p:?}");
        assert!(p.pts.windows(2).all(|w| (w[0].x - w[1].x).abs() > 1e-6 || (w[0].x - 20.0).abs() > 2.1), "a line along the swipe: {p:?}");
    }
    // one side: still one line, all the way round
    let e = cut(vec![square()], false, &[(20.0, -10.0), (20.0, 20.0)]).unwrap();
    assert!(e.pieces.is_empty() && e.rest.len() == 1 && !e.rest[0].closed);
    let long: f64 = e.rest[0].pts.windows(2).map(|w| w[0].dist(w[1])).sum();
    assert!((long - 156.0).abs() < 1e-6, "{long}");
    // over the corner it starts at
    let e = cut(vec![square()], false, &[(0.0, 0.0)]).unwrap();
    assert!(e.pieces.is_empty() && e.rest.len() == 1);
    // the middle of a filled shape: no line there
    assert!(cut(vec![square()], true, &[(15.0, 20.0), (25.0, 20.0)]).is_none());
    // a circle keeps its curves
    let e = cut(vec![circle(20.0, 20.0, 15.0)], false, &through).unwrap();
    assert!(e.pieces.len() == 2 && e.pieces.iter().flatten().all(|p| !p.closed && p.nodes.as_ref().is_some_and(|n| n.len() < 8)));
}

#[test]
fn gaps_from_earlier_erasing_are_mended() {
    let item = |p: Vec<Path>, layer: &str| EraseItem { paths: p, filled: false, layer: layer.into() };
    // a circle and a square, both disconnected by one swipe across them
    let shapes = || vec![item(vec![circle(30.0, 30.0, 25.0)], "a"), item(vec![path(true, &[(70.0, 5.0), (120.0, 5.0), (120.0, 55.0), (70.0, 55.0)])], "a")];
    let old = erase(&shapes(), &line(&[(0.0, 24.0), (130.0, 36.0)]), 5.0, false);
    let halves: Vec<Vec<Path>> = old.into_iter().flatten().flat_map(|e| e.pieces).collect();
    assert_eq!(halves.len(), 4);
    let left = |e: &[Option<Erased>]| e.iter().flatten().flat_map(|e| std::iter::once(e.rest.clone()).chain(e.pieces.clone())).filter(|p| !p.is_empty()).collect::<Vec<_>>();
    let check = |items: Vec<EraseItem>, l: &[(f64, f64)]| {
        // what the swipe doesn't touch stays as it was, gaps too
        let touched: Vec<bool> = [30.0, 95.0].iter().map(|x| l.iter().any(|q| q.0 == *x) || l.iter().any(|q| q.0 == 0.0)).collect();
        let all = left(&erase(&items, &line(l), 5.0, true));
        let got: Vec<Vec<Path>> = all.concat().into_iter().filter(|p| touched[(p.pts[0].x > 60.0) as usize]).map(|p| vec![p]).collect();
        let mut a: Vec<f64> = got.iter().map(|p| { assert!(p.len() == 1 && p[0].closed, "{p:?}"); area(&p[0]) }).collect();
        a.sort_by(f64::total_cmp);
        // as if the old swipe had never been
        let mut b: Vec<f64> = left(&erase(&shapes(), &line(l), 5.0, true)).iter().filter(|p| touched[(p[0].pts[0].x > 60.0) as usize]).map(|p| area(&p[0])).collect();
        b.sort_by(f64::total_cmp);
        assert!(a.len() == b.len() && a.iter().zip(&b).all(|(x, y)| (x - y).abs() < 0.02 * y), "{a:?} {b:?}");
        a.len()
    };
    // each half an object, and all of them in one object
    for items in [halves.iter().map(|h| item(h.clone(), "a")).collect::<Vec<_>>(), vec![item(halves.concat(), "a")]] {
        assert_eq!(check(items.clone(), &[(30.0, -5.0), (30.0, 65.0)]), 2); // across the old trail
        assert_eq!(check(items.clone(), &[(0.0, 24.0), (130.0, 36.0)]), 4); // right along it
        assert_eq!(check(items, &[(95.0, -5.0), (95.0, 65.0)]), 2);
    }
    // not from another layer, and not when only disconnecting
    let two = |l: &str| vec![item(halves[0].clone(), "a"), item(halves[1].clone(), l)];
    assert!(left(&erase(&two("b"), &line(&[(30.0, -5.0), (30.0, 65.0)]), 5.0, true)).iter().flatten().any(|p| !p.closed));
    assert!(left(&erase(&two("a"), &line(&[(30.0, -5.0), (30.0, 65.0)]), 5.0, false)).iter().flatten().all(|p| !p.closed));
    // four separate lines that meet at the corners are a shape
    let sides: Vec<EraseItem> = [(0.0, 0.0, 40.0, 0.0), (40.0, 40.0, 40.0, 0.0), (40.0, 40.0, 0.0, 40.0), (0.0, 0.0, 0.0, 40.0)].iter().map(|s| item(vec![path(false, &[(s.0, s.1), (s.2, s.3)])], "a")).collect();
    let got = left(&erase(&sides, &line(&[(20.0, -5.0), (20.0, 45.0)]), 4.0, true));
    assert!(got.len() == 2 && got.iter().all(|p| p.len() == 1 && p[0].closed && (area(&p[0]) - 720.0).abs() < 0.2), "{got:?}");
    // a dashed line and hatching stay as they are
    let dashes: Vec<Path> = (0..8).map(|i| path(false, &[(i as f64 * 10.0, 0.0), (i as f64 * 10.0 + 8.5, 0.0)])).collect();
    let got = left(&erase(&[item(dashes, "a")], &line(&[(34.0, -5.0), (34.0, 5.0)]), 2.0, true)).concat();
    assert_eq!(got.len(), 9);
}

#[test]
fn along_a_line_only_takes_the_line_away() {
    let hand = |a: (f64, f64), b: (f64, f64), shake: f64| -> Vec<Pt> {
        let l = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();
        let n = (-(b.1 - a.1) / l, (b.0 - a.0) / l);
        (0..60).map(|i| i as f64 / 59.0).map(|t| (t, shake * (t * 17.0).sin())).map(|(t, s)| Pt::new(a.0 + (b.0 - a.0) * t + n.0 * s, a.1 + (b.1 - a.1) * t + n.1 * s)).collect()
    };
    let long = |p: &Path| p.pts.windows(2).map(|w| w[0].dist(w[1])).sum::<f64>();
    let big = || path(true, &[(0.0, 0.0), (100.0, 0.0), (100.0, 100.0), (0.0, 100.0)]);
    // down the left side, not quite straight, also starting and ending past it
    for (from, to, left) in [(10.0, 90.0, 316.0), (-8.0, 108.0, 296.0)] {
        let out = one(vec![big()], false, &hand((0.5, from), (-0.5, to), 1.0), 4.0).unwrap();
        assert!(out.len() == 1 && !out[0].closed && (long(&out[0]) - left).abs() < 3.0, "{} {}", out.len(), long(&out[0]));
    }
    // it shows early on that it's going along
    let out = one(vec![big()], false, &hand((0.0, 40.0), (0.3, 43.0), 0.0), 4.0).unwrap();
    assert!(out.len() == 1 && !out[0].closed);
    // round part of a circle
    let round: Vec<Pt> = (0..60).map(|i| i as f64 / 59.0 * 2.5).map(|t| Pt::new(50.0 + 30.4 * t.cos(), 50.0 + 29.6 * t.sin())).collect();
    let out = one(vec![circle(50.0, 50.0, 30.0)], false, &round, 4.0).unwrap();
    assert!(out.len() == 1 && !out[0].closed);
    // down one line of a grid: the ones it crosses aren't connected
    let grid: Vec<Path> = (0..5).flat_map(|i| [path(false, &[(i as f64 * 20.0, 0.0), (i as f64 * 20.0, 80.0)]), path(false, &[(0.0, i as f64 * 20.0), (80.0, i as f64 * 20.0)])]).collect();
    let out = one(grid, false, &hand((40.0, -5.0), (40.0, 85.0), 0.8), 4.0).unwrap();
    assert!(out.len() == 14 && out.iter().all(|p| !p.closed && p.pts.len() == 2), "{}", out.len());
    // across is still a cut: square on, at a slant, and close beside an edge
    for (a, b) in [((50.0, -10.0), (50.0, 110.0)), ((-10.0, 20.0), (110.0, 80.0)), ((20.0, -10.0), (60.0, 110.0)), ((5.0, -10.0), (5.0, 110.0))] {
        let out = one(vec![big()], false, &hand(a, b, 0.8), 4.0).unwrap();
        assert!(out.len() == 2 && out.iter().all(|p| p.closed), "{a:?}");
    }
    // a short one across a side, and one down the middle of a narrow bar
    assert!(one(vec![big()], false, &hand((-5.0, 50.0), (8.0, 52.0), 0.0), 4.0).unwrap()[0].closed);
    let bar = path(true, &[(0.0, 0.0), (3.0, 0.0), (3.0, 100.0), (0.0, 100.0)]);
    assert!(one(vec![bar], false, &hand((1.5, 30.0), (1.5, 60.0), 0.1), 4.0).unwrap().iter().all(|p| p.closed));
    // the edge of a filled shape is shaved off
    let out = one(vec![big()], true, &hand((0.0, -8.0), (0.0, 108.0), 0.5), 4.0).unwrap();
    assert!(out.len() == 1 && out[0].closed && (area(&out[0]) - 9800.0).abs() < 60.0);
}
