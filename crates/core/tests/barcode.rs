//! QR / barcode outlines: a real QR reader decodes the vector output, outlines
//! cover exactly the dark modules, and 1-D codes have the right bar pattern.

use pilight_core::barcode::{ean_check, encode, paths, trace, BarKind, BarcodeSpec};
use pilight_core::model::Path;

/// Even-odd raster of paths at `ppm` pixels per mm over [0, w] × [0, h] mm, white background.
fn raster(ps: &[Path], w: f64, h: f64, ppm: f64) -> image::GrayImage {
    let (iw, ih) = ((w * ppm).ceil() as u32, (h * ppm).ceil() as u32);
    let mut img = image::GrayImage::from_pixel(iw, ih, image::Luma([255]));
    for py in 0..ih {
        let y = (py as f64 + 0.5) / ppm;
        let mut xs: Vec<f64> = Vec::new();
        for p in ps {
            let n = p.pts.len();
            for i in 0..n {
                let (a, b) = (p.pts[i], p.pts[(i + 1) % n]);
                if (a.y <= y && b.y > y) || (b.y <= y && a.y > y) {
                    xs.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
                }
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        for c in xs.chunks_exact(2) {
            for px in ((c[0] * ppm).round() as u32)..((c[1] * ppm).round() as u32).min(iw) {
                img.put_pixel(px, py, image::Luma([0]));
            }
        }
    }
    img
}

fn decode(img: image::GrayImage) -> String {
    let mut prep = rqrr::PreparedImage::prepare(img);
    let grids = prep.detect_grids();
    assert_eq!(grids.len(), 1, "one QR code found");
    grids[0].decode().expect("decodes").1
}

#[test]
fn qr_round_trips_through_a_reader() {
    for (data, ec) in [("https://slicedpi.com", 'M'), ("SN-000042", 'H'), ("WIFI:T:WPA;S:Shop;P:hunter2;;", 'L')] {
        let spec = BarcodeSpec { kind: BarKind::Qr, data: data.into(), module: 1.0, ec, x: 4.0, y: 4.0, ..Default::default() };
        let w = encode(&spec).unwrap().w as f64;
        let ps = paths(&spec).unwrap();
        assert_eq!(decode(raster(&ps, w + 8.0, w + 8.0, 6.0)), data);
    }
}

#[test]
fn inverted_qr_also_reads_when_the_burn_is_light() {
    // inverted: the light modules (plus quiet zone) are burned; on slate that burn shows light,
    // so the reader sees the burned area as white — flip the raster to match
    let spec = BarcodeSpec { kind: BarKind::Qr, data: "hello slate".into(), module: 1.0, invert: true, quiet: true, ..Default::default() };
    let w = encode(&spec).unwrap().w as f64 + 8.0;
    let mut img = raster(&paths(&spec).unwrap(), w, w, 6.0);
    image::imageops::invert(&mut img);
    // put the flipped code on a white card so the reader has a border
    let mut card = image::GrayImage::from_pixel(img.width() + 60, img.height() + 60, image::Luma([255]));
    image::imageops::overlay(&mut card, &img, 30, 30);
    assert_eq!(decode(card), "hello slate");
}

#[test]
fn outlines_cover_exactly_the_dark_modules() {
    let spec = BarcodeSpec { kind: BarKind::Qr, data: "coverage".into(), module: 1.0, ..Default::default() };
    let g = encode(&spec).unwrap();
    let ps = paths(&spec).unwrap();
    // signed area per loop, even-odd: total |area| with holes subtracted
    let area: f64 = ps
        .iter()
        .map(|p| {
            let n = p.pts.len();
            (0..n).map(|i| p.pts[i].x * p.pts[(i + 1) % n].y - p.pts[(i + 1) % n].x * p.pts[i].y).sum::<f64>() / 2.0
        })
        .sum();
    let dark = g.cells.iter().filter(|c| **c).count() as f64;
    assert!((area.abs() - dark).abs() < 1e-9, "area {area} vs {dark} dark modules");
    // far fewer loops than modules: neighbouring modules are merged
    assert!(ps.len() * 4 < g.cells.iter().filter(|c| **c).count(), "{} loops", ps.len());
}

#[test]
fn diagonal_touching_cells_stay_separate() {
    // a 2×2 checkerboard: two dark cells meeting at one corner → two square loops
    let cells = [true, false, false, true];
    let loops = trace(2, 2, &|x, y| cells[y as usize * 2 + x as usize]);
    assert_eq!(loops.len(), 2);
    assert!(loops.iter().all(|l| l.len() == 4));
}

#[test]
fn code128_and_ean13_bar_patterns() {
    // Code 128: start + data + check + stop; total modules = 11 per symbol + 13 for stop
    let spec = BarcodeSpec { kind: BarKind::Code128, data: "SME-42".into(), module: 0.3, height: 12.0, ..Default::default() };
    let g = encode(&spec).unwrap();
    assert_eq!(g.w, 11 * (1 + 6 + 1) + 13);
    // all-digit, even length → set C: half the symbols
    let g = encode(&BarcodeSpec { data: "12345678".into(), ..spec.clone() }).unwrap();
    assert_eq!(g.w, 11 * (1 + 4 + 1) + 13);
    // bars are full height and module-wide multiples
    let ps = paths(&spec).unwrap();
    for p in &ps {
        let (y0, y1) = p.pts.iter().fold((f64::MAX, f64::MIN), |a, q| (a.0.min(q.y), a.1.max(q.y)));
        assert!((y1 - y0 - 12.0).abs() < 1e-9);
    }
    // EAN-13: 95 modules; check digit worked out and verified
    assert_eq!(ean_check("400638133393"), 1);
    let e = BarcodeSpec { kind: BarKind::Ean13, data: "400638133393".into(), ..Default::default() };
    assert_eq!(encode(&e).unwrap().w, 95);
    assert!(encode(&BarcodeSpec { data: "4006381333931".into(), ..e.clone() }).is_ok());
    assert!(encode(&BarcodeSpec { data: "4006381333932".into(), ..e.clone() }).unwrap_err().contains("should be 1"));
    assert!(encode(&BarcodeSpec { data: "12345".into(), ..e }).is_err());
}

#[test]
fn inverted_1d_adds_quiet_bands() {
    let spec = BarcodeSpec { kind: BarKind::Code128, data: "AB".into(), module: 0.5, height: 10.0, invert: true, quiet: true, ..Default::default() };
    let ps = paths(&spec).unwrap();
    let (mut x1, mut y1) = (f64::MIN, f64::MIN);
    for q in ps.iter().flat_map(|p| p.pts.iter()) {
        x1 = x1.max(q.x);
        y1 = y1.max(q.y);
    }
    let g = encode(&spec).unwrap();
    assert!((x1 - (g.w + 20) as f64 * 0.5).abs() < 1e-9, "width {x1}");
    assert!((y1 - (10.0 + 2.0 * 10.0 * 0.5)).abs() < 1e-9, "height {y1}");
}
