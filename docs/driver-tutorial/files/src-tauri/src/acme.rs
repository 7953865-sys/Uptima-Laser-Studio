//! Talking to an Acme Beam over Wi-Fi: one TCP connection to port 7755. Each request is a line of JSON, and so is each
//! answer. Only what the laser says and takes is here; what PiLight does with it is in `session/acme.rs`.

use std::io::{BufRead, BufReader, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use pilight_core::acme::Bounds;
use serde::Deserialize;
use serde_json::{json, Value};

pub const PORT: u16 = pilight_core::plugin::ACME_PORT;
/// Nothing waits on the laser longer than this, so Stop and Disconnect are always heard.
const TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Deserialize)]
pub struct Info {
    pub model: String,
    pub firmware: String,
    pub watts: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Report {
    /// "idle", "framing", "ready" (waiting for the button), "running", "paused" or "alarm"
    pub state: String,
    pub x: f64,
    pub y: f64,
    /// how far the job is and how long it takes in all, ms
    #[serde(default)]
    pub done_ms: u64,
    #[serde(default)]
    pub total_ms: u64,
}

pub struct Acme {
    link: BufReader<TcpStream>,
    pub host: String,
    /// an answer went missing, so whatever comes next on this connection may be the late answer to an older request
    broken: bool,
}

fn open(host: &str) -> Result<BufReader<TcpStream>, String> {
    let full = if host.contains(':') { host.to_string() } else { format!("{host}:{PORT}") };
    let to = full.to_socket_addrs().map_err(|e| e.to_string())?.next().ok_or("not an address")?;
    let sock = TcpStream::connect_timeout(&to, TIMEOUT).map_err(|e| e.to_string())?;
    sock.set_read_timeout(Some(TIMEOUT)).map_err(|e| e.to_string())?;
    sock.set_write_timeout(Some(TIMEOUT)).map_err(|e| e.to_string())?;
    Ok(BufReader::new(sock))
}

impl Acme {
    /// Open the connection. Nothing moves.
    pub fn connect(address: &str) -> Result<Acme, String> {
        let host = address.trim().to_string();
        Ok(Acme { link: open(&host)?, host, broken: false })
    }

    fn ask(&mut self, request: Value) -> Result<Value, String> {
        self.ask_with(request, &[])
    }

    /// Send a request, and the file that goes with it, and wait for the answer.
    fn ask_with(&mut self, request: Value, file: &[u8]) -> Result<Value, String> {
        if self.broken {
            self.link = open(&self.host)?;
        }
        self.broken = true; // until the answer is here
        let sock = self.link.get_mut();
        sock.write_all(format!("{request}\n").as_bytes()).and_then(|_| sock.write_all(file)).map_err(|e| e.to_string())?;
        let mut line = String::new();
        if self.link.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Err("the laser closed the connection".into());
        }
        let v: Value = serde_json::from_str(&line).map_err(|_| "the laser's answer made no sense".to_string())?;
        self.broken = false;
        if v["ok"] == true { Ok(v) } else { Err(v["error"].as_str().unwrap_or("the laser refused").to_string()) }
    }

    pub fn info(&mut self) -> Result<Info, String> {
        serde_json::from_value(self.ask(json!({ "cmd": "info" }))?).map_err(|e| e.to_string())
    }
    pub fn report(&mut self) -> Result<Report, String> {
        serde_json::from_value(self.ask(json!({ "cmd": "status" }))?).map_err(|e| e.to_string())
    }
    /// Trace a box with the red dot, beam off.
    pub fn frame(&mut self, b: &Bounds) -> Result<(), String> {
        self.ask(json!({ "cmd": "frame", "x0": b.x0, "y0": b.y0, "x1": b.x1, "y1": b.y1 })).map(|_| ())
    }
    /// Send a job file. The laser keeps it; nothing burns.
    pub fn upload(&mut self, file: &[u8]) -> Result<(), String> {
        self.ask_with(json!({ "cmd": "upload", "size": file.len() }), file).map(|_| ())
    }
    /// Get the uploaded job ready. It burns only when someone presses the laser's button.
    pub fn arm(&mut self) -> Result<(), String> {
        self.ask(json!({ "cmd": "arm" })).map(|_| ())
    }
    pub fn pause(&mut self) -> Result<(), String> {
        self.ask(json!({ "cmd": "pause" })).map(|_| ())
    }
    pub fn resume(&mut self) -> Result<(), String> {
        self.ask(json!({ "cmd": "resume" })).map(|_| ())
    }
    /// Beam off and drop the job or frame, whatever the laser is doing.
    pub fn stop(&mut self) -> Result<(), String> {
        self.ask(json!({ "cmd": "stop" })).map(|_| ())
    }
}

/// A pretend Acme Beam for the tests, and to try the driver in PiLight with no laser:
/// `cargo test -p pilight fake_acme_laser -- --ignored --nocapture`
#[cfg(test)]
pub mod fake {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    #[derive(Default)]
    pub struct State {
        pub state: String,
        pub file: Vec<u8>,
        /// every request's "cmd", in order
        pub asked: Vec<String>,
        since: Option<Instant>,
        done_ms: u64,
        pub job_ms: u64,
        /// do this command once, but hang up instead of answering
        pub hang_up_on: String,
    }
    pub type Shared = Arc<Mutex<State>>;

    impl State {
        fn set(&mut self, state: &str) {
            self.state = state.into();
            self.since = Some(Instant::now());
        }
        /// someone presses the laser's button
        pub fn press(&mut self) {
            if self.state == "ready" {
                self.done_ms = 0;
                self.set("running");
            }
        }
        /// let time pass: frames and jobs end by themselves
        fn tick(&mut self) {
            let t = self.since.map_or(0, |s| s.elapsed().as_millis() as u64);
            if self.state == "framing" && t > 300 || self.state == "running" && self.done_ms + t >= self.job_ms {
                self.set("idle");
            }
        }
        fn done(&self) -> u64 {
            let t = self.since.map_or(0, |s| s.elapsed().as_millis() as u64);
            self.done_ms + if self.state == "running" { t } else { 0 }
        }
        fn take(&mut self, cmd: &str) -> Value {
            self.tick();
            match (cmd, self.state.as_str()) {
                ("info", _) => return json!({ "ok": true, "model": "Beam 300", "firmware": "1.0", "watts": 10 }),
                ("status", _) => return json!({ "ok": true, "state": self.state, "x": 10, "y": 20, "done_ms": self.done(), "total_ms": self.job_ms }),
                ("stop", _) => self.set("idle"),
                ("frame", "idle") => self.set("framing"),
                ("upload", "idle") => {}
                ("arm", "idle") if !self.file.is_empty() => self.set("ready"),
                ("pause", "running") => {
                    self.done_ms = self.done();
                    self.set("paused");
                }
                ("resume", "paused") => self.set("running"),
                _ => return json!({ "ok": false, "error": format!("can't {cmd} while {}", self.state) }),
            }
            json!({ "ok": true })
        }
    }

    /// Start one on `at` ("127.0.0.1:0" for any free port). Its address, and its insides.
    pub fn start(at: &str, job_ms: u64) -> (String, Shared) {
        let listener = TcpListener::bind(at).unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let shared: Shared = Arc::new(Mutex::new(State { state: "idle".into(), job_ms, ..Default::default() }));
        let s = shared.clone();
        std::thread::spawn(move || {
            for sock in listener.incoming().flatten() {
                let s = s.clone();
                std::thread::spawn(move || {
                    let mut link = BufReader::new(sock);
                    let mut line = String::new();
                    while link.read_line(&mut line).is_ok_and(|n| n > 0) {
                        let Ok(v) = serde_json::from_str::<Value>(&line) else { break };
                        let cmd = v["cmd"].as_str().unwrap_or("").to_string();
                        let mut file = vec![0; v["size"].as_u64().unwrap_or(0) as usize];
                        if link.read_exact(&mut file).is_err() {
                            break;
                        }
                        let mut st = s.lock().unwrap();
                        if cmd != "status" {
                            st.asked.push(cmd.clone());
                        }
                        let answer = st.take(&cmd);
                        if cmd == "upload" && answer["ok"] == true {
                            st.file = file;
                        }
                        if cmd == st.hang_up_on {
                            st.hang_up_on.clear();
                            break;
                        }
                        drop(st);
                        if link.get_mut().write_all(format!("{answer}\n").as_bytes()).is_err() {
                            break;
                        }
                        line.clear();
                    }
                });
            }
        });
        (address, shared)
    }

    #[test]
    #[ignore = "runs until you press Ctrl-C"]
    fn fake_acme_laser() {
        let (address, s) = start(&format!("127.0.0.1:{PORT}"), 10_000);
        println!("A pretend Acme Beam 300 at {address}. Connect PiLight to 127.0.0.1. Ctrl-C ends it.");
        let mut was = String::new();
        loop {
            std::thread::sleep(Duration::from_millis(200));
            let mut st = s.lock().unwrap();
            st.tick();
            if st.state != was {
                was = st.state.clone();
                println!("{was} ({} bytes of job)", st.file.len());
            }
            // it presses its own button, three seconds after a job is ready
            if st.state == "ready" && st.since.is_some_and(|t| t.elapsed() > Duration::from_secs(3)) {
                println!("(button pressed)");
                st.press();
            }
        }
    }
}
