//! X1 test job: a generated test picture (gray ramp, solid circle, thin frame) on an Image
//! layer, through PiLight's planner and X1 writer, as the app sends it. Prints the job kind.
//! Usage: cargo run -p pilight-core --example x1_image_test -- <out.zip> <thickness> <x> <y> <w mm> <h mm> <speed mm/s> <power %> <interval mm> [dither]
use pilight_core::machine::presets;
use pilight_core::model::{Doc, Item, ImageItem, Layer};
use pilight_core::raster::{GrayImage, ImageStore};
use pilight_core::xtool_v2::{build_job_zip, job_kind, x1_layer_for_job, Focus};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let f = |i: usize| a[i].parse::<f64>().unwrap();
    let (out, thickness, x, y, w, h, speed, power, interval) = (&a[1], f(2), f(3), f(4), f(5), f(6), f(7), f(8), f(9));
    let dither = a.get(10).cloned().unwrap_or_else(|| "jarvis".into());
    // the picture: 300 × 150 px; left → right black → white; a black disc; a 3 px black frame
    let (pw, ph) = (300usize, 150usize);
    let mut data = vec![1.0f32; pw * ph];
    for j in 0..ph {
        for i in 0..pw {
            let mut v = i as f32 / (pw - 1) as f32;
            let (dx, dy) = (i as f32 - 225.0, j as f32 - 75.0);
            if dx * dx + dy * dy < 40.0 * 40.0 {
                v = 0.0;
            }
            if i < 3 || j < 3 || i >= pw - 3 || j >= ph - 3 {
                v = 0.0;
            }
            data[j * pw + i] = v;
        }
    }
    let mut store = ImageStore::new();
    store.insert("img".into(), GrayImage { w: pw, h: ph, data });
    let m = presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
    let mut doc = Doc::default();
    let layer: Layer = serde_json::from_value(serde_json::json!({
        "id": "i", "mode": "image", "speed": speed, "powerMax": power, "powerMin": 0.0,
        "interval": interval, "bidir": true, "dither": dither
    })).unwrap();
    doc.layers.push(x1_layer_for_job(&layer));
    let item: ImageItem = serde_json::from_value(serde_json::json!({
        "id": "1", "layerId": "i", "imageId": "img", "x": x, "y": y, "w": w, "h": h
    })).unwrap();
    doc.items.push(Item::Image(item));
    let job = pilight_core::plan::plan(&doc, &m, &store).unwrap();
    let zip = build_job_zip(&job, &m, Focus { thickness, ..Default::default() }).unwrap();
    std::fs::write(out, &zip).unwrap();
    println!("{} {} bytes", job_kind(&job), zip.len());
}
