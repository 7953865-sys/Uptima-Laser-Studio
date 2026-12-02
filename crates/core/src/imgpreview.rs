//! Adjust Image dialog: what an image will look like once engraved, made with the same steps
//! as the real job (plan.rs `plan_image`): resample to one gray value per dot at the layer's
//! line interval, adjust, sharpen, then dither or halftone. Shown in the picture's own frame
//! (no rotation; mirroring is applied), without any mask.

use crate::dither::{dither, halftone};
use crate::model::{Dither, ImageItem, Layer};
use crate::raster::{adjust, resample, unsharp, Adjust, GrayImage};

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    /// what the laser will burn: one gray byte per dot, 0 = full burn … 255 = none. Each dot is
    /// one line interval square (a coarser interval gives bigger dots, with no gaps)
    pub dots: Vec<u8>,
    pub cols: usize,
    pub rows: usize,
    /// dots across × down at the real interval (cols/rows are smaller when the preview was reduced)
    pub real_cols: usize,
    pub real_rows: usize,
    /// the adjusted picture before dithering (gray bytes, 255 = white), for comparing
    pub adjusted: Vec<u8>,
    pub aw: usize,
    pub ah: usize,
    /// 64-bin histogram of the source picture's gray, and of the adjusted one
    pub hist_source: Vec<u32>,
    pub hist_adjusted: Vec<u32>,
}

const BINS: usize = 64;

fn hist(vals: impl Iterator<Item = f32>) -> Vec<u32> {
    let mut h = vec![0u32; BINS];
    for v in vals {
        h[((v.clamp(0.0, 1.0) * (BINS as f32 - 1.0)).round()) as usize] += 1;
    }
    h
}

fn bytes(v: &[f32]) -> Vec<u8> {
    v.iter().map(|g| (g.clamp(0.0, 1.0) * 255.0).round() as u8).collect()
}

fn mirror(v: &mut [f32], w: usize, h: usize, fx: bool, fy: bool) {
    if fx {
        for row in v.chunks_mut(w) {
            row.reverse();
        }
    }
    if fy {
        for y in 0..h / 2 {
            for x in 0..w {
                v.swap(y * w + x, (h - 1 - y) * w + x);
            }
        }
    }
}

/// `max_dots`: the most dots to compute; bigger images are previewed at a coarser interval.
/// `adjusted_px`: the longest side of the adjusted (undithered) picture.
/// The interval shown is never finer than the picture's own pixels (more dots would only resample
/// them); pass a tiny interval to see the picture at its own resolution.
pub fn preview(img: &GrayImage, im: &ImageItem, layer: &Layer, max_dots: usize, adjusted_px: usize) -> Preview {
    let adj = Adjust::of(im);
    let iv = layer.interval.max(0.01);
    let real_cols = ((im.w / iv).round() as usize).max(1);
    let real_rows = ((im.h / iv).round() as usize).max(1);
    // the interval actually previewed: the real one, unless that is finer than the picture's own
    // pixels (more dots would only resample the same pixels) or too many dots to show quickly
    let px_mm = (im.w / img.w.max(1) as f64).max(im.h / img.h.max(1) as f64);
    let quick = iv * ((real_cols * real_rows) as f64 / max_dots.max(1) as f64).sqrt();
    let piv = iv.max(px_mm).max(quick);
    let cols = ((im.w / piv).round() as usize).clamp(1, real_cols);
    let rows = ((im.h / piv).round() as usize).clamp(1, real_rows);
    let piv = im.w / cols as f64;

    let gray = resample(img, cols, rows, &adj);
    let gray = if im.sharpen > 0.0 { unsharp(&gray, cols, rows, im.sharpen_radius.max(0.01) / piv, im.sharpen) } else { gray };
    let burn = if layer.dither == Dither::Halftone {
        halftone(&gray, cols, rows, layer.halftone_cell / piv, layer.halftone_angle)
    } else {
        dither(&gray, cols, rows, layer.dither)
    };
    let mut dots: Vec<f32> = burn.iter().map(|b| 1.0 - b).collect();
    mirror(&mut dots, cols, rows, im.flip_x, im.flip_y);

    // the adjusted picture at screen size (never larger than the source)
    let long = img.w.max(img.h).max(1);
    let k = (adjusted_px as f64 / long as f64).min(1.0);
    let (aw, ah) = (((img.w as f64 * k).round() as usize).max(1), ((img.h as f64 * k).round() as usize).max(1));
    let plain = Adjust { brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false, black_point: 0.0, white_point: 1.0 };
    let src_small = resample(img, aw, ah, &plain);
    let mut adjusted: Vec<f32> = src_small.iter().map(|&g| adjust(g, &adj)).collect();
    if im.sharpen > 0.0 {
        // radius in this picture's pixels: mm → px at its scale
        adjusted = unsharp(&adjusted, aw, ah, im.sharpen_radius.max(0.01) * aw as f64 / im.w.max(0.01), im.sharpen);
    }
    let hist_adjusted = hist(adjusted.iter().copied());
    mirror(&mut adjusted, aw, ah, im.flip_x, im.flip_y);

    Preview {
        dots: bytes(&dots),
        cols,
        rows,
        real_cols,
        real_rows,
        adjusted: bytes(&adjusted),
        aw,
        ah,
        hist_source: hist(src_small.iter().copied()),
        hist_adjusted,
    }
}

/// Black and white points that stretch the picture's darkest and lightest tones (ignoring the
/// extreme 0.5 % at each end, so a few stray pixels don't decide it).
pub fn auto_levels(img: &GrayImage) -> (f64, f64) {
    let mut h = vec![0u32; 256];
    for &v in &img.data {
        h[(v.clamp(0.0, 1.0) * 255.0).round() as usize] += 1;
    }
    let n = img.data.len().max(1) as f64;
    let cut = n * 0.005;
    let (mut acc, mut lo) = (0.0, 0usize);
    while lo < 255 && acc + h[lo] as f64 <= cut {
        acc += h[lo] as f64;
        lo += 1;
    }
    let (mut acc, mut hi) = (0.0, 255usize);
    while hi > 0 && acc + h[hi] as f64 <= cut {
        acc += h[hi] as f64;
        hi -= 1;
    }
    if hi <= lo + 4 {
        return (0.0, 1.0); // flat picture: nothing to stretch
    }
    (lo as f64 / 255.0, hi as f64 / 255.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(w: f64, h: f64) -> ImageItem {
        serde_json::from_value(serde_json::json!({"id":"1","layerId":"a","imageId":"i","x":0,"y":0,"w":w,"h":h})).unwrap()
    }
    fn ramp(w: usize, h: usize) -> GrayImage {
        GrayImage { w, h, data: (0..w * h).map(|i| (i % w) as f32 / (w - 1) as f32).collect() }
    }

    #[test]
    fn dots_follow_the_interval() {
        let layer = Layer { interval: 0.1, dither: Dither::Threshold, ..Default::default() };
        let p = preview(&ramp(400, 200), &item(37.2, 20.0), &layer, 10_000_000, 400);
        assert_eq!((p.cols, p.rows, p.real_cols, p.real_rows), (372, 200, 372, 200));
        assert_eq!(p.dots.len(), 372 * 200);
        // threshold: dark left half burns (0), light right half doesn't (255)
        assert_eq!(p.dots[10], 0);
        assert_eq!(p.dots[360], 255);
        assert_eq!((p.aw, p.ah), (400, 200));
    }

    #[test]
    fn big_images_are_previewed_coarser() {
        let layer = Layer { interval: 0.05, dither: Dither::Floyd, ..Default::default() };
        let p = preview(&ramp(8000, 8000), &item(200.0, 200.0), &layer, 1_000_000, 400);
        assert_eq!((p.real_cols, p.real_rows), (4000, 4000));
        assert!(p.cols * p.rows <= 1_000_000 && p.cols >= 990, "{}x{}", p.cols, p.rows);
    }

    #[test]
    fn coarse_intervals_make_bigger_dots() {
        // 30 mm tall at 1 mm lines: 30 lines, each 1 mm thick, no gaps
        let layer = Layer { interval: 1.0, dither: Dither::Threshold, ..Default::default() };
        let black = GrayImage { w: 100, h: 100, data: vec![0.0; 10_000] };
        let p = preview(&black, &item(30.0, 30.0), &layer, 1_000_000, 10);
        assert_eq!((p.cols, p.rows), (30, 30));
        assert!(p.dots.iter().all(|&d| d == 0));
    }

    #[test]
    fn never_finer_than_the_picture() {
        // 1270 DPI on a 1000-pixel picture 200 mm wide: previewed at the picture's 0.2 mm pixels
        let layer = Layer { interval: 0.02, dither: Dither::Grayscale, ..Default::default() };
        let black = GrayImage { w: 1000, h: 1000, data: vec![0.0; 1_000_000] };
        let p = preview(&black, &item(200.0, 200.0), &layer, 4_000_000, 10);
        assert_eq!((p.real_cols, p.cols, p.rows), (10_000, 1000, 1000));
        assert!(p.dots.iter().all(|&d| d == 0));
    }

    #[test]
    fn levels_and_mirroring() {
        let layer = Layer { interval: 1.0, dither: Dither::Grayscale, ..Default::default() };
        let mut im = item(10.0, 1.0);
        im.black_point = 0.4;
        im.white_point = 0.6;
        let p = preview(&ramp(10, 1), &im, &layer, 1000, 100);
        assert_eq!(p.adjusted[0], 0);
        assert_eq!(p.adjusted[9], 255);
        im.flip_x = true;
        let q = preview(&ramp(10, 1), &im, &layer, 1000, 100);
        assert_eq!(q.adjusted[0], 255);
        assert_eq!(q.dots[0], p.dots[9]);
    }

    #[test]
    fn auto_levels_find_the_tones() {
        let img = GrayImage { w: 100, h: 1, data: (0..100).map(|i| 0.2 + 0.5 * i as f32 / 99.0).collect() };
        let (b, w) = auto_levels(&img);
        assert!((b - 0.2).abs() < 0.02 && (w - 0.7).abs() < 0.02, "{b} {w}");
        assert_eq!(auto_levels(&GrayImage { w: 4, h: 1, data: vec![0.5; 4] }), (0.0, 1.0));
    }
}
