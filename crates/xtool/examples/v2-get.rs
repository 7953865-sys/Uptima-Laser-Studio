//! Diagnostic: send one read-only request and print the reply.
//! Usage: cargo run -p xtool --example v2-get -- <host> <url> [json data] [method]
use std::time::Duration;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let host = a.get(1).expect("host");
    let url = a.get(2).expect("url");
    let data: serde_json::Value = a.get(3).map(|s| serde_json::from_str(s).expect("json")).unwrap_or(serde_json::json!({}));
    let method = a.get(4).map(String::as_str).unwrap_or("GET");
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get(host.as_str()).and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false).expect("pair");
    match c.request(method, url, data) {
        Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap()),
        Err(e) => println!("FAILED: {e}"),
    }
}
