//! Photo engraving: dot-width correction and sharpening.

use pilight_core::plan::row_segments;
use pilight_core::raster::unsharp;

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

#[test]
fn dot_width_shortens_each_burned_run() {
    // pixels 0.1 mm wide: a 3-pixel run, then a single dot
    let row = [0.0f32, 1.0, 1.0, 1.0, 0.0, 1.0, 0.0];
    let pw = |v: f32| v as f64 * 0.8;
    let x = |c: usize| c as f64 * 0.1;
    let plain = row_segments(&row, &pw, &x, 0.0);
    assert_eq!(plain.len(), 2);
    assert!(close(plain[0].0, 0.1) && close(plain[0].1, 0.4) && close(plain[1].0, 0.5) && close(plain[1].1, 0.6), "{plain:?}");
    let corrected = row_segments(&row, &pw, &x, 0.1);
    // 0.05 off each end of the long run
    assert!(close(corrected[0].0, 0.15) && close(corrected[0].1, 0.35), "{corrected:?}");
    // a single dot keeps a quarter of its length, centered
    assert!(close(corrected[1].0, 0.5375) && close(corrected[1].1, 0.5625), "{corrected:?}");
    assert!(corrected.iter().all(|s| s.2 == 0.8));
}

#[test]
fn grayscale_stretches_merge_and_keep_their_powers() {
    let row = [0.2f32, 0.2, 0.6, 0.0, 0.6];
    let segs = row_segments(&row, &|v| v as f64, &|c| c as f64, 0.0);
    assert_eq!(segs, vec![(0.0, 2.0, 0.2f32 as f64), (2.0, 3.0, 0.6f32 as f64), (4.0, 5.0, 0.6f32 as f64)]);
}

#[test]
fn sharpening_steepens_edges_and_leaves_flat_areas() {
    // a soft edge from dark (0.2) to light (0.8) across a 20-pixel row, 5 rows tall
    let (w, h) = (20usize, 5usize);
    let g: Vec<f32> = (0..w * h).map(|i| if i % w < 10 { 0.2 } else { 0.8 }).collect();
    let s = unsharp(&g, w, h, 1.5, 1.0);
    let at = |v: &Vec<f32>, x: usize| v[2 * w + x];
    // next to the edge: dark side darker, light side lighter
    assert!(at(&s, 9) < 0.2 - 0.02, "{}", at(&s, 9));
    assert!(at(&s, 10) > 0.8 + 0.02, "{}", at(&s, 10));
    // far from it: unchanged
    assert!((at(&s, 1) - 0.2).abs() < 1e-4 && (at(&s, 18) - 0.8).abs() < 1e-4);
    // off / flat input: untouched
    assert_eq!(unsharp(&g, w, h, 1.5, 0.0), g);
    let flat = vec![0.5f32; 64];
    assert!(unsharp(&flat, 8, 8, 2.0, 2.0).iter().all(|v| (v - 0.5).abs() < 1e-6));
}

use pilight_core::model::*;
use pilight_core::plan::mask_row;
use pilight_core::raster::GrayImage;
use pilight_core::{generate, machine, ImageStore};

fn circle(cx: f64, cy: f64, r: f64) -> Path {
    Path::new((0..180).map(|k| {
        let t = k as f64 / 180.0 * std::f64::consts::TAU;
        Pt::new(cx + r * t.cos(), cy + r * t.sin())
    }).collect(), true)
}

#[test]
fn mask_clears_outside_and_inside_holes() {
    let mut out = vec![1.0f32; 100 * 100];
    // 0.1 mm cells over 10 × 10 mm; a 4 mm circle with a 2 mm hole
    let mask = [circle(5.0, 5.0, 4.0).pts, circle(5.0, 5.0, 2.0).pts];
    for (r, row) in out.chunks_mut(100).enumerate() {
        mask_row(row, (r as f64 + 0.5) * 0.1, 0.0, 0.1, &mask);
    }
    let area = out.iter().filter(|v| **v > 0.0).count() as f64 * 0.01;
    let want = std::f64::consts::PI * (16.0 - 4.0);
    assert!((area - want).abs() < 0.5, "{area} vs {want}");
    let at = |x: usize, y: usize| out[y * 100 + x];
    assert_eq!(at(0, 0), 0.0); // outside
    assert_eq!(at(50, 50), 0.0); // in the hole
    assert_eq!(at(50, 20), 1.0); // in the ring
}

#[test]
fn masked_photo_burns_only_inside_the_shape() {
    let mut store = ImageStore::new();
    store.insert("i".into(), GrayImage { w: 200, h: 200, data: vec![0.0; 200 * 200] });
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), mode: LayerMode::Image, dither: Dither::Threshold, interval: 0.1, overscan: 0.0, ..Default::default() });
    let img = |mask: Vec<Path>| ImageItem {
        id: "1".into(), layer_id: "a".into(), name: "img".into(), image_id: "i".into(),
        x: 50.0, y: 50.0, w: 20.0, h: 20.0,
        brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false, black_point: 0.0, white_point: 1.0, sharpen: 0.0, sharpen_radius: 0.3,
        mask, rotation: 0.0, flip_x: false, flip_y: false,
    };
    let m = machine::presets().remove(0);
    doc.items = vec![Item::Image(img(vec![]))];
    let full = generate(&doc, &m, &store).unwrap().stats;
    doc.items = vec![Item::Image(img(vec![circle(60.0, 60.0, 8.0)]))];
    let masked = generate(&doc, &m, &store).unwrap().stats;
    // burned area ≈ cut length × interval
    let (af, am) = (full.cut_mm * 0.1, masked.cut_mm * 0.1);
    assert!((af - 400.0).abs() < 2.0, "full {af}");
    assert!((am - std::f64::consts::PI * 64.0).abs() < 2.0, "masked {am}");
    // and it stays inside the circle
    assert!(masked.bbox.min_x >= 52.0 - 0.1 && masked.bbox.max_x <= 68.0 + 0.1 && masked.bbox.min_y >= 52.0 - 0.1 && masked.bbox.max_y <= 68.0 + 0.1, "{:?}", masked.bbox);
}
