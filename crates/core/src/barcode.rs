//! QR codes and 1-D barcodes as vector outlines.
//!
//! Encoding comes from established crates (`qrcode`, `barcoders`); this
//! module turns their modules into merged outlines — one loop per connected
//! dark area, with holes as separate loops (even-odd) — so a fill layer burns
//! each area in clean scan lines with no seams between modules.

use serde::Deserialize;

use crate::model::{Path, Pt};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BarKind {
    Qr,
    Code128,
    Ean13,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BarcodeSpec {
    pub kind: BarKind,
    pub data: String,
    /// width of one module (QR square / narrowest bar), mm
    pub module: f64,
    /// bar height for 1-D codes, mm
    pub height: f64,
    /// QR error correction: 'L', 'M', 'Q' or 'H'
    pub ec: char,
    /// burn the light parts instead (for materials that mark light — slate, anodised aluminium)
    pub invert: bool,
    /// include the quiet zone (blank margin scanners need) in the outline when inverted
    pub quiet: bool,
    /// top-left corner, design mm
    pub x: f64,
    pub y: f64,
}

impl Default for BarcodeSpec {
    fn default() -> Self {
        Self { kind: BarKind::Qr, data: String::new(), module: 1.0, height: 15.0, ec: 'M', invert: false, quiet: true, x: 0.0, y: 0.0 }
    }
}

/// Dark / light modules on a grid, row by row (true = dark).
#[derive(Debug)]
pub struct Grid {
    pub w: usize,
    pub h: usize,
    pub cells: Vec<bool>,
    /// blank modules recommended around the code
    pub quiet: usize,
}

pub fn encode(spec: &BarcodeSpec) -> Result<Grid, String> {
    if spec.data.is_empty() {
        return Err("Enter something to encode.".into());
    }
    match spec.kind {
        BarKind::Qr => {
            use qrcode::{Color, EcLevel, QrCode};
            let ec = match spec.ec.to_ascii_uppercase() {
                'L' => EcLevel::L,
                'Q' => EcLevel::Q,
                'H' => EcLevel::H,
                _ => EcLevel::M,
            };
            let code = QrCode::with_error_correction_level(spec.data.as_bytes(), ec).map_err(|e| format!("Can't make a QR code from that: {e}"))?;
            let w = code.width();
            let cells = code.to_colors().into_iter().map(|c| c == Color::Dark).collect();
            Ok(Grid { w, h: w, cells, quiet: 4 })
        }
        BarKind::Code128 => {
            use barcoders::sym::code128::Code128;
            let d = spec.data.as_str();
            // set C packs digit pairs (half the width); set B covers printable ASCII
            let all_digits = d.len() >= 4 && d.len() % 2 == 0 && d.bytes().all(|b| b.is_ascii_digit());
            if !all_digits && !d.bytes().all(|b| (32..127).contains(&b)) {
                return Err("Code 128 here takes plain ASCII letters, digits and punctuation.".into());
            }
            let prefixed = format!("{}{}", if all_digits { '\u{0106}' } else { '\u{0181}' }, d);
            let bars = Code128::new(prefixed).map_err(|e| format!("Can't make a Code 128 barcode from that: {e}"))?.encode();
            Ok(Grid { w: bars.len(), h: 1, cells: bars.into_iter().map(|b| b == 1).collect(), quiet: 10 })
        }
        BarKind::Ean13 => {
            use barcoders::sym::ean13::EAN13;
            let d: String = spec.data.chars().filter(|c| !c.is_whitespace()).collect();
            // 12 digits (check digit added) or 13 (checked)
            let body = match d.len() {
                12 => d.clone(),
                13 => {
                    let want = ean_check(&d[..12]);
                    if d.as_bytes()[12] - b'0' != want {
                        return Err(format!("That EAN-13's check digit should be {want}."));
                    }
                    d[..12].to_string()
                }
                _ => return Err("EAN-13 needs 12 digits (the 13th, the check digit, is worked out for you).".into()),
            };
            if !body.bytes().all(|b| b.is_ascii_digit()) {
                return Err("EAN-13 takes digits only.".into());
            }
            let bars = EAN13::new(&body).map_err(|e| format!("Can't make an EAN-13 from that: {e}"))?.encode();
            Ok(Grid { w: bars.len(), h: 1, cells: bars.into_iter().map(|b| b == 1).collect(), quiet: 11 })
        }
    }
}

pub fn ean_check(d12: &str) -> u8 {
    let s: u32 = d12.bytes().enumerate().map(|(i, b)| (b - b'0') as u32 * if i % 2 == 0 { 1 } else { 3 }).sum();
    ((10 - s % 10) % 10) as u8
}

/// Outline loops around the dark cells of a grid (cell = 1 × 1 at integer
/// coordinates). Edges run clockwise (y down) round dark areas, so holes come
/// out the other way round; read with even-odd they fill exactly the dark cells.
pub fn trace(w: usize, h: usize, dark: &dyn Fn(isize, isize) -> bool) -> Vec<Vec<(i32, i32)>> {
    use std::collections::HashMap;
    let d = |x: isize, y: isize| x >= 0 && y >= 0 && (x as usize) < w && (y as usize) < h && dark(x, y);
    // directed boundary edges, keyed by start vertex
    let mut out: HashMap<(i32, i32), Vec<(i32, i32)>> = HashMap::new();
    let mut add = |a: (i32, i32), b: (i32, i32)| out.entry(a).or_default().push(b);
    for y in 0..h as isize {
        for x in 0..w as isize {
            if !d(x, y) {
                continue;
            }
            let (x0, y0, x1, y1) = (x as i32, y as i32, x as i32 + 1, y as i32 + 1);
            if !d(x, y - 1) { add((x0, y0), (x1, y0)) }
            if !d(x + 1, y) { add((x1, y0), (x1, y1)) }
            if !d(x, y + 1) { add((x1, y1), (x0, y1)) }
            if !d(x - 1, y) { add((x0, y1), (x0, y0)) }
        }
    }
    let mut loops = Vec::new();
    let mut starts: Vec<(i32, i32)> = out.keys().copied().collect();
    starts.sort();
    for s in starts {
        while let Some(first) = out.get_mut(&s).and_then(|v| v.pop()) {
            let mut lp = vec![s];
            let (mut prev, mut cur) = (s, first);
            while cur != s {
                lp.push(cur);
                let dir = (cur.0 - prev.0, cur.1 - prev.1);
                let nexts = out.get_mut(&cur).expect("boundary edges always chain");
                // where two dark cells touch only at a corner, turn right so they stay separate loops
                let pick = if nexts.len() > 1 {
                    let right = (-dir.1, dir.0);
                    nexts.iter().position(|n| (n.0 - cur.0, n.1 - cur.1) == right).unwrap_or(0)
                } else {
                    0
                };
                let nx = nexts.swap_remove(pick);
                prev = cur;
                cur = nx;
            }
            // drop points in the middle of straight runs
            let n = lp.len();
            let simplified: Vec<(i32, i32)> = (0..n)
                .filter(|&i| {
                    let (a, b, c) = (lp[(i + n - 1) % n], lp[i], lp[(i + 1) % n]);
                    (b.0 - a.0) * (c.1 - b.1) != (b.1 - a.1) * (c.0 - b.0)
                })
                .map(|i| lp[i])
                .collect();
            if simplified.len() >= 4 {
                loops.push(simplified);
            }
        }
    }
    loops
}

/// The barcode as closed paths, top-left at (spec.x, spec.y).
pub fn paths(spec: &BarcodeSpec) -> Result<Vec<Path>, String> {
    let g = encode(spec)?;
    let m = spec.module.max(0.01);
    let q = if spec.invert && spec.quiet { g.quiet } else { 0 };
    let (gw, gh) = (g.w + 2 * q, g.h + 2 * q);
    let cell = |x: isize, y: isize| -> bool {
        let (cx, cy) = (x - q as isize, y - q as isize);
        let v = cx >= 0 && cy >= 0 && (cx as usize) < g.w && (cy as usize) < g.h && g.cells[cy as usize * g.w + cx as usize];
        v != spec.invert
    };
    // 1-D codes: one row stretched to the bar height
    let sy = if g.h == 1 { spec.height.max(m) / (1 + 2 * q) as f64 } else { m };
    let sy_q = if g.h == 1 && q > 0 { m } else { sy };
    let y_of = |r: i32| -> f64 {
        if g.h == 1 && q > 0 {
            // quiet rows above and below keep module height; the bar row takes the rest
            let bar = spec.height.max(m);
            match r {
                0 => 0.0,
                1 => q as f64 * sy_q,
                2 => q as f64 * sy_q + bar,
                _ => 2.0 * q as f64 * sy_q + bar,
            }
        } else {
            r as f64 * sy
        }
    };
    // for 1-D inverted codes the quiet margin above/below is one band each
    let (tw, th, tcell): (usize, usize, Box<dyn Fn(isize, isize) -> bool>) = if g.h == 1 && q > 0 {
        (gw, 3, Box::new(move |x, y| if y == 1 { cell(x, q as isize) } else { spec.invert }))
    } else {
        (gw, gh, Box::new(cell))
    };
    Ok(trace(tw, th, &*tcell)
        .into_iter()
        .map(|lp| Path::new(lp.into_iter().map(|(x, y)| Pt::new(spec.x + x as f64 * m, spec.y + y_of(y))).collect(), true))
        .collect())
}
