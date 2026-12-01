//! Record the traffic between an app (LightBurn / xTool Studio) and your xTool.
//!
//!   xtool-capture --machine 192.168.1.42 [--listen 127.0.0.1] [--ports 8080,8081,8087,8329,28900] [--out capture.jsonl]
//!   xtool-capture --analyze capture.jsonl > report.txt
//!
//! Point the app at the --listen address instead of the machine. TLS is
//! terminated and re-encrypted so the log holds readable traffic.

use std::sync::Arc;
use std::thread;

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    if a.first().map(String::as_str) == Some("--analyze") {
        let path = a.get(1).expect("--analyze capture.jsonl");
        let log = std::fs::read_to_string(path).expect("read capture");
        let (events, report) = xtool::analyze::analyze(&log);
        print!("{report}");
        eprintln!("{} events", events.len());
        return;
    }
    let (mut machine, mut listen, mut out) = (String::new(), "127.0.0.1".to_string(), "xtool-capture.jsonl".to_string());
    let mut ports: Vec<u16> = vec![8080, 8081, 8087, 8329, 28900];
    let mut i = 0;
    while i + 1 < a.len() {
        match a[i].as_str() {
            "--machine" => machine = a[i + 1].clone(),
            "--listen" => listen = a[i + 1].clone(),
            "--out" => out = a[i + 1].clone(),
            "--ports" => ports = a[i + 1].split(',').map(|p| p.trim().parse().expect("port")).collect(),
            x => panic!("unknown argument {x}"),
        }
        i += 2;
    }
    if machine.is_empty() {
        eprintln!("usage: xtool-capture --machine <xTool IP> [--listen 127.0.0.1] [--ports …] [--out capture.jsonl]");
        std::process::exit(2);
    }
    let log = xtool::capture::Log::create(&out).expect("create log");
    let tls = Arc::new(xtool::capture::Tls::new().expect("TLS setup"));
    eprintln!("Recording to {out}. Point your app at {listen} instead of {machine}. Ctrl-C to finish.");
    let handles: Vec<_> = ports
        .into_iter()
        .map(|p| {
            let (l, m, t, lg) = (listen.clone(), machine.clone(), tls.clone(), log.clone());
            thread::spawn(move || {
                if let Err(e) = xtool::capture::proxy_port(&l, p, m, t, lg) {
                    eprintln!("port {p}: {e}");
                }
            })
        })
        .collect();
    for h in handles {
        let _ = h.join();
    }
}
