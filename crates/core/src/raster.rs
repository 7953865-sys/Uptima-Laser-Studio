//! Bitmap loading and resampling. Gray values are 0.0 = black … 1.0 = white.

use std::collections::HashMap;

#[derive(Clone, Debug)]
pub struct GrayImage {
    pub w: usize,
    pub h: usize,
    pub data: Vec<f32>,
}

pub type ImageStore = HashMap<String, GrayImage>;

/// Decode any supported bitmap (PNG, JPEG, BMP, GIF, TIFF, WebP) to gray,
/// compositing transparency over white.
pub fn decode_gray(bytes: &[u8]) -> Result<GrayImage, String> {
    let img = image::load_from_memory(bytes).map_err(|e| format!("image decode failed: {e}"))?;
    let rgba = img.to_rgba8();
    let (w, h) = (rgba.width() as usize, rgba.height() as usize);
    let mut data = Vec::with_capacity(w * h);
    for p in rgba.pixels() {
        let [r, g, b, a] = p.0;
        let lum = (0.2126 * r as f32 + 0.7152 * g as f32 + 0.0722 * b as f32) / 255.0;
        let af = a as f32 / 255.0;
        data.push(lum * af + (1.0 - af));
    }
    Ok(GrayImage { w, h, data })
}

#[derive(Clone, Copy, Debug)]
pub struct Adjust {
    pub brightness: f64,
    pub contrast: f64,
    pub gamma: f64,
    pub invert: bool,
    /// levels (0..1): stretch black_point..white_point to black..white first
    pub black_point: f64,
    pub white_point: f64,
}

impl Adjust {
    pub fn of(im: &crate::model::ImageItem) -> Self {
        Adjust {
            brightness: im.brightness,
            contrast: im.contrast,
            gamma: im.gamma,
            invert: im.invert,
            black_point: im.black_point,
            white_point: im.white_point,
        }
    }
}

pub fn adjust(g: f32, a: &Adjust) -> f32 {
    let mut v = g as f64;
    let (b, w) = (a.black_point.clamp(0.0, 1.0), a.white_point.clamp(0.0, 1.0));
    if (b > 0.0 || w < 1.0) && w > b + 1e-3 {
        v = ((v - b) / (w - b)).clamp(0.0, 1.0);
    }
    v = (v - 0.5) * (1.0 + a.contrast) + 0.5 + a.brightness;
    v = v.clamp(0.0, 1.0);
    if a.gamma > 0.0 && (a.gamma - 1.0).abs() > 1e-6 {
        v = v.powf(a.gamma);
    }
    if a.invert {
        v = 1.0 - v;
    }
    v as f32
}

/// Unsharp mask on a gray grid (0 = black … 1 = white): add back `amount` ×
/// the difference from a Gaussian blur of `sigma` pixels.
pub fn unsharp(gray: &[f32], w: usize, h: usize, sigma: f64, amount: f64) -> Vec<f32> {
    if amount <= 0.0 || sigma <= 0.0 || w == 0 || h == 0 {
        return gray.to_vec();
    }
    let r = (sigma * 3.0).ceil() as isize;
    let k: Vec<f64> = (-r..=r).map(|i| (-(i * i) as f64 / (2.0 * sigma * sigma)).exp()).collect();
    let ks: f64 = k.iter().sum();
    let k: Vec<f64> = k.iter().map(|v| v / ks).collect();
    let blur1 = |src: &[f32], horiz: bool| -> Vec<f32> {
        let mut out = vec![0.0f32; w * h];
        for y in 0..h {
            for x in 0..w {
                let mut acc = 0.0;
                for (j, kv) in k.iter().enumerate() {
                    let d = j as isize - r;
                    let (sx, sy) = if horiz { ((x as isize + d).clamp(0, w as isize - 1) as usize, y) } else { (x, (y as isize + d).clamp(0, h as isize - 1) as usize) };
                    acc += kv * src[sy * w + sx] as f64;
                }
                out[y * w + x] = acc as f32;
            }
        }
        out
    };
    let blurred = blur1(&blur1(gray, true), false);
    gray.iter().zip(&blurred).map(|(&g, &b)| (g as f64 + amount * (g as f64 - b as f64)).clamp(0.0, 1.0) as f32).collect()
}

/// Resample `src` to `cols × rows`, box-filtering when shrinking.
pub fn resample(src: &GrayImage, cols: usize, rows: usize, adj: &Adjust) -> Vec<f32> {
    let mut out = vec![1.0f32; cols * rows];
    let sx = src.w as f64 / cols as f64;
    let sy = src.h as f64 / rows as f64;
    for r in 0..rows {
        let y0 = (r as f64 * sy).floor() as usize;
        let y1 = (((r + 1) as f64 * sy).ceil() as usize).clamp(y0 + 1, src.h);
        for c in 0..cols {
            let x0 = (c as f64 * sx).floor() as usize;
            let x1 = (((c + 1) as f64 * sx).ceil() as usize).clamp(x0 + 1, src.w);
            let mut sum = 0.0f32;
            let mut n = 0u32;
            for yy in y0.min(src.h - 1)..y1 {
                let row = yy * src.w;
                for xx in x0.min(src.w - 1)..x1 {
                    sum += src.data[row + xx];
                    n += 1;
                }
            }
            out[r * cols + c] = adjust(if n > 0 { sum / n as f32 } else { 1.0 }, adj);
        }
    }
    out
}
