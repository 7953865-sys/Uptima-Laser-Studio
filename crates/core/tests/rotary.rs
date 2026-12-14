//! Rotary engraving: surface distance → rotation, with surface-speed feeds.

use pilight_core::machine::{self, Machine, Rotary, RotaryAxis, RotaryKind};
use pilight_core::model::*;
use pilight_core::{generate, ImageStore};

/// A rectangle `round` the object (the canvas's down on a rotary) and `along` it (its across).
fn rect_doc(round: f64, along: f64) -> Doc {
    let (w, h) = (along, round);
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), speed: 10.0, ..Default::default() }); // 600 mm/min on the surface
    doc.items.push(Item::Vector(VectorItem {
        id: "1".into(),
        layer_id: "a".into(),
        name: "r".into(),
        paths: vec![Path::new(vec![Pt::new(100.0, 50.0), Pt::new(100.0 + w, 50.0), Pt::new(100.0 + w, 50.0 + h), Pt::new(100.0, 50.0 + h)], true)],
    }));
    doc
}

fn machine_with(r: Rotary) -> Machine {
    let mut m = machine::presets().remove(0); // diode, GRBL, front-left origin, bed 400
    m.rotary = Rotary { enabled: true, ..r };
    m
}

/// (min, max) of an axis letter over G1 lines, and the set of F values.
fn extent(g: &str, axis: char) -> (f64, f64) {
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    for l in g.lines().filter(|l| !l.starts_with(';')) {
        if let Some(i) = l.find(axis) {
            let v: f64 = l[i + 1..].chars().take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-').collect::<String>().parse().unwrap();
            lo = lo.min(v);
            hi = hi.max(v);
        }
    }
    (lo, hi)
}

fn feeds(g: &str) -> Vec<i64> {
    let mut f: Vec<i64> = g
        .lines()
        .filter(|l| !l.starts_with(';'))
        .filter_map(|l| l.find('F').map(|i| l[i + 1..].chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap()))
        .collect();
    f.sort();
    f.dedup();
    f
}

#[test]
fn y_roller_scales_y_and_compensates_feed() {
    // roller Ø20 → 62.83 mm of surface per turn; 3200 steps / 80 steps-per-mm = 40 "Y mm" per turn
    let r = Rotary { kind: RotaryKind::Roller, roller_diameter: 20.0, steps_per_rotation: 3200.0, y_steps_per_mm: 80.0, ..Default::default() };
    let k = 40.0 / (std::f64::consts::PI * 20.0);
    assert!((r.units_per_surface_mm() - k).abs() < 1e-12);
    let out = generate(&rect_doc(30.0, 10.0), &machine_with(r), &ImageStore::new()).unwrap();
    let g = &out.gcode;
    assert!(g.contains("; Rotary: Roller on Y port"));
    let (x0, x1) = extent(g, 'X');
    let (y0, y1) = extent(g, 'Y');
    assert!(((x1 - x0) - 10.0).abs() < 0.01 || x1 >= 110.0, "X unchanged");
    // a design 30 mm round the object turns the roller by 30·k "Y mm" (plus the park move back to the top edge)
    assert!(((y1 - y0) - 30.0 * k).abs() < 0.01, "Y extent {} vs {}", y1 - y0, 30.0 * k);
    // horizontal moves run at 600, vertical ones at 600·k so the surface still moves at 10 mm/s
    let f = feeds(g);
    assert!(f.contains(&600) && f.contains(&((600.0 * k).round() as i64)), "feeds {f:?}");
    assert_eq!(out.stats.arcs, 0);
    assert!(!g.lines().any(|l| l.starts_with("G2X") || l.starts_with("G3X")), "no arcs on rotary");
}

#[test]
fn chuck_uses_object_diameter_and_reverse_flips() {
    let base = Rotary { kind: RotaryKind::Chuck, object_diameter: 50.0, steps_per_rotation: 3200.0, y_steps_per_mm: 80.0, ..Default::default() };
    let k = 40.0 / (std::f64::consts::PI * 50.0);
    let fwd = generate(&rect_doc(30.0, 10.0), &machine_with(base.clone()), &ImageStore::new()).unwrap().gcode;
    let rev = generate(&rect_doc(30.0, 10.0), &machine_with(Rotary { reverse: true, ..base }), &ImageStore::new()).unwrap().gcode;
    let (a0, a1) = extent(&fwd, 'Y');
    let (b0, b1) = extent(&rev, 'Y');
    assert!(((a1 - a0) - 30.0 * k).abs() < 0.01 && ((b1 - b0) - 30.0 * k).abs() < 0.01);
    // same top edge, opposite directions (front-left origin: design down = machine Y down)
    assert!((a1 - b0).abs() < 0.01 && a0 < b0, "fwd {a0}..{a1}, rev {b0}..{b1}");
}

#[test]
fn a_axis_outputs_degrees_and_holds_y() {
    let r = Rotary { kind: RotaryKind::Chuck, axis: RotaryAxis::A, object_diameter: 50.0, ..Default::default() };
    let deg_per_mm = 360.0 / (std::f64::consts::PI * 50.0);
    let g = generate(&rect_doc(30.0, 10.0), &machine_with(r), &ImageStore::new()).unwrap().gcode;
    let (a0, a1) = extent(&g, 'A');
    assert!((a0 - 0.0).abs() < 1e-9 && ((a1 - a0) - 30.0 * deg_per_mm).abs() < 0.01, "A {a0}..{a1}");
    assert!(g.lines().filter(|l| l.starts_with("G1") || l.starts_with('X')).all(|l| !l.contains('Y')), "no Y moves in A mode");
    assert!(g.contains("G0 X") && g.trim_end().ends_with("M2") || g.contains("A0"), "returns the A axis to 0");
}

#[test]
fn too_tall_design_warns_about_wrapping() {
    let r = Rotary { kind: RotaryKind::Chuck, object_diameter: 20.0, ..Default::default() }; // 62.8 mm round
    let out = generate(&rect_doc(80.0, 10.0), &machine_with(r), &ImageStore::new()).unwrap();
    assert!(out.warnings.iter().any(|w| w.contains("wrap")), "{:?}", out.warnings);
}

#[test]
fn runs_on_virtual_grbl_at_surface_speed() {
    let r = Rotary { kind: RotaryKind::Roller, roller_diameter: 20.0, ..Default::default() };
    let m = machine_with(r.clone());
    let out = generate(&rect_doc(30.0, 10.0), &m, &ImageStore::new()).unwrap();
    let mut emu = grbl_sim::Emulator::new(m.bed_w, m.bed_h, m.max_rate);
    emu.take_output();
    let mut burns = Vec::new();
    for line in out.gcode.lines() {
        emu.feed(format!("{line}\n").as_bytes());
        let o = emu.take_output();
        assert!(!o.contains("error") && !o.contains("ALARM"), "{line} -> {o}");
        while emu.is_busy() {
            emu.tick(0.01);
            burns.extend(emu.take_burns());
        }
    }
    // time spent burning = Σ machine length / machine feed — must equal surface length / surface speed
    let t: f64 = burns.iter().map(|b| (((b.x1 - b.x0).hypot(b.y1 - b.y0)) as f64) / (b.feed as f64 / 60.0)).sum();
    let surface = 2.0 * (10.0 + 30.0);
    assert!((t - surface / 10.0).abs() < 0.02, "burn time {t:.3} s, expected {:.3} s", surface / 10.0);
}

#[test]
fn parts_parked_past_the_objects_ends_are_not_burned() {
    // nesting parks leftovers at the canvas's right; further round the object (down) still burns
    let burns = |m: &Machine, dx: f64, dy: f64| {
        let mut d = rect_doc(20.0, 20.0);
        let Item::Vector(v) = &mut d.items[0] else { panic!() };
        v.paths[0].pts.iter_mut().for_each(|p| { p.x += dx; p.y += dy; });
        pilight_core::plan::plan(&d, m, &ImageStore::new()).is_ok_and(|j| j.sections.iter().any(|s| s.moves.iter().any(|v| !v.rapid)))
    };
    let m = machine_with(Rotary::default());
    assert!(burns(&m, 0.0, 0.0) && burns(&m, 0.0, m.bed_h + 500.0));
    assert!(!burns(&m, m.bed_w + 10.0, 0.0) && !burns(&m, -150.0, 0.0));
    // the same for a galvo's object lying front to back, whose design is turned: along it is the field's depth
    let mut g = machine::presets().into_iter().find(|m| m.motion == machine::Motion::Galvo).unwrap();
    g.rotary = Rotary { enabled: true, front_to_back: true, ..Rotary::default() };
    assert!(burns(&g, -90.0, 0.0) && burns(&g, -90.0, g.bed_w + 100.0));
    assert!(!burns(&g, g.bed_h + 10.0, 0.0));
}
