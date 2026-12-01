//! Diagnostic: straighten an F2 Ultra photo with its global_calib.json.
//! Usage: gs_warp <photo.jpg> <global_calib.json> <out.jpg> [px per mm]
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let jpg = std::fs::read(&a[1]).unwrap();
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(&a[2]).unwrap()).unwrap();
    let n = v["grid_num_w"].as_u64().unwrap() as usize;
    let pts: Vec<(f64, f64)> = v["data0"].as_str().unwrap().split(']').filter_map(|p| {
        let (x, y) = p.trim().trim_start_matches('[').split_once(',')?;
        Some((x.trim().parse().ok()?, y.trim().parse().ok()?))
    }).collect();
    let ppm: f64 = a.get(4).and_then(|s| s.parse().ok()).unwrap_or(5.0);
    let out = pilight_core::xcam::warp_grid(&jpg, &pts, n, 220.0, ppm).unwrap();
    std::fs::write(&a[3], out).unwrap();
    println!("{} grid points, n {n}", pts.len());
}
