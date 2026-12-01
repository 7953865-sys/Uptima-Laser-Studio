//! Diagnostic: connect, pair with PiLight's saved token, and print what the machine
//! reports for a while (process events, state, buttons). Sends nothing else.
//! Usage: cargo run -p xtool --example v2-listen -- <host> [seconds]
use std::time::{Duration, Instant};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let host = &a[1];
    let secs: u64 = a.get(2).and_then(|s| s.parse().ok()).unwrap_or(60);
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|j| j.get(host.as_str()).and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false).expect("pair");
    println!("listening for {secs}s");
    let end = Instant::now() + Duration::from_secs(secs);
    let mut ping = Instant::now();
    while Instant::now() < end {
        if ping.elapsed() > Duration::from_secs(3) { let _ = c.keepalive(); ping = Instant::now(); }
        if let Ok(Some(v)) = c.next_event(Duration::from_millis(300)) {
            let s = v.to_string();
            if s.contains("pong") || s.contains("fill-light") { continue; }
            if let Some(m) = v.pointer("/data/~1v1~1platform~1device~1state/mode") { println!("STATE mode={m}"); continue; }
            println!("{}", s.chars().take(300).collect::<String>());
        }
    }
}
