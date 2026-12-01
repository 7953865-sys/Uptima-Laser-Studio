//! Diagnostic: take a photo with an X1 camera and save the JPEG.
//! The head homes and the lights flash; the laser stays off. Lid closed.
//!
//! Usage: cargo run -p xtool --example v2-snap -- <host> <out.jpg> [far|near]
use std::time::{Duration, Instant};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let host = a.get(1).expect("host");
    let out = a.get(2).expect("output .jpg");
    let cam = a.get(3).map(String::as_str).unwrap_or("far");
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get(std::env::var("PILIGHT_TOKEN_FOR").unwrap_or(host.to_string()).as_str()).and_then(|t| t.as_str()).map(str::to_string))
        .unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(120), |m| println!("{m}"), || false).expect("pair");
    let t = Instant::now();
    match c.snap_photo(cam) {
        Ok(jpg) => {
            let jpg = if cam == "near" { pilight_core::xcam::upright_near(&jpg).unwrap() } else { jpg };
            std::fs::write(out, &jpg).unwrap();
            println!("saved {} bytes to {out} in {:.1}s", jpg.len(), t.elapsed().as_secs_f64());
        }
        Err(e) => println!("snap FAILED: {e}"),
    }
}
