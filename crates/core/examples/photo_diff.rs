//! Diagnostic: difference of two photos of the same scene (new marks show bright),
//! cropped and scaled. Usage: photo_diff <before.jpg> <after.jpg> <out.png> <x0> <y0> <w> <h> [gain]
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let b = image::open(&a[1]).unwrap().to_luma8();
    let c = image::open(&a[2]).unwrap().to_luma8();
    let p = |i: usize| a[i].parse::<u32>().unwrap();
    let (x0, y0, w, h) = (p(4), p(5), p(6), p(7));
    let gain: f32 = a.get(8).and_then(|s| s.parse().ok()).unwrap_or(4.0);
    let mut out = image::GrayImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let d = b.get_pixel(x0 + x, y0 + y)[0] as f32 - c.get_pixel(x0 + x, y0 + y)[0] as f32;
            out.put_pixel(x, y, image::Luma([(d.max(0.0) * gain).min(255.0) as u8]));
        }
    }
    image::imageops::resize(&out, w * 2, h * 2, image::imageops::FilterType::Nearest).save(&a[3]).unwrap();
}
