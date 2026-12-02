//! xTool laser protocols.
//!
//! Implemented from public, capture-based documentation of the D1-series
//! local API (HTTP on port 8080) and xTool's published LightBurn profiles:
//!   upload  POST /cnc/data?filetype=1   multipart field "file" → /tmp.gcode
//!           (filetype=0 → /frame.gcode)
//!   run     GET  /read?file=/tmp.gcode
//!   control GET  /cnc/data?action=pause|resume|stop
//!   status  GET  /system?action=get_working_sta   {"working":"0|1|2"}
//!           GET  /progress                        {"progress","working","line"}
//!   g-code  GET  /cmd?cmd=<line>
//! Newer xTool firmware (F1, P2, M1, F2 …) uses an encrypted WebSocket
//! protocol that is not implemented here.

pub mod analyze;
pub mod capture;
pub mod http;
pub mod trace;
pub mod v2;
pub mod virtual_d1;

use std::time::Duration;

use http::{multipart, request, url_encode};
use serde_json::Value;

pub const DEFAULT_PORT: u16 = 8080;
pub const JOB_FILE: &str = "/tmp.gcode";
pub const FRAME_FILE: &str = "/frame.gcode";

#[derive(Clone, Debug, PartialEq)]
pub struct Status {
    /// 0 idle, 1 running (started remotely), 2 running (started by the machine's button)
    pub working: u8,
    pub progress: f64,
    pub line: u64,
    pub elapsed_ms: u64,
}

/// Client for D1 / D1 Pro / D1 Pro 2.0 over Wi-Fi.
#[derive(Clone)]
pub struct XtoolD {
    pub addr: String,
    pub timeout: Duration,
}

fn ok(body: &str) -> Result<Value, String> {
    let v: Value = serde_json::from_str(body.trim()).map_err(|_| format!("unexpected reply: {}", body.trim()))?;
    match v.get("result").and_then(|r| r.as_str()) {
        Some("ok") | None => Ok(v),
        Some(other) => Err(format!("machine replied \"{other}\"")),
    }
}

impl XtoolD {
    pub fn new(addr: &str) -> Self {
        let addr = if addr.contains(':') { addr.to_string() } else { format!("{addr}:{DEFAULT_PORT}") };
        Self { addr, timeout: Duration::from_secs(5) }
    }

    fn get(&self, path: &str) -> Result<Value, String> {
        let r = request(&self.addr, "GET", path, None, &[], self.timeout).map_err(|e| format!("{}: {e}", self.addr))?;
        if r.status != 200 {
            return Err(format!("HTTP {} for {path}", r.status));
        }
        ok(&r.body)
    }

    pub fn ping(&self) -> Result<(), String> {
        self.get("/ping").map(|_| ())
    }

    pub fn machine_type(&self) -> Result<String, String> {
        let v = self.get("/getmachinetype")?;
        Ok(v.get("type").and_then(|t| t.as_str()).unwrap_or("xTool").to_string())
    }

    /// Upload G-code. The machine answers "ok" even on failure, so callers
    /// should confirm with `run` (which fails if the file is missing).
    pub fn upload(&self, gcode: &str, frame: bool) -> Result<(), String> {
        let (ct, body) = multipart("file", if frame { "frame.gcode" } else { "tmp.gcode" }, gcode.as_bytes());
        let path = format!("/cnc/data?filetype={}", if frame { 0 } else { 1 });
        let r = request(&self.addr, "POST", &path, Some(&ct), &body, Duration::from_secs(60)).map_err(|e| format!("upload failed: {e}"))?;
        if r.status != 200 {
            return Err(format!("upload failed: HTTP {}", r.status));
        }
        ok(&r.body).map(|_| ())
    }

    pub fn run(&self, file: &str) -> Result<(), String> {
        self.get(&format!("/read?file={}", url_encode(file))).map(|_| ())
    }

    pub fn start_job(&self, gcode: &str) -> Result<(), String> {
        self.upload(gcode, false)?;
        self.run(JOB_FILE)
    }

    pub fn frame(&self, gcode: &str) -> Result<(), String> {
        self.upload(gcode, true)?;
        self.run(FRAME_FILE)
    }

    pub fn control(&self, action: &str) -> Result<(), String> {
        self.get(&format!("/cnc/data?action={action}")).map(|_| ())
    }

    pub fn cmd(&self, line: &str) -> Result<(), String> {
        self.get(&format!("/cmd?cmd={}", url_encode(line))).map(|_| ())
    }

    pub fn status(&self) -> Result<Status, String> {
        let w = self.get("/system?action=get_working_sta")?;
        let working = match w.get("working") {
            Some(Value::String(s)) => s.parse().unwrap_or(0),
            Some(Value::Number(n)) => n.as_u64().unwrap_or(0) as u8,
            _ => 0,
        };
        let p = self.get("/progress").unwrap_or(Value::Null);
        Ok(Status {
            working,
            progress: p.get("progress").and_then(|v| v.as_f64()).unwrap_or(0.0),
            line: p.get("line").and_then(|v| v.as_u64()).unwrap_or(0),
            elapsed_ms: p.get("working").and_then(|v| v.as_u64()).unwrap_or(0),
        })
    }
}
