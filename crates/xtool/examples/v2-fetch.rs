//! Diagnostic: try to download a file from a newer xTool (read-only), e.g. the last job it ran.
//! Usage: cargo run -p xtool --example v2-fetch -- <host> <pairing key> <filename> <filetype> [out]
use std::time::Duration;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (host, key, name, ft) = (&a[1], &a[2], &a[3], a[4].parse::<u32>().unwrap());
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get(key.as_str()).and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false).expect("pair");
    match c.download_file(name, ft) {
        Ok(b) => {
            println!("{name} (filetype {ft}): {} bytes", b.len());
            if let Some(out) = a.get(5) { std::fs::write(out, &b).unwrap(); }
        }
        Err(e) => println!("{name} (filetype {ft}): FAILED {e}"),
    }
}
