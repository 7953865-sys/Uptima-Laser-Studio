//! P3 picture job check: a generated 20 × 10 mm gray ramp on an Image layer, planned for a P3,
//! printing the first scan rows (where the head goes, at what feed) and the job file's size.
//! Usage: cargo run -p pilight-core --example p3_image_test -- <speed mm/s> [dither] [out.gcode]
use pilight_core::machine::Machine;
use pilight_core::model::{Doc, ImageItem, Item, Layer};
use pilight_core::raster::{GrayImage, ImageStore};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let speed: f64 = a.get(1).and_then(|s| s.parse().ok()).unwrap_or(300.0);
    let dither = a.get(2).cloned().unwrap_or_else(|| "grayscale".into());
    let (pw, ph) = (200usize, 100usize);
    let data: Vec<f32> = (0..pw * ph).map(|k| (k % pw) as f32 / (pw - 1) as f32).collect();
    let mut store = ImageStore::new();
    store.insert("img".into(), GrayImage { w: pw, h: ph, data });
    let m = Machine {
        controller: serde_json::from_value(serde_json::json!("xtool")).unwrap(),
        family: "xtool-v2".into(),
        model: "P3".into(),
        maker: "xTool".into(),
        options: [("rasterRules".to_string(), "pSeries".to_string())].into(),
        bed_w: 915.0,
        bed_h: 458.0,
        s_max: 1000.0,
        accel: 3000.0,
        max_rate: 24000.0,
        ..Default::default()
    };
    let mut doc = Doc::default();
    let layer: Layer = serde_json::from_value(serde_json::json!({
        "id": "i", "mode": "image", "speed": speed, "powerMax": 20.0, "powerMin": 0.0,
        "interval": 0.1, "bidir": true, "dither": dither
    }))
    .unwrap();
    doc.layers.push(layer);
    let item: ImageItem = serde_json::from_value(serde_json::json!({
        "id": "1", "layerId": "i", "imageId": "img", "x": 450.0, "y": 200.0, "w": 20.0, "h": 10.0
    }))
    .unwrap();
    doc.items.push(Item::Image(item));
    let job = pilight_core::plan::plan(&doc, &m, &store).unwrap();
    let s = &job.sections[0];
    println!("layer overscan {:.2} mm, speed {}", s.layer.overscan, s.layer.speed);
    for mv in s.moves.iter().take(40) {
        println!("{} x {:8.3} y {:8.3} p {:.2} f {}", if mv.rapid { "R" } else { "-" }, mv.x, mv.y, mv.power, mv.feed);
    }
    println!("estimate {:.0} s", pilight_core::gcode::estimate(&job, &m).time_s);
    let g = pilight_core::xtool_p3::p3_gcode(&job, &m, 0.0);
    println!("moves {}  gcode {} bytes  packed {} bytes", s.moves.len(), g.len(), pilight_core::xtool_p3::build_bgcode(&job, &m, 0.0).unwrap().len());
    if let Some(out) = a.get(3) {
        std::fs::write(out, &g).unwrap();
    }
}
