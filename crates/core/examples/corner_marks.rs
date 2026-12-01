//! Find engraved test marks (circle + cross on plywood) in an X1 lid photo.
//! For each expected image position, looks within `search` px for dark pixels
//! that sit mostly among plywood (so the black bed around a scrap is ignored),
//! takes their centre, refines it once, and saves a crop for checking by eye.
//! Usage: cargo run --release -p pilight-core --example corner_marks -- <photo.jpg> <outdir> <search px> <name:x,y>...
//! The centre is then refined by fitting a circle to the ring alone, so a shadow inside it (a
//! cut-through disc that dropped) or a faint cross doesn't pull it off.
//! Prints `name x y count` per mark (image px; NaN if nothing found).
use image::{GrayImage, Rgb, RgbImage};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let img = image::open(&a[1]).unwrap().to_rgb8();
    let outdir = std::path::PathBuf::from(&a[2]);
    let search: i64 = a[3].parse().unwrap();
    let gray: GrayImage = image::imageops::grayscale(&img);
    for spec in &a[4..] {
        let (name, xy) = spec.split_once(':').unwrap();
        let (x, y) = xy.split_once(',').unwrap();
        let (px, py): (f64, f64) = (x.parse().unwrap(), y.parse().unwrap());
        let first = centre(&gray, px, py, search);
        let found = first.and_then(|(cx, cy, _)| centre(&gray, cx, cy, 32)).map(|(cx, cy, n)| match ring_fit(&gray, cx, cy) {
            Some((rx, ry)) => (rx, ry, n),
            None => (cx, cy, n),
        });
        match found {
            Some((cx, cy, n)) => println!("{name} {cx:.1} {cy:.1} {n}"),
            None => println!("{name} NaN NaN 0"),
        }
        // crop for checking: expected position in blue, found centre in magenta
        let half = search.max(60) as i64;
        let (x0, y0) = (px as i64 - half, py as i64 - half);
        let mut crop = RgbImage::new((2 * half) as u32, (2 * half) as u32);
        for j in 0..2 * half {
            for i in 0..2 * half {
                let (sx, sy) = (x0 + i, y0 + j);
                if sx >= 0 && sy >= 0 && (sx as u32) < img.width() && (sy as u32) < img.height() {
                    crop.put_pixel(i as u32, j as u32, *img.get_pixel(sx as u32, sy as u32));
                }
            }
        }
        let mut mark = |cx: f64, cy: f64, c: Rgb<u8>| {
            for d in -10i64..=10 {
                for (i, j) in [(cx as i64 - x0 + d, cy as i64 - y0), (cx as i64 - x0, cy as i64 - y0 + d)] {
                    if i >= 0 && j >= 0 && i < 2 * half && j < 2 * half {
                        crop.put_pixel(i as u32, j as u32, c);
                    }
                }
            }
        };
        mark(px, py, Rgb([60, 120, 255]));
        if let Some((cx, cy, _)) = found {
            mark(cx, cy, Rgb([255, 0, 200]));
        }
        crop.save(outdir.join(format!("mark-{name}.png"))).unwrap();
    }
}

/// Centre of the engraving near (px, py): dark pixels with mostly plywood around them.
fn centre(g: &GrayImage, px: f64, py: f64, half: i64) -> Option<(f64, f64, usize)> {
    let (w, h) = (g.width() as i64, g.height() as i64);
    let at = |x: i64, y: i64| -> Option<f64> { (x >= 0 && y >= 0 && x < w && y < h).then(|| g.get_pixel(x as u32, y as u32)[0] as f64) };
    // plywood level: the bright end of the window
    let mut vals: Vec<f64> = Vec::new();
    for y in py as i64 - half..=py as i64 + half {
        for x in px as i64 - half..=px as i64 + half {
            if let Some(v) = at(x, y) {
                vals.push(v);
            }
        }
    }
    if vals.is_empty() {
        return None;
    }
    vals.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let ply = vals[vals.len() * 9 / 10];
    if ply < 80.0 {
        return None; // no plywood here
    }
    let is_ply = |x: i64, y: i64| at(x, y).is_some_and(|v| v > ply * 0.85);
    let (mut sx, mut sy, mut n) = (0.0, 0.0, 0usize);
    for y in py as i64 - half..=py as i64 + half {
        for x in px as i64 - half..=px as i64 + half {
            let Some(v) = at(x, y) else { continue };
            if v > ply * 0.7 {
                continue;
            }
            let mut around = 0;
            for dy in -4..=4 {
                for dx in -4..=4 {
                    if is_ply(x + dx, y + dy) {
                        around += 1;
                    }
                }
            }
            if around >= 50 {
                // of 81: a thin dark line on plywood, not the bed or a scrap edge
                sx += x as f64;
                sy += y as f64;
                n += 1;
            }
        }
    }
    (n >= 20).then(|| (sx / n as f64, sy / n as f64, n))
}

/// Refine a mark's centre by fitting a circle (least squares, Kåsa) to the dark ring:
/// dark pixels whose distance from the current centre is near the ring's radius.
fn ring_fit(g: &GrayImage, mut cx: f64, mut cy: f64) -> Option<(f64, f64)> {
    let (w, h) = (g.width() as i64, g.height() as i64);
    let at = |x: i64, y: i64| -> Option<f64> { (x >= 0 && y >= 0 && x < w && y < h).then(|| g.get_pixel(x as u32, y as u32)[0] as f64) };
    for _ in 0..4 {
        // local paper level and the ring's radius: the darkest radius between 10 and 26 px
        let mut vals = Vec::new();
        let mut by_r = vec![(0.0f64, 0usize); 30];
        for y in cy as i64 - 28..=cy as i64 + 28 {
            for x in cx as i64 - 28..=cx as i64 + 28 {
                let Some(v) = at(x, y) else { continue };
                vals.push(v);
                let r = ((x as f64 - cx).powi(2) + (y as f64 - cy).powi(2)).sqrt().round() as usize;
                if r < by_r.len() {
                    by_r[r].0 += v;
                    by_r[r].1 += 1;
                }
            }
        }
        vals.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let paper = *vals.get(vals.len() * 9 / 10)?;
        let r0 = (10..27).min_by(|&a, &b| (by_r[a].0 / by_r[a].1 as f64).partial_cmp(&(by_r[b].0 / by_r[b].1 as f64)).unwrap())? as f64;
        // Kåsa fit on dark pixels in the ring band
        let (mut sx, mut sy, mut sxx, mut syy, mut sxy, mut sz, mut sxz, mut syz, mut n) = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
        for y in cy as i64 - 30..=cy as i64 + 30 {
            for x in cx as i64 - 30..=cx as i64 + 30 {
                let Some(v) = at(x, y) else { continue };
                let (dx, dy) = (x as f64 - cx, y as f64 - cy);
                let d = (dx * dx + dy * dy).sqrt();
                if (d - r0).abs() > 3.5 || v > paper * 0.75 {
                    continue;
                }
                let z = dx * dx + dy * dy;
                sx += dx; sy += dy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; sz += z; sxz += dx * z; syz += dy * z; n += 1.0;
            }
        }
        if n < 30.0 {
            return None;
        }
        // solve [sxx sxy sx; sxy syy sy; sx sy n] [a b c]' = [sxz syz sz]' ; centre = (a/2, b/2)
        let m = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]];
        let rhs = [sxz, syz, sz];
        let det = |m: [[f64; 3]; 3]| m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
        let d0 = det(m);
        if d0.abs() < 1e-9 {
            return None;
        }
        let col = |k: usize| { let mut c = m; for i in 0..3 { c[i][k] = rhs[i]; } det(c) / d0 };
        let (a, b) = (col(0), col(1));
        let (nx, ny) = (cx + a / 2.0, cy + b / 2.0);
        let moved = ((nx - cx).powi(2) + (ny - cy).powi(2)).sqrt();
        if moved > 12.0 {
            return None; // didn't lock on to a ring
        }
        cx = nx;
        cy = ny;
        if moved < 0.05 {
            break;
        }
    }
    Some((cx, cy))
}

