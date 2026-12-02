//! Diagnostic: read-only device info from an xTool on the F2 Ultra's request set, using PiLight's saved pairing.
//! Usage: cargo run -p xtool --example v2-gsinfo -- <host> <pairing key> [url…]
use std::time::Duration;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (host, key) = (&a[1], &a[2]);
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get(key.as_str()).and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false).expect("pair");
    let urls: Vec<&str> = if a.len() > 3 { a[3..].iter().map(String::as_str).collect() } else { vec!["/v1/device/machineInfo", "/v1/device/configs"] };
    for u in urls {
        match c.request("GET", u, serde_json::json!({})) {
            Ok(v) => println!("{u}: {}", v),
            Err(e) => println!("{u}: FAILED {e}"),
        }
    }
}
