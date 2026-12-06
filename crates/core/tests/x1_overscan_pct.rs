//! An X1 fill faster than it scans, with Overscan in %: the preview plans the job the laser is sent. The % is of
//! the speed the laser runs at (its top raster speed), as the job sent to the X1 always had it.

use pilight_core::model::*;
use pilight_core::{generate, machine, plan, xtool_v2, ImageStore};

fn doc(overscan_pct: Option<f64>) -> Doc {
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "f".into(), name: "Fill".into(), mode: LayerMode::Fill, speed: 800.0, power_max: 30.0, passes: 1, interval: 0.5, overscan_pct, ..Default::default() });
    let sq = Path::new(vec![Pt::new(100.0, 100.0), Pt::new(140.0, 100.0), Pt::new(140.0, 120.0), Pt::new(100.0, 120.0)], true);
    doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "f".into(), name: "s".into(), paths: vec![sq] }));
    doc
}

/// What the X1's session was sent before 2026-12-06: the X1 rule applied to the layers, then planned (which
/// applies it again).
fn as_sent_before(d: &Doc, m: &machine::Machine) -> plan::Job {
    let mut d = d.clone();
    d.layers = d.layers.iter().map(xtool_v2::x1_layer_for_job).collect();
    plan::plan(&d, m, &ImageStore::new()).unwrap()
}

#[test]
fn x1_preview_plans_the_job_it_is_sent() {
    let x1 = machine::presets().into_iter().find(|m| m.id == "xtool-x1").expect("the X1 profile");
    for pct in [None, Some(4.0), Some(12.0), Some(25.0), Some(40.0)] {
        let d = doc(pct);
        let planned = plan::plan(&d, &x1, &ImageStore::new()).unwrap();
        let sent = as_sent_before(&d, &x1);
        let span = |j: &plan::Job| j.sections.iter().flat_map(|s| s.moves.iter()).fold((f64::MAX, f64::MIN), |(a, b), m| (a.min(m.x), b.max(m.x)));
        assert_eq!(format!("{:?}", span(&planned)), format!("{:?}", span(&sent)), "run-ups at {pct:?}");
        assert_eq!(planned.sections.iter().map(|s| s.moves.len()).sum::<usize>(), sent.sections.iter().map(|s| s.moves.len()).sum::<usize>());
        let out = generate(&d, &x1, &ImageStore::new()).unwrap();
        let bytes = |j: &plan::Job| xtool_v2::build_job_zip(j, &x1, Default::default()).unwrap();
        assert_eq!(bytes(&planned), bytes(&sent), "the same job file at {pct:?}");
        assert!(out.stats.time_s > 0.0);
    }
}
