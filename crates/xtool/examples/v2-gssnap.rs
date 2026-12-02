//! Diagnostic: on an xTool that speaks the F2 Ultra's request set (F2 Ultra, P3…), read its factory
//! camera calibration and take one photo. Uses the pairing saved by PiLight under <key>. Nothing moves.
//! Usage: cargo run -p xtool --example v2-gssnap -- <host> <pairing key> <out.jpg> [calib.json]
use std::time::Duration;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (host, key, out) = (&a[1], &a[2], &a[3]);
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get(key.as_str()).and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false).expect("pair");
    println!("paired; F2 Ultra request set: {}", c.is_gs());
    if let Some(path) = a.get(4) {
        match c.download_file("global_calib.json", 3) {
            Ok(raw) => { std::fs::write(path, &raw).unwrap(); println!("global_calib.json: {} bytes -> {path}", raw.len()); }
            Err(e) => println!("global_calib.json: FAILED {e}"),
        }
    }
    match c.gs_camera_grid() {
        Ok((n, pts)) => println!("camera grid: {n} x {n}, {} points, first {:?} last {:?}", pts.len(), pts.first(), pts.last()),
        Err(e) => println!("camera grid: FAILED {e}"),
    }
    match c.gs_snap() {
        Ok(jpg) => { std::fs::write(out, &jpg).unwrap(); println!("photo: {} bytes -> {out}", jpg.len()); }
        Err(e) => println!("photo: FAILED {e}"),
    }
}
