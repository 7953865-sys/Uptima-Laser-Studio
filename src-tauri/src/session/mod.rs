//! Machine session: owns a Link on a worker thread and speaks a controller
//! protocol. `Cmd` is protocol-neutral so other controller families (xTool,
//! Ruida, BJJCZ) can implement their own session loop behind the same API.

use std::collections::VecDeque;
use std::sync::mpsc::{Receiver, TryRecvError};
use std::time::{Duration, Instant};

use serde::Serialize;
use pilight_core::Machine;
use tauri::{AppHandle, Emitter, Manager};

use crate::link::Link;

mod grbl;

/// Each connection gets a number; its session thread knows it. "laser-closed" carries it, so the UI can
/// ignore an old connection closing after a new one is already up (the ComMarker Omni connects in ~10 ms,
/// and the old one's "closed" then arrived after the new "connected": the UI showed disconnected, 2026-12-04).
pub static SESSION_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
thread_local! {
    pub static THIS_SESSION: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// Tell the UI this thread's connection has closed.
pub fn closed(app: &AppHandle) {
    let _ = app.emit("laser-closed", THIS_SESSION.with(|g| g.get()));
}
mod xtool_d;
mod xtool_v2;

pub use grbl::run_grbl;
pub use xtool_d::run_xtool_http;
pub use xtool_v2::run_xtool_v2;
pub(crate) use xtool_v2::{load_pairing, save_pairing};

pub enum Cmd {
    Line(String),
    Realtime(u8),
    Job(Vec<String>),
    /// trace the job outline (laser off); GRBL treats it as a job
    Frame(Vec<String>),
    /// an xTool V2 job: planned job, machine, material height (mm) and the task
    /// id the machine files it under. The session builds the `PROCESSING.zip`
    /// because the focus height needs the machine's own calibration.
    JobV2(Box<pilight_core::plan::Job>, Box<Machine>, f64, String),
    /// xTool V2: trace this closed path (design mm) with the red dot; machine, material height
    FrameV2(Vec<(f64, f64)>, Box<Machine>, f64),
    /// measure the material (or focus) at this beam position (machine mm), the way the laser's capabilities say
    Measure { x: f64, y: f64, bed_w: f64, bed_h: f64, how: MeasureHow },
    /// xTool V2: take a photo with a machine camera ("far" = workspace), material height (mm)
    CameraSnap(String, f64),
    /// the user answered PiLight's prompt on the laser ("the lid is open")
    PromptOk,
    /// xTool V2: move the head (laser off) so the beam is over this point (machine mm,
    /// bed size for limits), then take a close-up with the head camera
    LookAt { x: f64, y: f64, bed_w: f64, bed_h: f64 },
    /// xTool V2: red-dot survey — put the dot at each design point (mm) and
    /// look for it near the expected image position (px): (x, y, img_x, img_y)
    LearnCamera(Box<Machine>, Vec<(f64, f64, f64, f64)>),
    Stop,
    Disconnect,
}

/// How a laser measures the material, as its capabilities say (`capsFor(m).measure` in src/lib/caps.ts,
/// docs/PLUGINS.md §4.7), with the value that way needs. The result is an `xtool-height` event.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MeasureHow {
    /// the red dot at a point (X1): how far the empty bed's dot level is above its focus level (the device's
    /// camera data)
    AtPoint {
        #[serde(rename = "bedBelowFocus")]
        bed_below_focus: f64,
    },
    /// its own auto-focus at the field's center (F-series): the lift position it reports on the bare bed, mm
    Center {
        #[serde(rename = "bedZ")]
        bed_z: f64,
    },
    /// its distance sensor, with the bed raised to focus (P-series)
    BedLift,
    /// the head's sensor finds the focus (BSL galvo cards)
    Sensor,
}

#[derive(Clone, Serialize)]
pub struct ConsoleMsg {
    pub dir: &'static str,
    pub text: String,
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub state: String,
    pub x: f64,
    pub y: f64,
    pub mx: f64,
    pub my: f64,
    /// third axis (Z, or A on a rotary)
    pub mz: f64,
    pub feed: f64,
    pub s: f64,
    /// false when the controller doesn't report a head position (xTool Wi-Fi)
    pub has_pos: bool,
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub running: bool,
    /// `acked`/`total` is the share of the estimated running time (lasers that
    /// don't report progress, like the xTool X1), not lines
    pub by_time: bool,
    /// the job's estimated running time, seconds (0 = the app uses its own)
    pub estimate_s: f64,
    pub sent: usize,
    pub acked: usize,
    pub total: usize,
    pub errors: usize,
    pub elapsed_s: f64,
}

/// How lines are streamed.
#[derive(Clone, Copy)]
pub struct Flow {
    /// bytes allowed in the controller's receive buffer (0 = one line at a time)
    pub rx_limit: usize,
    /// send GRBL `?` status polls
    pub poll_status: bool,
    /// stop the job if a line is not acknowledged within this time
    pub ok_timeout: Option<Duration>,
}

impl Flow {
    /// GRBL character counting: GRBL's receive buffer is 128 bytes, keep one spare.
    pub fn grbl() -> Self {
        Flow { rx_limit: 127, poll_status: true, ok_timeout: None }
    }
    /// Unknown firmware (xTool over USB): one line at a time, no `?` polls,
    /// and stop safely if the machine stops answering.
    pub fn careful() -> Self {
        Flow { rx_limit: 0, poll_status: false, ok_timeout: Some(Duration::from_secs(3)) }
    }
}

/// Sent to the UI after a red-dot measurement.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeightMsg {
    /// material height in mm (None on failure)
    pub height: Option<f64>,
    pub ok: bool,
}

/// Turn an xTool F2 Ultra report into the X1-shaped events the session already handles:
/// `/work/mode` modes become the X1's state modes and process actions (ready, start, pause,
/// resume, finish, cancel; `P_WORK_DONE` is a finished job). Other F2 Ultra reports are ignored for now.
/// Tell the UI a job file is going to the laser ("sending", with its size) and when that's over
/// ("done" / "failed"): it shows "Sending the job to the laser…" and holds Start meanwhile, so
/// nobody presses Start again thinking nothing happened (the user, 2026-12-02).
fn upload_event(app: &AppHandle, state: &str, bytes: usize) {
    let _ = app.emit("laser-upload", serde_json::json!({ "state": state, "kb": (bytes as f64 / 1024.0 * 10.0).round() / 10.0 }));
}

fn strip(l: &str) -> String {
    let l = match l.find(';') {
        Some(i) => &l[..i],
        None => l,
    };
    l.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::MeasureHow;

    #[test]
    fn reads_the_measure_requests_the_app_sends() {
        // as `measureHow` in src/lib/caps.ts writes them
        let r = |j: &str| serde_json::from_str::<MeasureHow>(j).unwrap();
        assert!(matches!(r(r#"{"kind":"atPoint","bedBelowFocus":1.25}"#), MeasureHow::AtPoint { bed_below_focus } if bed_below_focus == 1.25));
        assert!(matches!(r(r#"{"kind":"center","bedZ":7.62}"#), MeasureHow::Center { bed_z } if bed_z == 7.62));
        assert!(matches!(r(r#"{"kind":"bedLift"}"#), MeasureHow::BedLift));
        assert!(matches!(r(r#"{"kind":"sensor"}"#), MeasureHow::Sensor));
        assert!(serde_json::from_str::<MeasureHow>(r#"{"kind":"guess"}"#).is_err());
    }
}
