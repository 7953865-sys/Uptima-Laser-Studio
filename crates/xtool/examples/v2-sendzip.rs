//! Diagnostic: pair with a V2 machine (using PiLight's saved pairing token),
//! upload a given PROCESSING.zip, then print everything the machine says for
//! a while — process events (ready/start/finish), state changes, errors.
//! The job only runs if someone presses the machine's button.
//!
//! Usage: cargo run -p xtool --example v2-sendzip -- <host> <zip> [watts] [seconds]
use std::time::{Duration, Instant};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let host = a.get(1).expect("host");
    let zip = std::fs::read(a.get(2).expect("zip path")).expect("read zip");
    let watts: f64 = a.get(3).and_then(|s| s.parse().ok()).unwrap_or(55.0);
    let secs: u64 = a.get(4).and_then(|s| s.parse().ok()).unwrap_or(45);

    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get(host.as_str()).and_then(|t| t.as_str()).map(str::to_string))
        .unwrap_or_default();

    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    println!("connected; pairing with {} token", if saved.is_empty() { "no saved" } else { "the saved" });
    c.pair(&saved, Duration::from_secs(120), |m| println!("{m}"), || false).expect("pair");
    println!("paired; uploading {} bytes", zip.len());
    let mut task = xtool::v2::task_id(watts);
    // PILIGHT_TASK_KIND=VECTOR_ENGRAVING (etc.) to upload as another job kind, like xTool Studio
    if let Ok(kind) = std::env::var("PILIGHT_TASK_KIND") {
        task = task.replace("VECTOR_CUTTING", &kind);
    }
    match c.send_job(&zip, &task) {
        Ok(()) => println!("upload accepted as task {task}"),
        Err(e) => {
            println!("UPLOAD FAILED: {e}");
            return;
        }
    }
    println!("--- machine messages for {secs}s (press the button to start) ---");
    let end = Instant::now() + Duration::from_secs(secs);
    let mut last_ping = Instant::now();
    while Instant::now() < end {
        if last_ping.elapsed() > Duration::from_secs(3) {
            let _ = c.keepalive();
            last_ping = Instant::now();
        }
        match c.next_event(Duration::from_millis(500)) {
            Ok(Some(v)) if v.get("message").and_then(|m| m.as_str()) == Some("pong") => {}
            Ok(Some(v)) => {
                let mode = v.pointer("/data/~1v1~1platform~1device~1state/mode").and_then(|m| m.as_str());
                let s = match mode {
                    Some(m) => format!("STATE mode={m}"),
                    None => v.to_string(),
                };
                println!("{}", s.chars().take(400).collect::<String>());
            }
            Ok(None) => {}
            Err(e) => {
                println!("connection error: {e}");
                return;
            }
        }
    }
}
