//! Diagnostic: list bright blobs in an X1 photo and draw them (for tuning).
//! Usage: cargo run --release -p pilight-core --example blobs -- photo.jpg out.png
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let img = image::open(&a[1]).unwrap().to_rgb8();
    let t = std::time::Instant::now();
    let bl = pilight_core::xcam::bright_blobs(&img);
    println!("{} blobs in {:?}", bl.len(), t.elapsed());
    let mut out = img.clone();
    for b in &bl {
        println!("({:7.1},{:7.1}) area {:6.0} {:3.0}x{:3.0} fill {:.2}", b.x, b.y, b.area, b.w, b.h, b.fill);
        let r = (b.w.max(b.h) / 2.0 + 6.0) as i32;
        for k in 0..360 {
            let t = (k as f64).to_radians();
            for rr in [r, r + 1, r + 2] {
                let (x, y) = (b.x as i32 + (rr as f64 * t.cos()) as i32, b.y as i32 + (rr as f64 * t.sin()) as i32);
                if x >= 0 && y >= 0 && (x as u32) < out.width() && (y as u32) < out.height() {
                    out.put_pixel(x as u32, y as u32, image::Rgb([255, 0, 200]));
                }
            }
        }
    }
    if let Some(j) = a.get(3) { std::fs::write(j, serde_json::to_string(&bl).unwrap()).unwrap(); }
    image::imageops::resize(&out, 1280, 720, image::imageops::FilterType::Triangle).save(&a[2]).unwrap();
}
