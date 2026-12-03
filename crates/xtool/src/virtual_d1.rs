//! A virtual xTool D1 Pro: the D1-series local HTTP API in front of the
//! PiLight virtual GRBL laser, so the Wi-Fi workflow can be tested without
//! hardware. Jobs run in simulated real time (× `speed`).

use std::collections::HashMap;
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use grbl_sim::{Burn, Emulator};

use crate::http::{multipart_file, read_request, respond, Request};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Run {
    Idle,
    Working,
    Paused,
}

pub struct State {
    pub emu: Emulator,
    pub files: HashMap<String, String>,
    pub run: Run,
    pub total_lines: usize,
    pub acked: usize,
    pub started: Option<Instant>,
    pub burns: Vec<Burn>,
    pub log: Vec<String>,
}

pub type Shared = Arc<Mutex<State>>;

pub fn new_state(bed_w: f64, bed_h: f64) -> Shared {
    let mut emu = Emulator::new(bed_w, bed_h, 24000.0);
    emu.take_output();
    Arc::new(Mutex::new(State {
        emu,
        files: HashMap::new(),
        run: Run::Idle,
        total_lines: 0,
        acked: 0,
        started: None,
        burns: Vec::new(),
        log: Vec::new(),
    }))
}

/// Advance the simulation; call every few ms.
pub fn tick(st: &Shared, dt: f64) {
    let mut s = st.lock().unwrap();
    if s.run == Run::Working {
        s.emu.tick(dt);
        let out = s.emu.take_output();
        for l in out.lines() {
            let l = l.trim();
            if l == "ok" {
                s.acked += 1;
            } else if l.starts_with("error") || l.starts_with("ALARM") {
                s.acked += 1;
                let msg = format!("{l} at line {}", s.acked);
                s.log.push(msg);
            }
        }
        let b = s.emu.take_burns();
        s.burns.extend(b);
        if s.acked >= s.total_lines && !s.emu.is_busy() {
            s.run = Run::Idle;
        }
    }
}

fn start(s: &mut State, file: &str) -> bool {
    let Some(g) = s.files.get(file).cloned() else { return false };
    let lines: Vec<String> = g.lines().map(|l| l.split(';').next().unwrap().trim().to_string()).filter(|l| !l.is_empty()).collect();
    s.total_lines = lines.len();
    s.acked = 0;
    s.run = Run::Working;
    s.started = Some(Instant::now());
    let mut buf = String::with_capacity(g.len());
    for l in &lines {
        buf.push_str(l);
        buf.push('\n');
    }
    s.emu.feed(buf.as_bytes());
    true
}

pub fn handle(st: &Shared, req: &Request) -> (u16, String) {
    let ok = || (200, r#"{"result":"ok"}"#.to_string());
    let fail = || (200, r#"{"result":"fail"}"#.to_string());
    let mut s = st.lock().unwrap();
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/ping") => ok(),
        ("GET", "/getmachinetype") => (200, r#"{"result":"ok","type":"xTool D1Pro (PiLight virtual)"}"#.into()),
        ("POST", "/cnc/data") | ("POST", "/upload") => {
            let Some(data) = multipart_file(&req.content_type, &req.body) else { return ok() }; // real firmware says ok regardless
            let name = req.param("filename").map(String::from).unwrap_or_else(|| {
                if req.param("filetype") == Some("0") { "/frame.gcode".into() } else { "/tmp.gcode".into() }
            });
            s.files.insert(name, String::from_utf8_lossy(&data).into_owned());
            ok()
        }
        ("GET", "/read") => {
            if s.run != Run::Idle {
                return fail();
            }
            let f = req.param("file").unwrap_or("/tmp.gcode").to_string();
            if start(&mut s, &f) { ok() } else { fail() }
        }
        ("GET", "/cnc/data") => match req.param("action") {
            Some("pause") if s.run == Run::Working => {
                s.emu.feed(b"!");
                s.run = Run::Paused;
                ok()
            }
            Some("resume") if s.run == Run::Paused => {
                s.emu.feed(b"~");
                s.run = Run::Working;
                ok()
            }
            Some("stop") if s.run != Run::Idle => {
                s.emu.feed(&[0x18]);
                s.emu.feed(b"$X\n");
                s.emu.take_output();
                s.run = Run::Idle;
                ok()
            }
            _ => fail(),
        },
        ("GET", "/system") if req.param("action") == Some("get_working_sta") => {
            let w = if s.run == Run::Idle { "0" } else { "1" };
            (200, format!(r#"{{"result":"ok","working":"{w}"}}"#))
        }
        ("GET", "/progress") => {
            let pct = if s.total_lines > 0 { 100.0 * s.acked as f64 / s.total_lines as f64 } else { 0.0 };
            let ms = s.started.map(|t| t.elapsed().as_millis() as u64).unwrap_or(0);
            (200, format!(r#"{{"progress":{pct:.2},"working":{ms},"line":{}}}"#, s.acked))
        }
        ("GET", "/cmd") => {
            if let Some(c) = req.param("cmd") {
                s.emu.feed(format!("{c}\n").as_bytes());
                let out = s.emu.take_output();
                if out.contains("error") {
                    return (200, format!(r#"{{"result":"fail","reply":"{}"}}"#, out.trim()));
                }
            }
            ok()
        }
        ("GET", "/peripherystatus") => (200, r#"{"result":"ok","status":"normal","sdCard":1,"limitStopFlag":1,"tiltStopFlag":1,"movingStopFlag":1}"#.into()),
        _ => (404, r#"{"result":"fail","error":"not found"}"#.into()),
    }
}

/// Serve the API on `listener` forever, ticking the simulation at `speed`×.
pub fn serve(listener: TcpListener, st: Shared, speed: f64) {
    let ticker = st.clone();
    thread::spawn(move || {
        let mut last = Instant::now();
        loop {
            thread::sleep(Duration::from_millis(2));
            let now = Instant::now();
            tick(&ticker, now.duration_since(last).as_secs_f64() * speed);
            last = now;
        }
    });
    for conn in listener.incoming() {
        let Ok(mut sock) = conn else { continue };
        let st = st.clone();
        thread::spawn(move || {
            sock.set_read_timeout(Some(Duration::from_secs(10))).ok();
            if let Ok(req) = read_request(&mut sock) {
                let (code, body) = handle(&st, &req);
                let _ = respond(&mut sock, code, &body);
            }
        });
    }
}
