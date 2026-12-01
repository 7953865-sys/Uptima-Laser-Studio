//! Standalone virtual GRBL laser on a TCP port.
//!
//! Lets you test any GRBL sender (LightBurn's "GRBL" device over network,
//! UGS, CNCjs, PiLight itself…) without hardware:
//!
//!   virtual-laser --port 2323 --bed 400x400 --speed 1
//!
//! Listens on 127.0.0.1 only; pass `--host 0.0.0.0` to accept LAN clients.
//!
//! `--speed` is a simulation multiplier (10 = ten times faster than real).

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

use grbl_sim::Emulator;

struct Args {
    host: String,
    port: u16,
    bed: (f64, f64),
    speed: f64,
    max_rate: f64,
}

fn parse_args() -> Args {
    let mut a = Args { host: "127.0.0.1".into(), port: 2323, bed: (400.0, 400.0), speed: 1.0, max_rate: 6000.0 };
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < argv.len() {
        let v = argv.get(i + 1).cloned().unwrap_or_default();
        match argv[i].as_str() {
            "--host" => a.host = v.clone(),
            "--port" => a.port = v.parse().expect("--port N"),
            "--speed" => a.speed = v.parse().expect("--speed X"),
            "--max-rate" => a.max_rate = v.parse().expect("--max-rate mm/min"),
            "--bed" => {
                let (w, h) = v.split_once('x').expect("--bed WxH");
                a.bed = (w.parse().unwrap(), h.parse().unwrap());
            }
            "-h" | "--help" => {
                println!("virtual-laser [--host 127.0.0.1] [--port 2323] [--bed 400x400] [--speed 1] [--max-rate 6000]");
                std::process::exit(0);
            }
            other => panic!("unknown argument {other}"),
        }
        i += 2;
    }
    a
}

fn serve(mut sock: TcpStream, args: &Args) -> std::io::Result<()> {
    sock.set_nodelay(true)?;
    sock.set_read_timeout(Some(Duration::from_millis(2)))?;
    let mut emu = Emulator::new(args.bed.0, args.bed.1, args.max_rate);
    let mut buf = [0u8; 4096];
    let mut last = Instant::now();
    let mut burned_mm = 0.0f64;
    let mut last_log = Instant::now();
    loop {
        match sock.read(&mut buf) {
            Ok(0) => return Ok(()),
            Ok(n) => emu.feed(&buf[..n]),
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(e) => return Err(e),
        }
        let now = Instant::now();
        emu.tick(now.duration_since(last).as_secs_f64() * args.speed);
        last = now;
        for b in emu.take_burns() {
            burned_mm += (((b.x1 - b.x0).powi(2) + (b.y1 - b.y0).powi(2)) as f64).sqrt();
        }
        let out = emu.take_output();
        if !out.is_empty() {
            sock.write_all(out.as_bytes())?;
        }
        if last_log.elapsed() > Duration::from_secs(2) && emu.is_busy() {
            let s = emu.snapshot();
            println!(
                "  {:?} X{:.2} Y{:.2}  laser {}  burned {:.1} mm",
                s.state, s.mpos[0], s.mpos[1], if s.laser_on { "ON " } else { "off" }, burned_mm
            );
            last_log = Instant::now();
        }
    }
}

fn main() -> std::io::Result<()> {
    let args = parse_args();
    let listener = TcpListener::bind((args.host.as_str(), args.port))?;
    println!(
        "PiLight virtual GRBL laser listening on tcp://{}:{}  (bed {}×{} mm, speed ×{})",
        args.host, args.port, args.bed.0, args.bed.1, args.speed
    );
    for conn in listener.incoming() {
        let sock = conn?;
        let peer = sock.peer_addr().map(|a| a.to_string()).unwrap_or_default();
        println!("client connected: {peer}");
        if let Err(e) = serve(sock, &args) {
            println!("client error: {e}");
        }
        println!("client disconnected: {peer}");
    }
    Ok(())
}
