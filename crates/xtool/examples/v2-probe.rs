//! Diagnostic: connect to a V2 machine and print its raw replies to a few requests,
//! before and after the pairing request (no button press needed; nothing moves).
//! Usage: cargo run -p xtool --example v2-probe -- <host>
use std::time::Duration;
fn main() {
    let host = std::env::args().nth(1).expect("host");
    let mut c = xtool::v2::XtoolV2::connect(&host).expect("connect");
    let show = |label: &str, r: Result<serde_json::Value, String>| {
        let s = match r { Ok(v) => v.to_string(), Err(e) => format!("ERROR {e}") };
        println!("{label}: {}", s.chars().take(700).collect::<String>());
    };
    for url in ["/v1/platform/device/machine-info", "/v1/user/auth-status"] {
        show(&format!("GET {url} (no session)"), c.request("GET", url, serde_json::json!({})));
    }
    show("POST /v1/user/parity (guest, no token)", c.request("POST", "/v1/user/parity", serde_json::json!({"timezone": "UTC", "token": "", "userID": "mk-guest", "userKey": "bWFrZWJsb2NrLXh0b29s"})));
    for _ in 0..10 {
        match c.next_event(Duration::from_millis(500)) {
            Ok(Some(v)) => println!("event: {}", v.to_string().chars().take(400).collect::<String>()),
            Ok(None) => {}
            Err(e) => { println!("connection: {e}"); return; }
        }
    }
    show("GET /v1/user/auth-status", c.request("GET", "/v1/user/auth-status", serde_json::json!({})));
}
