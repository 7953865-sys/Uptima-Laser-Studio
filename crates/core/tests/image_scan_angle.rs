//! Pictures scan at the layer's scan angle (and turn further each pass with an angle step);
//! the picture itself stays where it is.

use pilight_core::model::*;
use pilight_core::raster::GrayImage;
use pilight_core::{generate, machine, ImageStore, Output};

fn square(scan_angle: f64, angle_step: f64, passes: u32) -> Output {
    let mut store = ImageStore::new();
    store.insert("i".into(), GrayImage { w: 100, h: 100, data: vec![0.0; 100 * 100] });
    let mut doc = Doc::default();
    doc.layers.push(Layer {
        id: "a".into(),
        mode: LayerMode::Image,
        dither: Dither::Threshold,
        interval: 0.1,
        overscan: 0.0,
        scan_angle,
        angle_step,
        passes,
        ..Default::default()
    });
    doc.items.push(Item::Image(ImageItem {
        id: "1".into(),
        layer_id: "a".into(),
        name: "sq".into(),
        image_id: "i".into(),
        x: 50.0, y: 50.0, w: 10.0, h: 10.0,
        brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false, black_point: 0.0, white_point: 1.0, sharpen: 0.0, sharpen_radius: 0.3, mask: vec![],
        rotation: 0.0, flip_x: false, flip_y: false,
    }));
    generate(&doc, &machine::presets().remove(0), &store).unwrap()
}

/// Angles (0..180) of the burning moves longer than 1 mm.
fn burn_angles(o: &Output) -> Vec<f64> {
    o.preview
        .iter()
        .filter(|s| s[4] > 0.0 && ((s[2] - s[0]).hypot(s[3] - s[1])) > 1.0)
        .map(|s| ((s[3] - s[1]) as f64).atan2((s[2] - s[0]) as f64).to_degrees().rem_euclid(180.0).round())
        .collect()
}

#[test]
fn angled_scan_keeps_the_picture_in_place() {
    let o = square(45.0, 0.0, 1);
    let b = o.stats.bbox;
    assert!((b.min_x - 50.0).abs() < 0.3 && (b.max_x - 60.0).abs() < 0.3 && (b.min_y - 50.0).abs() < 0.3 && (b.max_y - 60.0).abs() < 0.3, "{b:?}");
    let area = o.stats.cut_mm * 0.1;
    assert!((area - 100.0).abs() < 4.0, "area {area}");
    let a = burn_angles(&o);
    assert!(!a.is_empty() && a.iter().all(|&x| x == 45.0), "{:?}", &a[..a.len().min(5)]);
}

#[test]
fn angle_step_turns_each_pass() {
    let o = square(30.0, 30.0, 3);
    let a = burn_angles(&o);
    for want in [30.0, 60.0, 90.0] {
        assert!(a.contains(&want), "no {want}° pass");
    }
}
