//! Relief ("3D slices"): each pass burns, on/off, only where the picture is darker than that
//! pass's level, so the darkest parts get the most passes and white gets none.

use pilight_core::model::*;
use pilight_core::raster::GrayImage;
use pilight_core::{generate, machine, ImageStore};

/// (burned mm, moves) for a 20 × 10 mm left-white, right-black ramp.
fn burn(dither: Dither, passes: u32) -> (f64, usize) {
    let (w, h) = (200, 100);
    let data = (0..w * h).map(|i| 1.0 - (i % w) as f32 / (w - 1) as f32).collect();
    let mut store = ImageStore::new();
    store.insert("i".into(), GrayImage { w, h, data });
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), mode: LayerMode::Image, dither, passes, interval: 0.1, overscan: 0.0, ..Default::default() });
    doc.items.push(Item::Image(ImageItem {
        id: "1".into(),
        layer_id: "a".into(),
        name: "ramp".into(),
        image_id: "i".into(),
        x: 50.0, y: 50.0, w: 20.0, h: 10.0,
        brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false, black_point: 0.0, white_point: 1.0, sharpen: 0.0, sharpen_radius: 0.3, mask: vec![],
        rotation: 0.0, flip_x: false, flip_y: false,
    }));
    let st = generate(&doc, &machine::presets().remove(0), &store).unwrap().stats;
    (st.cut_mm, st.moves)
}

#[test]
fn slices_burn_deeper_where_darker() {
    // 100 rows; pass k of 4 burns the part darker than k/4: 20 + 15 + 10 + 5 mm a row
    let (mm, _) = burn(Dither::Slices, 4);
    assert!((mm - 5000.0).abs() < 150.0, "burned {mm} mm");
    // one slice is the whole non-white picture
    let (one, _) = burn(Dither::Slices, 1);
    assert!((one - 2000.0).abs() < 60.0, "burned {one} mm");
}

#[test]
fn slices_make_far_fewer_moves_than_grayscale() {
    // on/off runs instead of a power change at every dot
    let (_, sliced) = burn(Dither::Slices, 4);
    let (_, gray) = burn(Dither::Grayscale, 4);
    assert!(sliced * 20 < gray, "slices {sliced} moves, grayscale {gray}");
}
