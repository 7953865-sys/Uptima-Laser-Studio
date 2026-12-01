//! Diagnostic: move an axis (x, y or v) to a position and report how long it took.
//! Usage: cargo run -p xtool --example v2-move -- <host> <axis> <mm>
use std::time::{Duration, Instant};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (host, axis, to) = (&a[1], a[2].as_str(), a[3].parse::<f64>().unwrap());
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|j| j.get(host.as_str()).and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false).expect("pair");
    let t = Instant::now();
    let r = if axis == "v" { c.move_v(to) } else if axis == "x" { c.move_xy(to, 100.0) } else { c.move_xy(100.0, to) };
    println!("{axis} → {to}: {r:?} in {:.1}s", t.elapsed().as_secs_f64());
}
