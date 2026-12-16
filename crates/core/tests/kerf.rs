//! Kerf on Cut layers: the job's cuts move by the kerf offset to the waste side.

use pilight_core::model::*;
use pilight_core::{generate, machine, ImageStore, Output};

fn sq(x: f64, y: f64, s: f64) -> Path {
    Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true)
}
fn cut(kerf_offset: f64) -> Layer {
    Layer { cut: true, kerf_offset, ..Default::default() }
}
/// Layers "0", "1"… each with these paths, every path an object of its own.
fn doc(layers: Vec<(Layer, Vec<Path>)>) -> Doc {
    let mut d = Doc::default();
    d.layers.clear();
    for (n, (l, paths)) in layers.into_iter().enumerate() {
        d.layers.push(Layer { id: n.to_string(), ..l });
        for (k, p) in paths.into_iter().enumerate() {
            d.items.push(Item::Vector(VectorItem { id: format!("{n}-{k}"), layer_id: n.to_string(), name: "s".into(), paths: vec![p] }));
        }
    }
    d
}
fn run(layers: Vec<(Layer, Vec<Path>)>) -> Output {
    generate(&doc(layers), &machine::presets().remove(0), &ImageStore::new()).unwrap()
}
/// Width of each burned loop, in the order they're cut.
fn widths(o: &Output) -> Vec<f64> {
    let mut all: Vec<(f32, f32)> = vec![];
    let mut on = false;
    for s in &o.preview {
        if s[4] > 0.0 {
            if !on {
                all.push((f32::MAX, f32::MIN));
            }
            let l = all.last_mut().unwrap();
            *l = (l.0.min(s[0]).min(s[2]), l.1.max(s[0]).max(s[2]));
        }
        on = s[4] > 0.0;
    }
    all.iter().map(|w| ((w.1 - w.0) as f64 * 1000.0).round() / 1000.0).collect()
}

#[test]
fn outlines_grow_holes_shrink_and_islands_grow() {
    let part = || vec![sq(50.0, 50.0, 100.0), sq(70.0, 70.0, 40.0), sq(80.0, 80.0, 10.0)];
    let o = run(vec![(cut(0.1), part())]);
    assert_eq!(widths(&o), [10.2, 39.8, 100.2]);
    assert!(o.warnings.is_empty(), "{:?}", o.warnings);
    // negative: the other way
    let o = run(vec![(cut(-0.1), part())]);
    assert_eq!(widths(&o), [9.8, 40.2, 99.8]);
    assert!(o.warnings.is_empty(), "{:?}", o.warnings);
    // off, and a Line layer with an offset left on it
    assert_eq!(widths(&run(vec![(cut(0.0), part())])), [10.0, 40.0, 100.0]);
    assert_eq!(widths(&run(vec![(Layer { cut: false, ..cut(0.1) }, part())])), [10.0, 40.0, 100.0]);
}

#[test]
fn holes_on_a_layer_of_their_own() {
    // as LightBurn: only shapes on the same layer make a hole, so one on its own layer goes the way the number says
    let o = run(vec![(cut(-0.1), vec![sq(70.0, 70.0, 10.0)]), (cut(0.1), vec![sq(50.0, 50.0, 100.0)])]);
    assert_eq!(widths(&o), [9.8, 100.2]);
    let o = run(vec![(cut(0.1), vec![sq(70.0, 70.0, 10.0)]), (cut(0.1), vec![sq(50.0, 50.0, 100.0)])]);
    assert_eq!(widths(&o), [10.2, 100.2]);
    // a sub-layer's copies are a layer of their own
    // (and an outline drawn twice counts once, below)
    let o = run(vec![(cut(0.1), vec![sq(50.0, 50.0, 100.0), sq(70.0, 70.0, 10.0)]), (cut(0.1), vec![sq(50.0, 50.0, 100.0), sq(70.0, 70.0, 10.0)])]);
    assert_eq!(widths(&o), [9.8, 100.2, 9.8, 100.2]);
    let twice = run(vec![(cut(0.1), vec![sq(50.0, 50.0, 100.0), sq(50.0, 50.0, 100.0), sq(70.0, 70.0, 10.0)])]);
    assert_eq!(widths(&twice)[0], 9.8);
    assert!(o.warnings.is_empty(), "{:?}", o.warnings);
}

#[test]
fn what_it_cannot_do_is_said() {
    let said = |o: &Output, w: &str| o.warnings.len() == 1 && o.warnings[0].contains(w);
    // a hole that would vanish stays on its line
    let o = run(vec![(cut(0.1), vec![sq(50.0, 50.0, 100.0), sq(70.0, 70.0, 0.15)])]);
    assert_eq!(widths(&o), [0.15, 100.2]);
    assert!(said(&o, "1 shape is too small"), "{:?}", o.warnings);
    // a shared edge, and parts nearer than twice the offset; far enough apart is fine
    for gap in [0.0, 0.1] {
        let o = run(vec![(cut(0.1), vec![sq(50.0, 50.0, 20.0), sq(70.0 + gap, 50.0, 20.0)])]);
        assert!(said(&o, "too close together"), "{gap}: {:?}", o.warnings);
    }
    assert!(run(vec![(cut(0.1), vec![sq(50.0, 50.0, 20.0), sq(70.3, 50.0, 20.0)])]).warnings.is_empty());
    // a part in a hole, too near its edge
    let o = run(vec![(cut(0.1), vec![sq(50.0, 50.0, 100.0), sq(70.0, 70.0, 20.0), sq(70.1, 75.0, 5.0)])]);
    assert!(said(&o, "too close together"), "{:?}", o.warnings);
    // negative: the hole grows into the edge
    let o = run(vec![(cut(-0.1), vec![sq(50.0, 50.0, 100.0), sq(50.1, 70.0, 20.0)])]);
    assert!(said(&o, "too close together"), "{:?}", o.warnings);
    // a slit in an outline closes up
    let slit = Path::new([(50.0, 50.0), (60.0, 50.0), (60.0, 60.0), (60.1, 60.0), (60.1, 50.0), (70.0, 50.0), (70.0, 70.0), (50.0, 70.0)].iter().map(|&(x, y)| Pt::new(x, y)).collect(), true);
    let o = run(vec![(cut(0.1), vec![slit])]);
    assert!(said(&o, "slot or gap"), "{:?}", o.warnings);
    // open lines stay put; a line whose ends meet is a shape
    let o = run(vec![(cut(0.1), vec![Path::new(vec![Pt::new(50.0, 50.0), Pt::new(80.0, 50.0)], false)])]);
    assert_eq!(widths(&o), [30.0]);
    assert!(said(&o, "open ends"), "{:?}", o.warnings);
    let mut p = sq(50.0, 50.0, 20.0);
    p.pts.push(p.pts[0]);
    p.closed = false;
    assert_eq!(widths(&run(vec![(cut(0.1), vec![p])])), [20.2]);
}

#[test]
fn curves_stay_round_and_quiet() {
    let ring = |r: f64, n: usize| Path::new((0..n).map(|i| { let a = i as f64 / n as f64 * std::f64::consts::TAU; Pt::new(100.0 + r * a.cos(), 100.0 + r * a.sin()) }).collect(), true);
    let o = run(vec![(cut(0.1), vec![ring(40.0, 200), ring(1.5, 40)])]);
    let w = widths(&o);
    assert!((w[0] - 2.8).abs() < 0.01 && (w[1] - 80.2).abs() < 0.01, "{w:?}");
    // a sharp star, 5 points
    let star = Path::new((0..10).map(|i| { let (a, r) = (i as f64 / 10.0 * std::f64::consts::TAU, if i % 2 == 0 { 30.0 } else { 8.0 }); Pt::new(100.0 + r * a.cos(), 100.0 + r * a.sin()) }).collect(), true);
    let s = run(vec![(cut(0.1), vec![star])]);
    assert!(o.warnings.is_empty() && s.warnings.is_empty(), "{:?} {:?}", o.warnings, s.warnings);
}

#[test]
fn tabs_and_lead_in_follow_the_moved_cut() {
    let o = run(vec![(Layer { tabs: true, tab_count: 4, tab_size: 2.0, ..cut(0.1) }, vec![sq(50.0, 50.0, 100.0)])]);
    let len: f64 = o.preview.iter().filter(|s| s[4] > 0.0).map(|s| ((s[2] - s[0]) as f64).hypot((s[3] - s[1]) as f64)).sum();
    assert!((len - (400.8 - 8.0)).abs() < 0.01, "{len}");
    let o = run(vec![(Layer { lead_in: 3.0, ..cut(0.1) }, vec![sq(50.0, 50.0, 100.0)])]);
    let min = o.preview.iter().filter(|s| s[4] > 0.0).map(|s| s[0]).fold(f32::MAX, f32::min);
    assert!(min < 49.9, "{min}");
}

#[test]
fn many_parts_stay_quick() {
    let parts = (0..900).flat_map(|i| { let (x, y) = ((i % 30) as f64 * 12.0 + 5.0, (i / 30) as f64 * 12.0 + 5.0); [sq(x, y, 10.0), sq(x + 3.0, y + 3.0, 3.0)] }).collect();
    let t = std::time::Instant::now();
    let o = run(vec![(cut(0.1), parts)]);
    println!("1800 shapes: {:?} {:?}", t.elapsed(), o.warnings);
    assert_eq!(widths(&o).iter().filter(|w| **w == 2.8).count(), 900);
}
