//! Diagnostic: red dot on, head to (x, y), photo without homing, dot off.
//! Usage: cargo run -p xtool --example v2-dotsnap -- <host> <out.jpg> <x> <y> [dot on|off] [V mm|-] [far|near]
use std::time::Duration;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let host = a.get(1).expect("host");
    let out = a.get(2).expect("out");
    let x: f64 = a[3].parse().unwrap();
    let y: f64 = a[4].parse().unwrap();
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get(host.as_str()).and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false).expect("pair");
    println!("dot offset {:?}", c.red_dot_offset());
    let dot = a.get(5).map(String::as_str) != Some("off");
    let v: Option<f64> = a.get(6).and_then(|s| s.parse().ok());
    let camera = a.get(7).map(String::as_str).unwrap_or("far");
    if dot { c.red_dot(true).expect("dot on"); }
    let r = c.move_xy(x, y)
        .and_then(|_| match v { Some(v) => c.move_v(v), None => Ok(()) })
        .and_then(|_| c.snap_photo_opts(camera, false));
    if dot { let _ = c.red_dot(false); }
    match r {
        Ok(j) => { let j = if camera == "near" { pilight_core::xcam::upright_near(&j).unwrap() } else { j }; std::fs::write(out, &j).unwrap(); println!("saved {} bytes, head at {x},{y}", j.len()); }
        Err(e) => println!("FAILED: {e}"),
    }
}
