//! Read a galvo calibration photo as the dialog does:
//! `cargo run --release -p pilight-core --example cal_read -- <photo> [field mm = 140] [paper = a4]`
use pilight_core::galvo_cal::{load_photo, read_photo, Layout, Sheet};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let path = a.get(1).expect("photo");
    let field: f64 = a.get(2).and_then(|s| s.parse().ok()).unwrap_or(140.0);
    let sheet = Sheet::for_paper(a.get(3).map(String::as_str).unwrap_or("a4"));
    let layout = Layout::on_sheet(field, field, &sheet);
    let img = load_photo(&std::fs::read(path).unwrap()).unwrap();
    println!("{} × {} px", img.width(), img.height());
    match read_photo(&img, &sheet, &layout) {
        Ok(r) => {
            println!("printed sheet: {}, camera {:.3} mm rms, {} dots, missing {:?}", r.sheet, r.camera_rms_mm, r.dots.len(), r.missing);
            // with the layout's own sizes as the ruler readings: how far the dots landed from where they were asked
            let pts = pilight_core::galvo_cal::landed(&layout, &r, 2.0 * layout.hx, Some(2.0 * layout.hy)).unwrap();
            let c = pilight_core::galvo_cal::fit(&layout, &pts).unwrap();
            println!("before: max {:.2} mm, rms {:.2} mm; after fit: max {:.2}, rms {:.2}; scale x {:+.2} %, y {:+.2} %", c.before_max_mm, c.before_rms_mm, c.after_max_mm, c.after_rms_mm, c.scale_x_pct, c.scale_y_pct);
        }
        Err(e) => println!("error: {e}"),
    }
}
