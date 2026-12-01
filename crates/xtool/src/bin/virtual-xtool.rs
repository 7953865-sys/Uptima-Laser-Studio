//! Virtual xTool D1 Pro on the local network API (HTTP).
//!
//!   virtual-xtool [--host 127.0.0.1] [--port 8080] [--speed 10]
//!
//! Point PiLight's "xTool Wi-Fi" connection at host:port to test uploads,
//! start / pause / resume / stop and progress without hardware.

use std::net::TcpListener;

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let (mut host, mut port, mut speed) = ("127.0.0.1".to_string(), 8080u16, 10.0f64);
    let mut i = 0;
    while i + 1 < a.len() {
        match a[i].as_str() {
            "--host" => host = a[i + 1].clone(),
            "--port" => port = a[i + 1].parse().expect("--port N"),
            "--speed" => speed = a[i + 1].parse().expect("--speed X"),
            x => panic!("unknown argument {x}"),
        }
        i += 2;
    }
    let l = TcpListener::bind((host.as_str(), port)).expect("bind");
    println!("PiLight virtual xTool D1 Pro on http://{host}:{port}  (speed ×{speed})");
    xtool::virtual_d1::serve(l, xtool::virtual_d1::new_state(430.0, 400.0), speed);
}
