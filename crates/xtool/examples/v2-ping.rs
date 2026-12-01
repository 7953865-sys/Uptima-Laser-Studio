//! Harmless connectivity check: TLS-WebSocket connect to a V2 machine and ping.
//! Usage: cargo run -p xtool --example v2-ping -- <host>
use std::time::Instant;
fn main() {
    let host = std::env::args().nth(1).unwrap_or_else(|| "192.168.3.60".into());
    let t = Instant::now();
    match xtool::v2::XtoolV2::connect(&host) {
        Ok(mut c) => {
            println!("connected to {host} in {} ms", t.elapsed().as_millis());
            match c.ping() {
                Ok(()) => println!("PING OK — machine answered pong (Rust client, self-computed CRC header)"),
                Err(e) => println!("ping failed: {e}"),
            }
        }
        Err(e) => println!("connect failed: {e}"),
    }
}
