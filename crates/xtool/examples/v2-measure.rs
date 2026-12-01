//! Diagnostic: read the focus calibration and measure the surface with the red
//! dot at a beam position (machine mm). The head moves; the laser stays off.
//!
//! Usage: cargo run -p xtool --example v2-measure -- <host> [x] [y] [bed w] [bed h]
//! (x, y: where the red dot goes; bed size limits the head's moves, default the X1's 615×320)
use std::time::Duration;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let host = a.get(1).expect("host");
    let x: f64 = a.get(2).and_then(|s| s.parse().ok()).unwrap_or(200.0);
    let y: f64 = a.get(3).and_then(|s| s.parse().ok()).unwrap_or(150.0);
    let bw: f64 = a.get(4).and_then(|s| s.parse().ok()).unwrap_or(615.0);
    let bh: f64 = a.get(5).and_then(|s| s.parse().ok()).unwrap_or(320.0);

    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get(host.as_str()).and_then(|t| t.as_str()).map(str::to_string))
        .unwrap_or_default();

    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(120), |m| println!("{m}"), || false).expect("pair");
    println!("paired");
    match c.co2_bed_focus_v() {
        Ok(v) => println!("bed focus V (calibration): {v:.3}"),
        Err(e) => println!("calibration read FAILED: {e}"),
    }
    println!("measuring at beam position {x}, {y} …");
    match c.measure_surface(x, y, bw, bh) {
        Ok(s) => println!("surface level (V + distance): {s:.3}"),
        Err(e) => println!("measure FAILED: {e}"),
    }
}
