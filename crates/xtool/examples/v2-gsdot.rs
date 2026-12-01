//! Diagnostic: F2 Ultra photos with the IR light on and off (nothing moves, no laser).
//! Usage: cargo run -p xtool --example v2-gsdot -- <host> <out-dir>
use std::time::Duration;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (host, dir) = (&a[1], &a[2]);
    std::fs::create_dir_all(dir).unwrap();
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|j| j.get(host.as_str()).and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false).expect("pair");
    for (name, ir) in [("ir-on", true), ("ir-off", false)] {
        match c.gs_snap_ir(ir) {
            Ok(j) => { std::fs::write(format!("{dir}/{name}.jpg"), &j).unwrap(); println!("{name}: {} bytes", j.len()); }
            Err(e) => println!("{name}: {e}"),
        }
    }
}
