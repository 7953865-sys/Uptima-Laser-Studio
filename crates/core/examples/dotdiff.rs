//! Diagnostic: find the red dot as the difference between two photos
//! (dot on / dot off, same head position). Prints the strongest red-gain blob.
//! Usage: cargo run -p pilight-core --example dotdiff -- on.jpg off.jpg [out.png]
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let on = image::open(&a[1]).unwrap().to_rgb8();
    let off = image::open(&a[2]).unwrap().to_rgb8();
    let (w, h) = on.dimensions();
    // score: gain in red over gain in green/blue
    let mut score = vec![0f32; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            let p = on.get_pixel(x, y);
            let q = off.get_pixel(x, y);
            let dr = p[0] as f32 - q[0] as f32;
            let dg = p[1] as f32 - q[1] as f32;
            let db = p[2] as f32 - q[2] as f32;
            score[(y * w + x) as usize] = (dr - 0.5 * (dg + db)).max(0.0);
        }
    }
    // box-blur 9x9 by sampling, then the max
    let r = 4i32;
    let mut best = (0f32, 0u32, 0u32);
    for y in (r as u32)..(h - r as u32) {
        for x in (r as u32)..(w - r as u32) {
            let s0 = score[(y * w + x) as usize];
            if s0 < 10.0 { continue; }
            let mut s = 0.0;
            for dy in -r..=r { for dx in -r..=r { s += score[((y as i32 + dy) as u32 * w + (x as i32 + dx) as u32) as usize]; } }
            if s > best.0 { best = (s, x, y); }
        }
    }
    // how much else is changing (noise / exposure)
    let mean: f32 = score.iter().sum::<f32>() / score.len() as f32;
    println!("best red-gain blob at ({}, {}) strength {:.0}; mean change {:.2}", best.1, best.2, best.0, mean);
    if let Some(out) = a.get(3) {
        let (cx, cy) = (best.1 as i64, best.2 as i64);
        let x0 = (cx - 150).max(0) as u32; let y0 = (cy - 150).max(0) as u32;
        let crop = image::imageops::crop_imm(&on, x0, y0, 300.min(w - x0), 300.min(h - y0)).to_image();
        crop.save(out).unwrap();
    }
}
