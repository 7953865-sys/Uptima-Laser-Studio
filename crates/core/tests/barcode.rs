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
    // far fewer loops than modules: neighboring modules are merged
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

/// Samples the middle of each module of a rastered 2-D code (no quiet zone) back into a grid.
fn sample(ps: &[Path], w: usize, h: usize, module: f64) -> Vec<bool> {
    let ppm = 20.0;
    let img = raster(ps, w as f64 * module, h as f64 * module, ppm);
    let mut out = Vec::with_capacity(w * h);
    for r in 0..h {
        for c in 0..w {
            let (px, py) = (((c as f64 + 0.5) * module * ppm) as u32, ((r as f64 + 0.5) * module * ppm) as u32);
            out.push(img.get_pixel(px, py)[0] == 0);
        }
    }
    out
}

#[test]
fn data_matrix_round_trips_through_a_decoder() {
    for text in ["SN-00042", "https://pilight.app/", "0123456789012345678901234567890123456789"] {
        let spec = BarcodeSpec { kind: BarKind::DataMatrix, data: text.into(), module: 0.5, ..Default::default() };
        let g = encode(&spec).unwrap();
        assert_eq!(g.w, g.h, "square symbol");
        // the L-shaped finder: the left column and the bottom row are all dark
        assert!((0..g.h).all(|r| g.cells[r * g.w]) && (0..g.w).all(|c| g.cells[(g.h - 1) * g.w + c]));
        let bits = sample(&paths(&spec).unwrap(), g.w, g.h, 0.5);
        assert_eq!(datamatrix::DataMatrix::decode(&bits, g.w).expect("decodes"), text.as_bytes());
    }
    let long = BarcodeSpec { kind: BarKind::DataMatrix, data: "x".repeat(5000), ..Default::default() };
    assert!(encode(&long).is_err());
}

#[test]
fn micro_qr_picks_the_smallest_size() {
    let mk = |d: &str| encode(&BarcodeSpec { kind: BarKind::MicroQr, data: d.into(), ec: 'L', ..Default::default() });
    assert_eq!(mk("12345").unwrap().w, 11, "M1 holds 5 digits");
    assert_eq!(mk("SN-0042").unwrap().w, 13, "M2: letters and digits packed in mixed modes");
    assert_eq!(mk("SERIAL-000042").unwrap().w, 15, "M3 holds 14 letters or digits");
    assert_eq!(mk("SERIAL-0000000042").unwrap().w, 17, "M4 for a longer label");
    assert!(mk(&"A".repeat(40)).is_err(), "too long for Micro QR");
}

#[test]
fn retail_codes_and_check_digits() {
    let mk = |kind, d: &str| encode(&BarcodeSpec { kind, data: d.into(), ..Default::default() });
    // UPC-A is an EAN-13 with a leading 0
    let upc = mk(BarKind::Upca, "03600029145").unwrap();
    assert_eq!(upc.cells, mk(BarKind::Ean13, "003600029145").unwrap().cells);
    assert!(mk(BarKind::Upca, "036000291452").is_ok(), "right check digit");
    assert_eq!(mk(BarKind::Upca, "036000291453").unwrap_err(), "That UPC-A's check digit should be 2.");
    // EAN-8: 3 + 22 + 4 × 7 + 5 + 3 = 67 modules
    assert_eq!(mk(BarKind::Ean8, "9638507").unwrap().w, 67);
    assert!(mk(BarKind::Ean8, "96385074").is_ok());
    assert_eq!(mk(BarKind::Ean8, "96385075").unwrap_err(), "That EAN-8's check digit should be 4.");
}

#[test]
fn other_1d_codes() {
    let mk = |kind, d: &str| encode(&BarcodeSpec { kind, data: d.into(), ..Default::default() });
    for (kind, ok, bad) in [
        (BarKind::Code39, "sme-0042", "a@b"),
        (BarKind::Code93, "SME 42", "é"),
        (BarKind::Codabar, "40156", "12ab"),
        (BarKind::Itf, "1234567", "12A4"),
    ] {
        let g = mk(kind, ok).unwrap_or_else(|e| panic!("{kind:?} {ok}: {e}"));
        assert_eq!(g.h, 1);
        assert!(g.cells[0] && g.cells[g.w - 1], "{kind:?} starts and ends with a bar");
        assert!(mk(kind, bad).is_err(), "{kind:?} refuses {bad}");
    }
    // Code 39 takes lower case as upper case
    assert_eq!(mk(BarKind::Code39, "abc").unwrap().cells, mk(BarKind::Code39, "ABC").unwrap().cells);
    // Codabar gets A…A when the start/stop letters are left out
    assert_eq!(mk(BarKind::Codabar, "40156").unwrap().cells, mk(BarKind::Codabar, "A40156A").unwrap().cells);
}
