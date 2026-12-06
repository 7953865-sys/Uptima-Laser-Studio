//! A job too big for the app is refused early, with the layer named.

use pilight_core::model::*;
use pilight_core::{generate, machine, ImageStore};

fn square_doc(passes: u32) -> Doc {
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), name: "Deep".into(), mode: LayerMode::Line, passes, ..Default::default() });
    let sq = Path::new(vec![Pt::new(50.0, 50.0), Pt::new(60.0, 50.0), Pt::new(60.0, 60.0), Pt::new(50.0, 60.0)], true);
    doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "a".into(), name: "s".into(), paths: vec![sq] }));
    doc
}

#[test]
fn huge_jobs_are_refused_after_one_pass() {
    let m = machine::presets().remove(0);
    assert!(generate(&square_doc(100), &m, &ImageStore::new()).is_ok());
    let t = std::time::Instant::now();
    let e = generate(&square_doc(10_000_000), &m, &ImageStore::new()).err().expect("refused");
    assert!(e.contains("too big") && e.contains("\"Deep\"") && e.contains("10000000 passes"), "{e}");
    assert!(t.elapsed().as_secs() < 2, "should stop after the first pass");
}
