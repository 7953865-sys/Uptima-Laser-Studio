//! X1 test job: one filled square through PiLight's planner and X1 job writer, as the app
//! sends it (X1 raster run-up, raster block). Prints the job kind for the upload.
//! Usage: cargo run -p pilight-core --example x1_fill_test -- <out.zip> <thickness> <x> <y> <size> <speed mm/s> <power %> <interval mm>
use pilight_core::machine::presets;
use pilight_core::model::{Doc, Item, Layer, LayerMode, Path, Pt, VectorItem};
use pilight_core::raster::ImageStore;
use pilight_core::xtool_v2::{build_job_zip, job_kind, x1_layer_for_job, Focus};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let f = |i: usize| a[i].parse::<f64>().unwrap();
    let (out, thickness, x, y, size, speed, power, interval) = (&a[1], f(2), f(3), f(4), f(5), f(6), f(7), f(8));
    let m = presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
    let mut doc = Doc::default();
    let layer = Layer { id: "f".into(), mode: LayerMode::Fill, speed, power_max: power, interval, bidir: true, ..Default::default() };
    doc.layers.push(x1_layer_for_job(&layer));
    let path = Path { pts: vec![Pt::new(x, y), Pt::new(x + size, y), Pt::new(x + size, y + size), Pt::new(x, y + size)], closed: true, nodes: None };
    doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "f".into(), name: "sq".into(), paths: vec![path] }));
    let job = pilight_core::plan::plan(&doc, &m, &ImageStore::new()).unwrap();
    let zip = build_job_zip(&job, &m, Focus { thickness, ..Default::default() }).unwrap();
    std::fs::write(out, &zip).unwrap();
    println!("{} {} bytes", job_kind(&job), zip.len());
}
