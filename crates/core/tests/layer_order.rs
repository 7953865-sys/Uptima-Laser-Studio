//! A job burns its layers in the layer list's order, whatever they are (the user, 2026-12-13): a line layer above a fill
//! burns first, below it last. Nothing sorts cuts before or after engraving.

use pilight_core::galvo_rotary::strips;
use pilight_core::machine;
use pilight_core::model::*;
use pilight_core::{gcode, plan, ImageStore};

fn layer(id: &str, mode: LayerMode, speed: f64) -> Layer {
    Layer { id: id.into(), name: id.into(), mode, speed, power_max: 20.0, interval: 0.5, passes: 2, ..Default::default() }
}

/// Three overlapping squares, made in the opposite order to the list.
fn doc(order: &[&str], y: f64) -> Doc {
    let mode = |id: &str| if id == "fill" { LayerMode::Fill } else { LayerMode::Line };
    let speed = |id: &str| match id { "fill" => 41.0, "cut" => 23.0, _ => 37.0 };
    let sq = |id: &str| {
        let (x, s) = (20.0, 20.0);
        Item::Vector(VectorItem {
            id: format!("i-{id}"), layer_id: id.into(), name: id.into(),
            paths: vec![Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true)],
        })
    };
    Doc { layers: order.iter().map(|id| layer(id, mode(id), speed(id))).collect(), items: order.iter().rev().map(|id| sq(id)).collect(), ..Default::default() }
}

/// The layers that burn, in order, each named once for its run of sections.
fn run<'a>(sections: impl Iterator<Item = &'a plan::Section>) -> Vec<String> {
    let mut ids: Vec<String> = sections.filter(|s| s.moves.iter().any(|m| !m.rapid && m.power > 0.0)).map(|s| s.layer.id.clone()).collect();
    ids.dedup();
    ids
}

const ORDERS: [[&str; 3]; 4] = [["cut", "fill", "score"], ["fill", "cut", "score"], ["score", "cut", "fill"], ["fill", "score", "cut"]];

#[test]
fn every_laser_burns_in_the_lists_order() {
    for m in machine::presets() {
        for order in ORDERS {
            let j = plan::plan(&doc(&order, 20.0), &m, &ImageStore::new()).unwrap();
            // both passes of a layer before the next layer begins, too
            assert_eq!(run(j.sections.iter()), order, "{}", m.id);
        }
    }
}

#[test]
fn the_gcode_keeps_the_order() {
    let m = machine::presets().into_iter().find(|m| m.id == "diode-10w").unwrap();
    for order in ORDERS {
        let j = plan::plan(&doc(&order, 20.0), &m, &ImageStore::new()).unwrap();
        let g = gcode::emit_grbl(&j, &m);
        let at = |id: &str| g.find(match id { "fill" => "F2460", "cut" => "F1380", _ => "F2220" }).unwrap_or_else(|| panic!("{id} isn't in it"));
        assert!(at(order[0]) < at(order[1]) && at(order[1]) < at(order[2]), "{order:?}");
    }
}

#[test]
fn a_galvo_rotary_keeps_the_order_in_every_strip() {
    // the object turns between strips, so each strip burns all its layers before the turn
    let mut m = machine::presets().into_iter().find(|m| m.motion == machine::Motion::Galvo).unwrap();
    m.rotary.enabled = true;
    for order in ORDERS {
        let j = plan::plan(&doc(&order, 20.0), &m, &ImageStore::new()).unwrap();
        let st = strips(&j, &m);
        assert!(st.len() > 1);
        for s in &st {
            let ids = run(s.job.sections.iter());
            let at: Vec<usize> = ids.iter().map(|id| order.iter().position(|o| o == id).unwrap()).collect();
            assert!(at.windows(2).all(|w| w[0] < w[1]), "{order:?}: {ids:?}");
        }
    }
}
