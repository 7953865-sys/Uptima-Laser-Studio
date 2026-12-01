//! Diagnostic: send the pairing request and watch for 60 s what the machine says (auth state
//! every half second, and any reports), saving the token in PiLight's pairing file if it pairs.
//! Usage: cargo run -p xtool --example v2-pairwatch -- <host>
use std::time::{Duration, Instant};
fn main() {
    let host = std::env::args().nth(1).expect("host");
    let mut c = xtool::v2::XtoolV2::connect(&host).expect("connect");
    let r = c.request("POST", "/v1/user/parity", serde_json::json!({"timezone": "UTC", "token": "", "userID": "mk-guest", "userKey": "bWFrZWJsb2NrLXh0b29s"}));
    println!("{:.1}s parity: {:?}", 0.0, r.map(|v| v.to_string()));
    let t = Instant::now();
    let mut last = String::new();
    while t.elapsed() < Duration::from_secs(60) {
        while let Ok(Some(v)) = c.next_event(Duration::from_millis(50)) {
            let s = v.to_string();
            if !s.contains("pong") { println!("{:.1}s event: {}", t.elapsed().as_secs_f64(), s.chars().take(300).collect::<String>()); }
        }
        match c.request("GET", "/v1/user/auth-status", serde_json::json!({})) {
            Ok(v) => {
                let s = v.to_string();
                if s != last { println!("{:.1}s auth-status: {}", t.elapsed().as_secs_f64(), s.chars().take(400).collect::<String>()); last = s.clone(); }
                if v.pointer("/data/authState").and_then(|a| a.as_str()) == Some("CONFIRMED") || v.pointer("/data/token").is_some() {
                    println!("PAIRED"); return;
                }
            }
            Err(e) => { println!("{:.1}s auth-status error: {e}", t.elapsed().as_secs_f64()); if e.contains("closed") { return; } }
        }
        std::thread::sleep(Duration::from_millis(450));
    }
}
