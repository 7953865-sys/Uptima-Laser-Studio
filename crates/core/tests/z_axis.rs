//! Focus offset and step-down per pass on machines with a Z axis.

use grbl_sim::Emulator;
use pilight_core::machine::{self, Machine};
use pilight_core::model::*;
use pilight_core::{generate, ImageStore};

fn doc(layer: Layer) -> Doc {
    let mut d = Doc::default();
    d.layers.push(Layer { id: "a".into(), ..layer });
    d.items.push(Item::Vector(VectorItem {
        id: "1".into(),
        layer_id: "a".into(),
        name: "sq".into(),
        paths: vec![Path::new(vec![Pt::new(50.0, 50.0), Pt::new(70.0, 50.0), Pt::new(70.0, 70.0), Pt::new(50.0, 70.0)], true)],
    }));
    d
}

fn machine_z(on: bool, reverse: bool) -> Machine {
    let mut m = machine::presets().remove(0);
    m.z_axis = on;
    m.z_reverse = reverse;
    m
}

/// The relative Z moves in the G-code, in order.
fn z_moves(g: &str) -> Vec<f64> {
    g.lines().filter_map(|l| l.strip_prefix("G0 Z").map(|v| v.parse().unwrap())).collect()
}

#[test]
fn steps_down_each_pass_and_comes_back() {
    let layer = Layer { passes: 3, z_offset: 0.5, z_step: 1.5, ..Default::default() };
    let g = generate(&doc(layer.clone()), &machine_z(true, false), &ImageStore::new()).unwrap().gcode;
    // deeper = −Z: down 0.5, then 1.5 per pass, then all the way back up
    assert_eq!(z_moves(&g), vec![-0.5, -1.5, -1.5, 3.5]);
    assert!(g.contains("G91\nG0 Z-0.5\nG90"));
    assert!(g.contains("; focus 3.5 mm below the surface"));
    // the return happens before the park move at the end
    let back = g.rfind("G0 Z3.5").unwrap();
    assert!(back < g.rfind("M2").unwrap());
    // reversed machines move the other way
    let r = generate(&doc(layer.clone()), &machine_z(true, true), &ImageStore::new()).unwrap().gcode;
    assert_eq!(z_moves(&r), vec![0.5, 1.5, 1.5, -3.5]);
    // no Z axis: no Z moves at all
    let n = generate(&doc(layer), &machine_z(false, false), &ImageStore::new()).unwrap().gcode;
    assert!(z_moves(&n).is_empty() && !n.contains('Z'));
}

#[test]
fn no_offsets_means_no_z_moves() {
    let g = generate(&doc(Layer { passes: 4, ..Default::default() }), &machine_z(true, false), &ImageStore::new()).unwrap().gcode;
    assert!(z_moves(&g).is_empty());
}

#[test]
fn virtual_laser_ends_at_the_starting_focus() {
    let m = machine_z(true, false);
    let g = generate(&doc(Layer { passes: 2, z_offset: 1.0, z_step: 2.0, ..Default::default() }), &m, &ImageStore::new()).unwrap().gcode;
    let mut e = Emulator::new(m.bed_w, m.bed_h, m.max_rate);
    let mut deepest = 0.0f64;
    for line in g.lines() {
        e.feed(format!("{line}\n").as_bytes());
        let mut guard = 0;
        while e.is_busy() && guard < 100_000 {
            e.tick(0.01);
            guard += 1;
        }
        let out = e.take_output();
        assert!(!out.contains("error"), "{line} → {out}");
        deepest = deepest.min(e.snapshot().mpos[2]);
    }
    assert!((deepest + 3.0).abs() < 1e-6, "went down to {deepest}");
    assert!(e.snapshot().mpos[2].abs() < 1e-6, "ended at Z {}", e.snapshot().mpos[2]);
}

#[test]
fn steps_down_every_few_passes() {
    // 7 passes, 0.2 mm down after every 3: passes 1–3 at 0, 4–6 at 0.2, 7 at 0.4, then back up
    let layer = Layer { passes: 7, z_step: 0.2, z_every: 3, ..Default::default() };
    let g = generate(&doc(layer), &machine_z(true, false), &ImageStore::new()).unwrap().gcode;
    assert_eq!(z_moves(&g), vec![-0.2, -0.2, 0.4]);
}
