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
    /// xTool V2: measure the material height with the red dot at this beam
    /// position (machine mm)
    /// (`bed_below_focus` comes from the model's catalogue profile)
    Measure { x: f64, y: f64, bed_w: f64, bed_h: f64, bed_below_focus: f64 },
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

pub fn run_grbl(app: AppHandle, mut link: Box<dyn Link>, machine: Machine, rx: Receiver<Cmd>, flow: Flow) {
    let console = |dir: &'static str, text: String| {
        let _ = app.emit("laser-console", ConsoleMsg { dir, text });
    };
    console("info", format!("Connected via {}", link.describe()));

    let mut manual: VecDeque<String> = VecDeque::new();
    let mut job: Vec<String> = Vec::new();
    let mut job_idx = 0usize;
    let mut inflight: VecDeque<(usize, bool, Instant)> = VecDeque::new();
    let mut prog = Progress::default();
    let mut job_started = Instant::now();
    let mut linebuf: Vec<u8> = Vec::new();
    let mut buf = [0u8; 8192];
    let mut last_poll = Instant::now();
    let mut last_prog = Instant::now();
    let mut unlock_after_reset = false;
    let mut idle_seen_after_job = 0u32;

    'main: loop {
        // ---- commands from the UI
        loop {
            match rx.try_recv() {
                Ok(Cmd::Line(l)) => manual.push_back(l),
                Ok(Cmd::JobV2(..)) | Ok(Cmd::FrameV2(..)) | Ok(Cmd::Measure { .. }) | Ok(Cmd::CameraSnap(..)) | Ok(Cmd::LookAt { .. }) | Ok(Cmd::LearnCamera(..)) | Ok(Cmd::PromptOk) => {} // xTool-V2 only
                Ok(Cmd::Realtime(b)) => {
                    let _ = link.write_all(&[b]);
                }
                Ok(cmd @ Cmd::Job(_)) | Ok(cmd @ Cmd::Frame(_)) => {
                    let (lines, framing) = match cmd {
                        Cmd::Job(l) => (l, false),
                        Cmd::Frame(l) => (l, true),
                        _ => unreachable!(),
                    };
                    job = lines
                        .into_iter()
                        .map(|l| strip(&l))
                        .filter(|l| !l.is_empty())
                        .collect();
                    job_idx = 0;
                    prog = Progress { running: true, total: job.len(), ..Default::default() };
                    job_started = Instant::now();
                    idle_seen_after_job = 0;
                    console("info", format!("{}: {} lines", if framing { "Framing" } else { "Job started" }, job.len()));
                }
                Ok(Cmd::Stop) => {
                    let _ = link.write_all(&[0x18]);
                    job.clear();
                    job_idx = 0;
                    manual.clear();
                    inflight.clear();
                    if prog.running {
                        prog.running = false;
                        let _ = app.emit("laser-progress", prog.clone());
                    }
                    unlock_after_reset = true;
                    console("info", "Stopped (soft reset).".into());
                }
                Ok(Cmd::Disconnect) | Err(TryRecvError::Disconnected) => break 'main,
                Err(TryRecvError::Empty) => break,
            }
        }

        // ---- send (character-counting flow control)
        let used = |q: &VecDeque<(usize, bool, Instant)>| q.iter().map(|x| x.0).sum::<usize>();
        while let Some(l) = manual.front() {
            if used(&inflight) + l.len() + 1 > flow.rx_limit && !inflight.is_empty() {
                break;
            }
            let l = manual.pop_front().unwrap();
            if link.write_all(format!("{l}\n").as_bytes()).is_err() {
                break 'main;
            }
            console("tx", l.clone());
            inflight.push_back((l.len() + 1, false, Instant::now()));
        }
        while prog.running && job_idx < job.len() {
            let l = &job[job_idx];
            if used(&inflight) + l.len() + 1 > flow.rx_limit && !inflight.is_empty() {
                break;
            }
            if link.write_all(format!("{l}\n").as_bytes()).is_err() {
                break 'main;
            }
            inflight.push_back((l.len() + 1, true, Instant::now()));
            job_idx += 1;
            prog.sent = job_idx;
        }

        // ---- status polling
        if flow.poll_status && last_poll.elapsed() > Duration::from_millis(150) {
            if link.write_all(b"?").is_err() {
                break 'main;
            }
            last_poll = Instant::now();
        }

        // ---- receive
        match link.read(&mut buf) {
            Ok(n) => linebuf.extend_from_slice(&buf[..n]),
            Err(e) => {
                console("error", format!("Connection lost: {e}"));
                break 'main;
            }
        }
        while let Some(pos) = linebuf.iter().position(|&b| b == b'\n') {
            let raw: Vec<u8> = linebuf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&raw).trim().to_string();
            if line.is_empty() {
                continue;
            }
            if line == "ok" || line.starts_with("error") {
                if let Some((_, is_job, _)) = inflight.pop_front() {
                    if is_job {
                        prog.acked += 1;
                    }
                }
                if line.starts_with("error") {
                    prog.errors += 1;
                    let at = if prog.running { format!(" (job line {})", prog.acked) } else { String::new() };
                    console("error", format!("{}{at} — {}", line, grbl_error(&line)));
                }
            } else if line.starts_with('<') {
                if let Some(st) = parse_status(&line, &machine) {
                    if prog.running && prog.acked >= prog.total && st.state == "Idle" {
                        idle_seen_after_job += 1;
                    }
                    let _ = app.emit("laser-status", st);
                }
            } else if line.starts_with("ALARM") {
                console("error", format!("{line} — {}", grbl_alarm(&line)));
                if prog.running {
                    job.clear();
                    inflight.clear();
                    prog.running = false;
                    let _ = app.emit("laser-progress", prog.clone());
                }
            } else {
                if line.starts_with("Grbl") && unlock_after_reset {
                    unlock_after_reset = false;
                    manual.push_back("$X".into());
                }
                console("rx", line);
            }
        }

        // ---- unanswered lines: stop rather than guess
        if let (Some(limit), Some(front)) = (flow.ok_timeout, inflight.front()) {
            if front.2.elapsed() > limit {
                let in_job = front.1;
                inflight.clear();
                if in_job && prog.running {
                    job.clear();
                    prog.running = false;
                    let _ = app.emit("laser-progress", prog.clone());
                    console(
                        "error",
                        format!(
                            "No reply from the machine for {:.0} s after line {} — job stopped for safety. This machine may not acknowledge G-code over USB; try Wi-Fi, and please keep this console log.",
                            limit.as_secs_f64(),
                            prog.sent
                        ),
                    );
                } else {
                    console("error", "No reply from the machine to that command.".into());
                }
            }
        }

        // ---- progress / completion (without status polls: finished when all lines are acknowledged)
        if prog.running && !flow.poll_status && job_idx >= job.len() && inflight.is_empty() {
            idle_seen_after_job = 2;
        }
        if prog.running && idle_seen_after_job >= 2 {
            prog.running = false;
            prog.elapsed_s = job_started.elapsed().as_secs_f64();
            console("info", format!("Job complete in {:.1} s ({} errors)", prog.elapsed_s, prog.errors));
            let _ = app.emit("laser-progress", prog.clone());
        }
        if prog.running && last_prog.elapsed() > Duration::from_millis(120) {
            prog.elapsed_s = job_started.elapsed().as_secs_f64();
            let _ = app.emit("laser-progress", prog.clone());
            last_prog = Instant::now();
        }
    }
    let _ = app.emit("laser-closed", ());
    console("info", "Disconnected.".into());
}

/// Pairing tokens per laser address, so the machine's button only has to be
/// pressed once (app data folder, `xtool-pairing.json`).
fn pairing_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("xtool-pairing.json"))
}

/// Saved by laser (its id), so the same token serves Wi-Fi and USB; tokens saved before that
/// were kept by IP address and are still found that way.
fn load_pairing(app: &AppHandle, key: &str, host: &str) -> String {
    let all = pairing_file(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .unwrap_or_default();
    [key, host].iter().find_map(|k| all.get(*k).and_then(|t| t.as_str()).filter(|t| !t.is_empty()).map(str::to_string)).unwrap_or_default()
}

fn save_pairing(app: &AppHandle, host: &str, token: &str) {
    let Some(path) = pairing_file(app) else { return };
    let mut all = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}));
    all[host] = serde_json::json!(token);
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&path, serde_json::to_string_pretty(&all).unwrap_or_default());
}

/// Sent to the UI after a camera photo: the saved JPEG and the bright blobs
/// (candidate bed markers) found in it, or why it failed.
#[derive(Clone, Serialize)]
pub struct PhotoMsg {
    /// which camera: "far" (lid) or "near" (on the head)
    pub camera: String,
    pub path: Option<String>,
    pub error: Option<String>,
    pub blobs: Vec<pilight_core::xcam::Blob>,
}

/// One red-dot survey point: where the dot was on the bed (design mm) and
/// where the camera saw it (image px).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DotSeen {
    pub bed_x: f64,
    pub bed_y: f64,
    pub img_x: f64,
    pub img_y: f64,
}

/// Sent to the UI after a red-dot survey. `bed_v`: how far the bed was raised
/// (V, mm) while the dot was photographed.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LearnMsg {
    pub dots: Vec<DotSeen>,
    pub error: Option<String>,
    pub bed_v: f64,
}

/// Take a photo, save it in app data, find the marker blobs.
fn v2_photo(app: &AppHandle, client: &mut xtool::v2::XtoolV2, camera: &str, home: bool) -> PhotoMsg {
    let fail = |e: String| PhotoMsg { camera: camera.to_string(), path: None, error: Some(e), blobs: vec![] };
    let jpg = match client.snap_photo_opts(camera, home) {
        Ok(j) => j,
        Err(e) => return fail(format!("Photo failed: {e}")),
    };
    // the head camera is mounted a quarter turn round; save it front-down
    let jpg = if camera == "near" {
        match pilight_core::xcam::upright_near(&jpg) {
            Ok(j) => j,
            Err(e) => return fail(format!("Photo failed: {e}")),
        }
    } else {
        jpg
    };
    let Some(path) = app.path().app_data_dir().ok().map(|d| d.join(format!("xtool-camera-{camera}.jpg"))) else {
        return fail("No app data folder for the photo.".into());
    };
    if let Err(e) = std::fs::write(&path, &jpg) {
        return fail(format!("Could not save the photo: {e}"));
    }
    // bed targets are only looked for in the lid camera's photos
    let blobs = if camera == "far" {
        pilight_core::xcam::decode(&jpg).map(|img| pilight_core::xcam::bright_blobs(&img)).unwrap_or_default()
    } else {
        vec![]
    };
    PhotoMsg { camera: camera.to_string(), path: Some(path.to_string_lossy().into_owned()), error: None, blobs }
}

/// The red-dot survey: for each design point, put the dot there, photograph
/// it on and off (no homing), and find it by the difference.
fn v2_survey(
    client: &mut xtool::v2::XtoolV2,
    machine: &Machine,
    points: &[(f64, f64, f64, f64)],
    bed_v: f64,
    console: &impl Fn(&'static str, String),
) -> Result<Vec<DotSeen>, String> {
    let (ox, oy) = client.red_dot_offset()?;
    // Bed lowered (V = bed_v, normally 0), like the photos. A raised-bed survey was
    // tried: converting the nearer dots back to bed level magnified small camera-
    // model errors (5–6 mm off), so the dots are read where the photos are taken.
    client.move_v(bed_v)?;
    v2_survey_points(client, machine, points, ox, oy, console)
}

fn v2_survey_points(
    client: &mut xtool::v2::XtoolV2,
    machine: &Machine,
    points: &[(f64, f64, f64, f64)],
    ox: f64,
    oy: f64,
    console: &impl Fn(&'static str, String),
) -> Result<Vec<DotSeen>, String> {
    let mut seen = Vec::new();
    for (i, &(dx, dy, ex, ey)) in points.iter().enumerate() {
        let (mx, my) = machine.to_machine(dx, dy);
        // the dot sits BEHIND and LEFT of the beam by the offset (checked by eye on the
        // user's X1: dot = beam − offset), so the beam goes to dot + offset
        let (bx, by) = (mx + ox, my + oy);
        if bx < 0.0 || by < 0.0 || bx > machine.bed_w || by > machine.bed_h {
            continue;
        }
        console("info", format!("Camera calibration: spot {} of {}…", i + 1, points.len()));
        client.red_dot(true)?;
        let on = client.move_xy(bx, by).and_then(|_| client.snap_photo_opts("far", false));
        client.red_dot(false)?;
        let off = client.snap_photo_opts("far", false)?;
        let (on, off) = (pilight_core::xcam::decode(&on?)?, pilight_core::xcam::decode(&off)?);
        // only near where the camera model expects it: elsewhere the head hides it
        match pilight_core::xcam::find_dot_near(&on, &off, Some((ex, ey, 120.0))) {
            Some((ix, iy, _)) => seen.push(DotSeen { bed_x: dx, bed_y: dy, img_x: ix, img_y: iy }),
            None => console("info", format!("Couldn't see the red dot at spot {} — skipping it.", i + 1)),
        }
    }
    Ok(seen)
}

/// Sent to the UI after a red-dot measurement.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeightMsg {
    /// material height in mm (None on failure)
    pub height: Option<f64>,
    pub ok: bool,
}

enum Paired {
    Yes,
    No,
    /// the user disconnected while we were waiting for the button
    Quit,
}

/// Pair with the machine: instant with a saved token, otherwise one button press.
fn v2_pair(app: &AppHandle, client: &mut xtool::v2::XtoolV2, host: &str, key: &str, rx: &Receiver<Cmd>) -> Paired {
    let console = |dir: &'static str, text: String| {
        let _ = app.emit("laser-console", ConsoleMsg { dir, text });
    };
    // the UI shows a prompt while the laser waits for the user (people don't watch the Console)
    let pairing = |state: &'static str, text: String| {
        let _ = app.emit("laser-pairing", serde_json::json!({ "state": state, "text": text, "seconds": 120 }));
    };
    let saved = load_pairing(app, key, host);
    let quit = std::cell::Cell::new(false);
    let result = client.pair(
        &saved,
        Duration::from_secs(120),
        |m| {
            console("info", format!("{m} (waiting up to 2 minutes)"));
            pairing("waiting", m.to_string());
        },
        || loop {
            match rx.try_recv() {
                Ok(Cmd::Disconnect) | Err(TryRecvError::Disconnected) => {
                    quit.set(true);
                    return true;
                }
                Ok(_) => continue, // other commands wait until we're paired
                Err(TryRecvError::Empty) => return false,
            }
        },
    );
    match result {
        Ok(token) => {
            if !token.is_empty() {
                save_pairing(app, key, &token);
            }
            console("info", "Paired ✓".into());
            pairing("done", String::new());
            Paired::Yes
        }
        Err(_) if quit.get() => {
            pairing("done", String::new());
            Paired::Quit
        }
        Err(e) => {
            pairing("failed", e.clone());
            console("error", format!("Pairing failed: {e}"));
            Paired::No
        }
    }
}

/// Read the machine's CO2 focus calibration (V that focuses on the empty bed).
fn v2_bed_focus(client: &mut xtool::v2::XtoolV2, console: &impl Fn(&'static str, String)) -> Option<f64> {
    match client.co2_bed_focus_v() {
        Ok(v) => {
            console("info", format!("Focus calibration read (bed focus V {v:.2})."));
            Some(v)
        }
        Err(e) => {
            console(
                "error",
                format!(
                    "Couldn't read the laser's focus calibration ({e}); using {} for the bed.",
                    pilight_core::xtool_v2::DEFAULT_BED_FOCUS_V
                ),
            );
            None
        }
    }
}

/// xTool "V2" machines (X1, M2, F2 … — the encrypted WebSocket protocol) over
/// the network. Clean-room client in `crates/xtool/src/v2.rs`. Pairs on
/// connect (one button press the first time), keeps the link alive, and
/// uploads job files on Start; the machine runs them on its own button.
pub fn run_xtool_v2(app: AppHandle, mut client: xtool::v2::XtoolV2, host: String, pair_key: String, rx: Receiver<Cmd>) {
    let console = |dir: &'static str, text: String| {
        let _ = app.emit("laser-console", ConsoleMsg { dir, text });
    };
    match client.ping() {
        Ok(()) => console("info", format!("Connected to the xTool at {host}. Pairing…")),
        Err(e) => {
            console("error", format!("Reached {host} but it did not answer a ping: {e}"));
            let _ = app.emit("laser-closed", ());
            return;
        }
    }
    let _ = app.emit("laser-status", Status { state: "Idle".into(), has_pos: false, ..Default::default() });
    if let Paired::Quit = v2_pair(&app, &mut client, &host, &pair_key, &rx) {
        let _ = app.emit("laser-closed", ());
        console("info", "Disconnected.".into());
        return;
    }
    // xTool F2 Ultra and kin (the P3 too) speak a different request set from the X1 (same framing and pairing);
    // the Console doesn't name it: people care that it connected, not which xTool dialect it speaks
    let gs = client.is_gs();
    if gs {
        console("info", "Connected ✓".into());
    }
    // the model, as the laser names it: the P3's camera is in its lid and needs the lid open
    let model_type = if gs { client.gs_machine_type().unwrap_or_default() } else { String::new() };
    let lid_camera = model_type.eq_ignore_ascii_case("P3");
    // xTool's P-series CO2 gantries (P2, P2S, P3) take a packed G-code job, not the F2 Ultra's .xf
    let p_series = matches!(model_type.to_ascii_uppercase().as_str(), "P2" | "P2S" | "P3");
    if !model_type.is_empty() {
        let _ = app.emit("laser-model", model_type.clone());
    }
    // the lid camera's position, from the laser's motion-sensor events (None until it says)
    let mut cam_lid: Option<bool> = None;
    let mut gs_prev = String::new();
    // the F2 Ultra's factory camera grid, fetched with the first photo
    let mut gs_grid: Option<(usize, Vec<(f64, f64)>)> = None;
    let mut gs_stop_sent = false;
    // what the F2 Ultra is already doing (a frame left looping, a job armed or running)
    let gs_busy_at_connect = if gs { client.gs_cur_mode() } else { None };
    // the X1's CO2 focus calibration: fetched when first needed (gantry jobs, frames, Measure,
    // camera calibration), not at connect — galvo lasers like the F2 Ultra don't have the file
    let mut bed_focus_v: Option<f64> = None;
    let mut last_ping = Instant::now();
    let mut last_heard = Instant::now();
    let mut mode = String::new();
    let mut lid_open = false;
    // after an upload: the time we started waiting for the machine's "ready"
    let mut awaiting_ready: Option<Instant> = None;
    // progress: the X1 only says start / pause / finish, so PiLight times the job
    // against its own estimate (seconds) from the last upload
    let mut est_s = 0.0_f64;
    let mut run_start: Option<Instant> = None;
    let mut paused_at: Option<Instant> = None;
    let mut paused_for = Duration::ZERO;
    let mut last_prog = Instant::now();
    // the previous process event (the X1 repeats `cancel`)
    let mut last_action = String::new();
    // a red-dot frame is armed or running (its start/finish aren't a job's)
    let mut framing = false;
    if let Some((m, sub, desc)) = &gs_busy_at_connect {
        if m == "Work" {
            framing = desc == "frame";
            gs_prev = if sub == "working" { "P_WORKING".into() } else { "P_WORK".into() };
            mode = if sub == "working" { "WorkPlay".into() } else { "WorkReady".into() };
            console("info", if framing { "The laser is still tracing a frame — press Stop to end it." } else { "The laser has a job armed or running." }.into());
        }
    }
    let emit_prog = |app: &AppHandle, running: bool, done: bool, start: Option<Instant>, paused_for: Duration, paused_at: Option<Instant>, est_s: f64| {
        let elapsed = start.map(|t| t.elapsed().saturating_sub(paused_for + paused_at.map(|p| p.elapsed()).unwrap_or_default())).unwrap_or_default();
        let share = if done { 1.0 } else { (elapsed.as_secs_f64() / est_s.max(1.0)).min(0.99) };
        let acked = (share * 1000.0).round() as usize;
        let _ = app.emit("laser-progress", Progress { running, by_time: true, estimate_s: est_s, sent: acked, acked, total: 1000, errors: 0, elapsed_s: elapsed.as_secs_f64() });
    };
    'main: loop {
        loop {
            match rx.try_recv() {
                Ok(Cmd::JobV2(job, machine, thickness, task_id)) => {
                    if mode == "WorkPause" || mode == "WorkPlay" {
                        console("error", "The laser is still busy with a job (running or paused). Finish or cancel it on the machine first.".into());
                        continue;
                    }
                    if gs {
                        // F2 Ultra: a `.xf` job, armed for the machine's button
                        est_s = pilight_core::xtool_v2::estimate_seconds(&job, &machine);
                        framing = false;
                        let tid36 = &task_id[..task_id.len().min(36)];
                        let sent = if p_series {
                            // P3 (and P2 / P2S): one packed G-code file, not the F2 Ultra's .xf
                            pilight_core::xtool_p3::build_bgcode(&job, &machine, thickness).and_then(|b| {
                                console("info", format!("Uploading job ({:.1} KB)…", b.len() as f64 / 1024.0));
                                upload_event(&app, "sending", b.len());
                                client.p3_send_job(&b, tid36, est_s.round() as i64)
                            })
                        } else {
                            pilight_core::xtool_gs::build_xf(&job, &machine).and_then(|xf| {
                                console("info", format!("Uploading job ({:.1} KB)…", xf.len() as f64 / 1024.0));
                                upload_event(&app, "sending", xf.len());
                                client.gs_send_job(&xf, tid36)
                            })
                        };
                        upload_event(&app, if sent.is_ok() { "done" } else { "failed" }, 0);
                        match sent {
                            Ok(()) => {
                                // the F2 Ultra reports "armed" just before it answers the upload, so the
                                // report can be missed: ask it directly
                                match client.gs_cur_mode() {
                                    Some((m, sub, _)) if m == "Work" && sub == "workReady" => {
                                        gs_prev = "P_WORK".into();
                                        mode = "WorkReady".into();
                                        awaiting_ready = None;
                                        console("info", "Ready ✓ — press the button on the laser to start.".into());
                                    }
                                    _ => {
                                        console("info", "Job uploaded — waiting for the laser to accept it…".into());
                                        awaiting_ready = Some(Instant::now());
                                    }
                                }
                            }
                            Err(e) => console("error", format!("Could not send the job: {e}")),
                        }
                        let _ = thickness;
                        last_heard = Instant::now();
                        continue;
                    }
                    let paired = client.is_paired()
                        || match v2_pair(&app, &mut client, &host, &pair_key, &rx) {
                            Paired::Yes => true,
                            Paired::No => false,
                            Paired::Quit => break 'main,
                        };
                    if !paired {
                        continue;
                    }
                    if bed_focus_v.is_none() && machine.motion == pilight_core::machine::Motion::Gantry {
                        bed_focus_v = v2_bed_focus(&mut client, &console);
                    }
                    let focus = pilight_core::xtool_v2::Focus {
                        bed_v: bed_focus_v.unwrap_or(pilight_core::xtool_v2::DEFAULT_BED_FOCUS_V),
                        thickness,
                    };
                    est_s = pilight_core::xtool_v2::estimate_seconds(&job, &machine);
                    framing = false;
                    let zip = match pilight_core::xtool_v2::build_job_zip(&job, &machine, focus) {
                        Ok(z) => z,
                        Err(e) => {
                            console("error", e);
                            continue;
                        }
                    };
                    console(
                        "info",
                        format!("Uploading job ({:.1} KB, material height {:.1} mm)…", zip.len() as f64 / 1024.0, thickness),
                    );
                    upload_event(&app, "sending", zip.len());
                    let sent = client.send_job(&zip, &task_id);
                    upload_event(&app, if sent.is_ok() { "done" } else { "failed" }, 0);
                    match sent {
                        Ok(()) => {
                            console("info", "Job uploaded — waiting for the laser to accept it…".into());
                            awaiting_ready = Some(Instant::now());
                        }
                        Err(e) => console("error", format!("Could not send the job: {e}")),
                    }
                    last_heard = Instant::now();
                }
                Ok(Cmd::Measure { x, y, bed_w, .. }) if gs && p_series => {
                    // P-series (P3): as xTool Studio measures (2026-12-02 recording): IR distance at the
                    // spot, move the head aside, raise the bed to 1.5 mm short of focus, read again
                    use pilight_core::xtool_p3 as p3;
                    if mode == "WorkPause" || mode == "WorkPlay" {
                        console("error", "The laser is busy with a job; measure when it's idle.".into());
                        let _ = app.emit("xtool-height", HeightMsg { height: None, ok: false });
                        continue;
                    }
                    console("info", "Measuring the material (the head and the bed move, the laser stays off)…".into());
                    let aside = (610.0_f64).min(bed_w * 2.0 / 3.0);
                    let mut measure = || -> Result<f64, String> {
                        let (_, _, v0) = client.p3_coord()?;
                        client.p3_ir(true)?;
                        client.p3_head_to(x, y)?;
                        let d1 = client.p3_distance()?;
                        let target = p3::focus_lift(v0, d1);
                        if target > p3::BED_FOCUS_V + 1.0 {
                            return Err(format!("the sensor read {d1:.1} mm: lower than the bare bed, so PiLight won't move the bed. Is the head over the material?"));
                        }
                        let v1 = (target - p3::APPROACH_MARGIN).max(0.0);
                        let moved = (v1 - v0).abs() > 0.5;
                        if moved {
                            // the bed moves with the head out of the way, as Studio does
                            client.p3_head_to(aside, 0.0)?;
                            client.p3_lift_to(v1)?;
                            client.p3_ir(true)?;
                            client.p3_head_to(x, y)?;
                        }
                        let d2 = client.p3_distance()?;
                        Ok(p3::focus_lift(if moved { v1 } else { v0 }, d2))
                    };
                    let r = measure();
                    let _ = client.p3_ir(false);
                    let _ = client.p3_head_to(0.0, 0.0);
                    match r {
                        Ok(v) => {
                            let h = (p3::height_for_lift(v) * 10.0).round() / 10.0;
                            console("info", format!("Measured ✓ — material height {h:.1} mm (focus at lift {v:.1})."));
                            let _ = app.emit("xtool-height", HeightMsg { height: Some(h), ok: true });
                        }
                        Err(e) => {
                            console("error", format!("Measuring failed: {e}"));
                            let _ = app.emit("xtool-height", HeightMsg { height: None, ok: false });
                        }
                    }
                    last_heard = Instant::now();
                    last_ping = Instant::now();
                }
                Ok(Cmd::Measure { bed_below_focus, .. }) if gs => {
                    // F2 Ultra: Measure is its own auto-focus, at the field's centre; it moves its lift
                    // to focus and reports where. For these lasers `bed_below_focus` carries the lift
                    // position on the bare bed, so material height = z − that.
                    if mode == "WorkPause" || mode == "WorkPlay" {
                        console("error", "The laser is busy with a job; measure when it's idle.".into());
                        let _ = app.emit("xtool-height", HeightMsg { height: None, ok: false });
                        continue;
                    }
                    console("info", "Measuring and focusing (the head moves, the laser stays off)…".into());
                    match client.gs_autofocus().and_then(|_| client.gs_wait_focus(Duration::from_secs(60))) {
                        Ok(z) => {
                            let h = ((z - bed_below_focus).max(0.0) * 10.0).round() / 10.0;
                            console("info", format!("Focused ✓ — material height {h:.1} mm (lift at {z:.2})."));
                            let _ = app.emit("xtool-height", HeightMsg { height: Some(h), ok: true });
                        }
                        Err(e) => {
                            console("error", format!("Measuring failed: {e}"));
                            let _ = app.emit("xtool-height", HeightMsg { height: None, ok: false });
                        }
                    }
                    last_heard = Instant::now();
                    last_ping = Instant::now();
                }
                Ok(Cmd::Measure { x, y, bed_w, bed_h, bed_below_focus }) => {
                    let fail = |e: String| {
                        console("error", e);
                        let _ = app.emit("xtool-height", HeightMsg { height: None, ok: false });
                    };
                    if mode == "WorkPause" || mode == "WorkPlay" {
                        fail("The laser is busy with a job; measure when it's idle.".into());
                        continue;
                    }
                    if !client.is_paired() {
                        fail("Not paired with the laser yet.".into());
                        continue;
                    }
                    if bed_focus_v.is_none() {
                        bed_focus_v = v2_bed_focus(&mut client, &console);
                    }
                    // the laser's own focus calibration (CO2 b + delta), not the bed position
                    let focus_v = bed_focus_v.unwrap_or(pilight_core::xtool_v2::DEFAULT_BED_FOCUS_V);
                    console("info", "Measuring the material height…".into());
                    match client.measure_surface(x, y, bed_w, bed_h) {
                        Ok(surface) => {
                            let h = xtool::v2::material_height(focus_v, surface, bed_below_focus);
                            console("info", format!("Red dot: surface level {surface:.2}, bed focus V {focus_v:.2}."));
                            if h < -1.0 {
                                fail(format!("The red dot measured {:.1} mm below the bed — is it over a hole or off the bed?", -h));
                            } else {
                                let h = (h.max(0.0) * 10.0).round() / 10.0;
                                console("info", format!("Material height: {h:.1} mm ✓"));
                                let _ = app.emit("xtool-height", HeightMsg { height: Some(h), ok: true });
                            }
                        }
                        Err(e) => fail(format!("Measuring failed: {e}")),
                    }
                    last_heard = Instant::now();
                    last_ping = Instant::now();
                }
                Ok(Cmd::LookAt { x, y, bed_w, bed_h }) => {
                    let msg = if mode == "WorkPause" || mode == "WorkPlay" {
                        PhotoMsg { camera: "near".into(), path: None, error: Some("The laser is busy with a job; take the close-up when it's idle.".into()), blobs: vec![] }
                    } else if !client.is_paired() {
                        PhotoMsg { camera: "near".into(), path: None, error: Some("Not paired with the laser yet.".into()), blobs: vec![] }
                    } else {
                        console("info", "Moving the head there for a close-up (laser off)…".into());
                        match client.move_xy(x.clamp(0.0, bed_w), y.clamp(0.0, bed_h)) {
                            Err(e) => PhotoMsg { camera: "near".into(), path: None, error: Some(format!("Couldn't move the head: {e}")), blobs: vec![] },
                            Ok(()) => v2_photo(&app, &mut client, "near", false),
                        }
                    };
                    if let Some(e) = &msg.error {
                        console("error", e.clone());
                    }
                    let _ = app.emit("xtool-photo", msg);
                    last_heard = Instant::now();
                    last_ping = Instant::now();
                }
                Ok(Cmd::CameraSnap(_, thickness)) if gs && lid_camera => {
                    // xTool P3: the camera is in the lid and only sees the bed with the lid open
                    let busy = mode == "WorkPause" || mode == "WorkPlay";
                    let res: Result<String, String> = if busy { Err("The laser is busy; take the photo when it's idle.".into()) } else { Ok(String::new()) };
                    // The P3 only says when the lid moves, so at first PiLight doesn't know: it just tries,
                    // and asks for the lid only if it saw it closed, or the camera refuses.
                    let mut tries = 0;
                    let res = loop {
                        tries += 1;
                        let mut res = res.clone();
                        if res.is_ok() && (cam_lid == Some(false) || (tries > 1 && cam_lid != Some(true))) {
                            let prompt = |state: &str| {
                                let _ = app.emit("laser-prompt", serde_json::json!({ "id": "lid", "state": state,
                                    "title": "Open the laser's lid",
                                    "text": "The camera is in the lid: it only sees the bed with the lid open. PiLight takes the photo as soon as it's open." }));
                            };
                            prompt("waiting");
                            let until = Instant::now() + Duration::from_secs(120);
                            let mut pinged = Instant::now();
                            let mut settle: Option<Instant> = None;
                            res = loop {
                                // keep pinging while the user walks to the laser: it hangs up after ~18 s of silence
                                if pinged.elapsed() > Duration::from_secs(3) {
                                    pinged = Instant::now();
                                    if client.keepalive().is_err() {
                                        break Err("Lost contact with the laser while waiting for the lid.".into());
                                    }
                                }
                                if settle.is_some_and(|t| Instant::now() >= t) {
                                    break Ok(String::new());
                                }
                                if Instant::now() > until {
                                    break Err("The lid wasn't opened, so no photo was taken.".into());
                                }
                                match rx.try_recv() {
                                    Ok(Cmd::PromptOk) => break Ok(String::new()),
                                    Ok(Cmd::Stop) => break Err("Photo cancelled.".into()),
                                    Ok(Cmd::Disconnect) | Err(TryRecvError::Disconnected) => {
                                        prompt("done");
                                        let _ = app.emit("laser-closed", ());
                                        console("info", "Disconnected.".into());
                                        return;
                                    }
                                    _ => {}
                                }
                                if let Ok(Some(raw)) = client.next_event(Duration::from_millis(200)) {
                                    match raw.get("url").and_then(|u| u.as_str()) {
                                        Some("/camera/imu_limit_status") => {
                                            cam_lid = Some(true);
                                            // the lid reports "open" while it's still swinging up: let it settle
                                            settle = Some(Instant::now() + Duration::from_secs(2));
                                        }
                                        Some("/camera/imu_check_no_limit_trigger") => cam_lid = Some(false),
                                        _ => {}
                                    }
                                }
                            };
                            prompt("done");
                        }
                        let r = res.and_then(|_| {
                            console("info", "Taking a photo with the laser's camera…".into());
                            let jpg = client.p3_photo(thickness)?;
                            let path = app.path().app_data_dir().map_err(|e| e.to_string())?.join("xtool-camera-field.jpg");
                            std::fs::write(&path, &jpg).map_err(|e| format!("Could not save the photo: {e}"))?;
                            Ok(path.to_string_lossy().into_owned())
                        });
                        match r {
                            // the camera refused with the lid in an unknown state: ask for the lid, then try once more
                            Err(e) if tries == 1 && cam_lid != Some(true) && e.starts_with("the camera") => {
                                console("info", format!("The laser's camera said: {e}. Checking the lid…"));
                                cam_lid = None;
                            }
                            r => break r,
                        }
                    };
                    let msg = match res {
                        Ok(path) => {
                            console("info", "Photo taken ✓ You can close the lid.".into());
                            PhotoMsg { camera: "field".into(), path: Some(path), error: None, blobs: vec![] }
                        }
                        Err(e) => {
                            console("error", format!("Photo failed: {e}"));
                            PhotoMsg { camera: "field".into(), path: None, error: Some(e), blobs: vec![] }
                        }
                    };
                    let _ = app.emit("xtool-photo", msg);
                    last_heard = Instant::now();
                    last_ping = Instant::now();
                }
                Ok(Cmd::CameraSnap(..)) if gs => {
                    // F2 Ultra: its camera, straightened onto the field with its factory grid
                    let msg = if mode == "WorkPause" || mode == "WorkPlay" {
                        PhotoMsg { camera: "field".into(), path: None, error: Some("The laser is busy; take the photo when it's idle.".into()), blobs: vec![] }
                    } else {
                        console("info", "Taking a photo with the laser's camera…".into());
                        let grid = match gs_grid.take() {
                            Some(g) => Ok(g),
                            None => client.gs_camera_grid(),
                        };
                        let res = grid.and_then(|(n, pts)| {
                            let jpg = client.gs_snap()?;
                            let field = pilight_core::xcam::warp_grid(&jpg, &pts, n, 220.0, GS_FIELD_PPM)?;
                            gs_grid = Some((n, pts));
                            let path = app.path().app_data_dir().map_err(|e| e.to_string())?.join("xtool-camera-field.jpg");
                            std::fs::write(&path, &field).map_err(|e| format!("Could not save the photo: {e}"))?;
                            Ok(path.to_string_lossy().into_owned())
                        });
                        match res {
                            Ok(path) => {
                                console("info", "Photo taken ✓".into());
                                PhotoMsg { camera: "field".into(), path: Some(path), error: None, blobs: vec![] }
                            }
                            Err(e) => {
                                console("error", format!("Photo failed: {e}"));
                                PhotoMsg { camera: "field".into(), path: None, error: Some(e), blobs: vec![] }
                            }
                        }
                    };
                    let _ = app.emit("xtool-photo", msg);
                    last_heard = Instant::now();
                    last_ping = Instant::now();
                }
                Ok(Cmd::CameraSnap(camera, _)) => {
                    let busy = mode == "WorkPause" || mode == "WorkPlay";
                    let msg = if busy {
                        PhotoMsg { camera: camera.clone(), path: None, error: Some("The laser is busy with a job; take the photo when it's idle.".into()), blobs: vec![] }
                    } else if !client.is_paired() {
                        PhotoMsg { camera: camera.clone(), path: None, error: Some("Not paired with the laser yet.".into()), blobs: vec![] }
                    } else {
                        // the lid camera wants the head out of the way; the head camera looks where the head is
                        let home = camera != "near";
                        console("info", if home { "Taking a photo (the head homes and the lights come on)…" } else { "Taking a close-up with the head camera…" }.into());
                        let m = v2_photo(&app, &mut client, &camera, home);
                        match &m.error {
                            None => console("info", "Photo taken ✓".into()),
                            Some(e) => console("error", e.clone()),
                        }
                        m
                    };
                    let _ = app.emit("xtool-photo", msg);
                    last_heard = Instant::now();
                    last_ping = Instant::now();
                }
                // an answer to a prompt that has already closed: nothing to do
                Ok(Cmd::PromptOk) => {}
                Ok(Cmd::LearnCamera(machine, points)) => {
                    if bed_focus_v.is_none() && client.is_paired() {
                        bed_focus_v = v2_bed_focus(&mut client, &console);
                    }
                    let bed_v = 0.0; // the survey happens with the bed lowered (see v2_survey)
                    let fail = |e: String| LearnMsg { dots: vec![], error: Some(e), bed_v };
                    let msg = if mode == "WorkPause" || mode == "WorkPlay" {
                        fail("The laser is busy with a job; calibrate when it's idle.".into())
                    } else if !client.is_paired() {
                        fail("Not paired with the laser yet.".into())
                    } else {
                        console("info", "Placing the camera with the red dot (a few spots, nothing is burned)…".into());
                        match v2_survey(&mut client, &machine, &points, bed_v, &console) {
                            Err(e) => {
                                let _ = client.red_dot(false);
                                let _ = client.move_v(0.0);
                                fail(format!("Calibration stopped: {e}"))
                            }
                            Ok(dots) => {
                                console("info", format!("Saw the red dot at {} of {} spots.", dots.len(), points.len()));
                                LearnMsg { dots, error: None, bed_v }
                            }
                        }
                    };
                    if let Some(e) = &msg.error {
                        console("error", e.clone());
                    }
                    let _ = app.emit("xtool-learn", msg);
                    last_heard = Instant::now();
                    last_ping = Instant::now();
                }
                Ok(Cmd::Job(_)) | Ok(Cmd::Frame(_)) => {
                    console("info", "This xTool runs a prepared job file, not streamed G-code or a frame pass. Press Start to send the job.".into());
                }
                Ok(Cmd::FrameV2(path, machine, thickness)) => {
                    if mode == "WorkPause" || mode == "WorkPlay" {
                        console("error", "The laser is busy with a job; frame when it's idle.".into());
                        continue;
                    }
                    if gs {
                        // F2 Ultra: the diode traces the outline at once, over and over, until Stop
                        let g = pilight_core::xtool_gs::gs_frame_gcode(&path, &machine);
                        match client.gs_send_frame(&g) {
                            Ok(()) => {
                                framing = true;
                                // it starts by itself; its "working" report can come before the answer
                                gs_prev = "P_WORKING".into();
                                mode = "WorkPlay".into();
                                console("info", "Framing — the laser traces the outline until you press Stop.".into());
                            }
                            Err(e) => console("error", format!("Could not send the frame: {e}")),
                        }
                        let _ = thickness;
                        last_heard = Instant::now();
                        continue;
                    }
                    if !client.is_paired() {
                        console("error", "Not paired with the laser yet.".into());
                        continue;
                    }
                    if bed_focus_v.is_none() && machine.motion == pilight_core::machine::Motion::Gantry {
                        bed_focus_v = v2_bed_focus(&mut client, &console);
                    }
                    let focus = pilight_core::xtool_v2::Focus {
                        bed_v: bed_focus_v.unwrap_or(pilight_core::xtool_v2::DEFAULT_BED_FOCUS_V),
                        thickness,
                    };
                    let sent = client.red_dot_offset().and_then(|dot| {
                        if !pilight_core::xtool_v2::frame_reach(&path, &machine, dot) {
                            console("info", "Part of the frame is too near the right or front edge for the red dot to reach (it sits behind and left of the laser); that part is traced along the edge.".into());
                        }
                        let zip = pilight_core::xtool_v2::build_frame_zip(&path, &machine, focus, dot)?;
                        client.send_frame(&zip)
                    });
                    match sent {
                        Ok(()) => {
                            framing = true;
                            awaiting_ready = Some(Instant::now());
                            console("info", "Frame sent — press the button on the laser to trace it with the red dot.".into());
                        }
                        Err(e) => console("error", format!("Could not send the frame: {e}")),
                    }
                    last_heard = Instant::now();
                }
                Ok(Cmd::Stop) => {
                    if !client.is_paired() {
                        continue;
                    }
                    if gs || mode == "WorkPlay" || mode == "WorkPause" || mode == "WorkReady" || awaiting_ready.is_some() || framing {
                        console("info", if framing { "Stopping the frame…" } else { "Stopping the job…" }.into());
                        let stopped = if gs {
                            gs_stop_sent = true;
                            client.gs_processing("stop")
                        } else {
                            client.cancel_job()
                        };
                        if let Err(e) = stopped {
                            console("error", format!("Couldn't stop the job: {e}. Press Stop on the laser or open the lid."));
                        }
                        awaiting_ready = None;
                    }
                    last_heard = Instant::now();
                }
                // Pause (0x21) / Resume (0x7e) from the job panel
                Ok(Cmd::Realtime(0x21)) if client.is_paired() => {
                    if mode == "WorkPlay" {
                        if let Err(e) = if gs { client.gs_processing("pause") } else { client.pause_job() } {
                            console("error", format!("Couldn't pause the job: {e}. Open the lid to pause it."));
                        }
                    }
                    last_heard = Instant::now();
                }
                Ok(Cmd::Realtime(0x7e)) => {
                    // xTool Studio has no resume request either: the machine's button goes on
                    console("info", "Press the button on the laser to carry on with the job (lid closed).".into());
                }
                Ok(Cmd::Realtime(_)) => {}
                Ok(Cmd::Line(_)) => {}
                Ok(Cmd::Disconnect) | Err(TryRecvError::Disconnected) => break 'main,
                Err(TryRecvError::Empty) => break,
            }
        }
        if run_start.is_some() && paused_at.is_none() && last_prog.elapsed() > Duration::from_millis(500) {
            last_prog = Instant::now();
            emit_prog(&app, true, false, run_start, paused_for, paused_at, est_s);
        }
        if last_ping.elapsed() > Duration::from_secs(3) {
            last_ping = Instant::now();
            if client.keepalive().is_err() {
                console("error", "Lost contact with the xTool.".into());
                break 'main;
            }
        }
        // listen to what the machine reports (process events, state, lid)
        match client.next_event(Duration::from_millis(100)) {
            Ok(Some(raw)) => {
                last_heard = Instant::now();
                match raw.get("url").and_then(|u| u.as_str()) {
                    Some("/camera/imu_limit_status") => cam_lid = Some(true),
                    Some("/camera/imu_check_no_limit_trigger") => cam_lid = Some(false),
                    _ => {}
                }
                let evs = if gs { gs_translate(&raw, &mut gs_prev, &mut gs_stop_sent) } else { vec![raw] };
                for v in evs {
                if let Some(m) = v.pointer("/data/~1v1~1platform~1device~1state/mode").and_then(|m| m.as_str()) {
                    if m != mode {
                        mode = m.to_string();
                        let state = match m {
                            "WorkPlay" => "Run",
                            "WorkPause" => "Hold",
                            _ => "Idle",
                        };
                        let _ = app.emit("laser-status", Status { state: state.into(), has_pos: false, ..Default::default() });
                    }
                }
                if let Some(open) = v.pointer("/data/~1v1~1project~1peripheral~1lid/state").and_then(|s| s.as_bool()) {
                    if open != lid_open {
                        lid_open = open;
                        console("info", (if open { "Lid opened." } else { "Lid closed." }).into());
                    }
                }
                for ev in v.get("data").and_then(|d| d.as_array()).into_iter().flatten() {
                    let name = ev.get("name").and_then(|n| n.as_str()).unwrap_or("");
                    if name == "/v1/platform/device/process" {
                        let action = ev.pointer("/content/action").and_then(|a| a.as_str()).unwrap_or("");
                        let prev_action = std::mem::replace(&mut last_action, action.to_string());
                        if framing {
                            match action {
                                "ready" if gs => awaiting_ready = None,
                                "ready" => {
                                    awaiting_ready = None;
                                    console("info", "Frame ready ✓ — press the button on the laser to trace it.".into());
                                }
                                "start" => console("info", "Tracing the frame…".into()),
                                "finish" => {
                                    // as xTool Studio: cancel after the trace so the head goes home (X1)
                                    framing = false;
                                    if !gs {
                                        let _ = client.cancel_job();
                                    }
                                    console("info", "Frame done ✓".into());
                                }
                                "cancel" | "stop" => framing = false,
                                _ => {}
                            }
                            continue;
                        }
                        let msg = match action {
                            "ready" => {
                                awaiting_ready = None;
                                "Ready ✓ — press the button on the laser to start.".to_string()
                            }
                            "start" => {
                                if let Some(p) = paused_at.take() {
                                    paused_for += p.elapsed();
                                } else if run_start.is_none() {
                                    run_start = Some(Instant::now());
                                    paused_for = Duration::ZERO;
                                }
                                emit_prog(&app, true, false, run_start, paused_for, paused_at, est_s);
                                "Running…".into()
                            }
                            "resume" => {
                                if let Some(p) = paused_at.take() {
                                    paused_for += p.elapsed();
                                }
                                "Resumed.".into()
                            }
                            "pause" => {
                                paused_at.get_or_insert_with(Instant::now);
                                "Paused (press the button to resume).".into()
                            }
                            "pausing" => continue,
                            "finish" | "stop" | "cancel" => {
                                // a stop sends `cancel` and then `finish`: report it once
                                let stopped = action != "finish";
                                if run_start.is_some() {
                                    emit_prog(&app, false, !stopped, run_start, paused_for, paused_at, est_s);
                                    run_start = None;
                                    paused_at = None;
                                } else if !stopped || prev_action == "cancel" || prev_action == "stop" {
                                    // the X1 repeats `cancel`, then sends `finish`: say it once
                                    continue;
                                }
                                if stopped { "Job stopped.".into() } else { "Job finished ✓".into() }
                            }
                            other => format!("Laser: {other}"),
                        };
                        console("info", msg);
                    } else if matches!(ev.get("level").and_then(|l| l.as_str()), Some("ERROR") | Some("WARN") | Some("ALARM")) {
                        console("error", format!("Laser reports {name}: {}", ev.get("info").map(|i| i.to_string()).unwrap_or_default()));
                    }
                }
                }
            }
            Ok(None) => {}
            Err(e) => {
                console("error", format!("Lost contact with the xTool: {e}"));
                break 'main;
            }
        }
        if last_heard.elapsed() > Duration::from_secs(15) {
            console("error", "Lost contact with the xTool (no reply for 15 s).".into());
            break 'main;
        }
        if awaiting_ready.is_some_and(|t| t.elapsed() > Duration::from_secs(10)) {
            awaiting_ready = None;
            console("error", "The laser didn't confirm the job, so it probably didn't accept the file. Nothing will run.".into());
        }
    }
    let _ = app.emit("laser-closed", ());
    console("info", "Disconnected.".into());
}

/// F2 Ultra camera photos are straightened onto the 220 mm field at this many pixels per mm.
const GS_FIELD_PPM: f64 = 8.0;

/// Turn an xTool F2 Ultra report into the X1-shaped events the session already handles:
/// `/work/mode` modes become the X1's state modes and process actions (ready, start, pause,
/// resume, finish, cancel; `P_WORK_DONE` is a finished job). Other F2 Ultra reports are ignored for now.
/// Tell the UI a job file is going to the laser ("sending", with its size) and when that's over
/// ("done" / "failed"): it shows "Sending the job to the laser…" and holds Start meanwhile, so
/// nobody presses Start again thinking nothing happened (the user, 2026-12-02).
fn upload_event(app: &AppHandle, state: &str, bytes: usize) {
    let _ = app.emit("laser-upload", serde_json::json!({ "state": state, "kb": (bytes as f64 / 1024.0 * 10.0).round() / 10.0 }));
}

fn gs_translate(raw: &serde_json::Value, prev: &mut String, stop_sent: &mut bool) -> Vec<serde_json::Value> {
    use serde_json::json;
    // the P3 reports its job on /work/status (2026-12-02): WORK_PREPARED (armed), WORK_STARTED
    // (button), WORK_FINISHED, WORK_STOPED; its mode reports ("work/mode_change") stay "Work /
    // workReady" while it runs, so they aren't used
    if raw.get("url").and_then(|u| u.as_str()) == Some("/work/status") {
        let t = raw.pointer("/data/type").and_then(|t| t.as_str()).unwrap_or("");
        let (mode, state, action) = match t {
            "WORK_PREPARED" => ("P_WORK", "WorkReady", Some("ready")),
            "WORK_STARTED" if prev != "P_PAUSE" => ("P_WORKING", "WorkPlay", Some("start")),
            "WORK_STARTED" | "WORK_RESUMED" | "WORK_CONTINUED" => ("P_WORKING", "WorkPlay", Some("resume")),
            "WORK_PAUSED" => ("P_PAUSE", "WorkPause", Some("pause")),
            "WORK_FINISHED" => ("P_WORK_DONE", "Idle", Some(if std::mem::take(stop_sent) { "cancel" } else { "finish" })),
            "WORK_STOPED" | "WORK_STOPPED" | "WORK_CANCELED" => ("P_IDLE", "Idle", Some("cancel")),
            _ => return vec![],
        };
        if *prev == mode {
            return vec![];
        }
        *prev = mode.to_string();
        let mut out = vec![json!({"data": {"/v1/platform/device/state": {"mode": state}}})];
        if let Some(a) = action {
            out.push(json!({"data": [{"name": "/v1/platform/device/process", "content": {"action": a}}]}));
        }
        return out;
    }
    if raw.get("url").and_then(|u| u.as_str()) != Some("/work/mode") {
        return vec![];
    }
    let Some(m) = raw.pointer("/data/info/mode").and_then(|m| m.as_str()) else { return vec![] };
    let state = match m {
        "P_WORK" => "WorkReady",
        "P_WORKING" => "WorkPlay",
        "P_PAUSE" => "WorkPause",
        _ => "Idle",
    };
    let mut out = vec![json!({"data": {"/v1/platform/device/state": {"mode": state}}})];
    let action = match (prev.as_str(), m) {
        (p, "P_WORK") if p != "P_WORK" => Some("ready"),
        ("P_PAUSE", "P_WORKING") => Some("resume"),
        (p, "P_WORKING") if p != "P_WORKING" => Some("start"),
        (p, "P_PAUSE") if p != "P_PAUSE" => Some("pause"),
        ("P_WORK" | "P_WORKING" | "P_PAUSE", "P_IDLE") => Some(if std::mem::take(stop_sent) { "cancel" } else { "finish" }),
        // a finished job: the F2 Ultra shows "finished" and stays in P_WORK_DONE (2026-12-01)
        (p, "P_WORK_DONE") if p != "P_WORK_DONE" => Some(if std::mem::take(stop_sent) { "cancel" } else { "finish" }),
        _ => None,
    };
    *prev = m.to_string();
    if let Some(a) = action {
        out.push(json!({"data": [{"name": "/v1/platform/device/process", "content": {"action": a}}]}));
    }
    out
}

fn strip(l: &str) -> String {
    let l = match l.find(';') {
        Some(i) => &l[..i],
        None => l,
    };
    l.trim().to_string()
}

fn parse_status(line: &str, m: &Machine) -> Option<Status> {
    let body = line.trim_start_matches('<').trim_end_matches('>');
    let mut parts = body.split('|');
    let state = parts.next()?.split(':').next()?.to_string();
    let mut st = Status { state, ..Default::default() };
    for p in parts {
        if let Some(v) = p.strip_prefix("MPos:").or_else(|| p.strip_prefix("WPos:")) {
            let n: Vec<f64> = v.split(',').filter_map(|x| x.parse().ok()).collect();
            if n.len() >= 2 {
                st.mx = n[0];
                st.my = n[1];
            }
            if n.len() >= 3 {
                st.mz = n[2];
            }
        } else if let Some(v) = p.strip_prefix("FS:") {
            let n: Vec<f64> = v.split(',').filter_map(|x| x.parse().ok()).collect();
            st.feed = *n.first().unwrap_or(&0.0);
            st.s = *n.get(1).unwrap_or(&0.0);
        }
    }
    let (x, y) = m.to_design(st.mx, st.my);
    st.x = x;
    st.y = y;
    st.has_pos = true;
    Some(st)
}

fn grbl_error(l: &str) -> &'static str {
    match l.trim_start_matches("error:").parse::<u32>().unwrap_or(0) {
        1 => "G-code word missing a letter",
        2 => "Number missing or invalid",
        3 => "Unrecognised $ command",
        5 => "Homing is not enabled ($22)",
        8 => "Command needs the machine to be Idle",
        9 => "Locked by an alarm — unlock ($X) or home first",
        15 => "Jog would leave the work area",
        16 => "Invalid jog command",
        20 => "Unsupported G-code command",
        22 => "Feed rate not set",
        33 => "Invalid arc",
        _ => "See GRBL error table",
    }
}

fn grbl_alarm(l: &str) -> &'static str {
    match l.trim_start_matches("ALARM:").parse::<u32>().unwrap_or(0) {
        1 => "Hard limit triggered — position lost, re-home",
        2 => "Move would exceed the work area (soft limit)",
        3 => "Reset while moving — position may be lost, re-home",
        8 | 9 => "Homing failed",
        _ => "Controller alarm",
    }
}

/// xTool D-series over Wi-Fi: jobs are uploaded as a file and run by the
/// machine; we poll its status and progress.
pub fn run_xtool_http(app: AppHandle, client: xtool::XtoolD, rx: Receiver<Cmd>) {
    let console = |dir: &'static str, text: String| {
        let _ = app.emit("laser-console", ConsoleMsg { dir, text });
    };
    match client.machine_type() {
        Ok(t) => console("info", format!("Connected to {t} at {}", client.addr)),
        Err(e) => {
            console("error", format!("Could not reach the xTool at {}: {e}", client.addr));
            let _ = app.emit("laser-closed", ());
            return;
        }
    }
    let mut prog = Progress::default();
    let mut paused = false;
    let mut started = Instant::now();
    let mut last_poll = Instant::now() - Duration::from_secs(1);
    let mut was_working = false;
    let mut failures = 0;
    'main: loop {
        loop {
            match rx.try_recv() {
                Ok(Cmd::JobV2(..)) | Ok(Cmd::FrameV2(..)) | Ok(Cmd::Measure { .. }) | Ok(Cmd::CameraSnap(..)) | Ok(Cmd::LookAt { .. }) | Ok(Cmd::LearnCamera(..)) | Ok(Cmd::PromptOk) => {} // xTool-V2 only
                Ok(Cmd::Line(l)) => {
                    console("tx", l.clone());
                    match client.cmd(&l) {
                        Ok(()) => console("rx", "ok".into()),
                        Err(e) => console("error", e),
                    }
                }
                Ok(Cmd::Frame(lines)) => {
                    // framing uses the machine's separate frame file (laser off)
                    match client.frame(&lines.join("\n")) {
                        Ok(()) => console("info", "Framing… (press the machine's button if it waits)".into()),
                        Err(e) => console("error", format!("Could not frame: {e}")),
                    }
                }
                Ok(Cmd::Job(lines)) => {
                    let gcode = lines.join("\n");
                    let n = lines.iter().filter(|l| !strip(l).is_empty()).count();
                    console("info", format!("Uploading {n} lines ({:.1} KB)…", gcode.len() as f64 / 1024.0));
                    upload_event(&app, "sending", gcode.len());
                    let sent = client.start_job(&gcode);
                    upload_event(&app, if sent.is_ok() { "done" } else { "failed" }, 0);
                    match sent {
                        Ok(()) => {
                            console("info", "Job uploaded and started. If it does not move, press the button on the machine.".into());
                            prog = Progress { running: true, total: n, sent: n, ..Default::default() };
                            started = Instant::now();
                            paused = false;
                            was_working = false;
                        }
                        Err(e) => console("error", format!("Could not start the job: {e}")),
                    }
                }
                Ok(Cmd::Realtime(b)) => {
                    let action = match b {
                        b'!' => Some("pause"),
                        b'~' => Some("resume"),
                        0x18 => Some("stop"),
                        _ => None,
                    };
                    if let Some(a) = action {
                        match client.control(a) {
                            Ok(()) => {
                                paused = a == "pause";
                                console("info", format!("{a} ✓"));
                            }
                            Err(e) => console("error", format!("{a}: {e}")),
                        }
                    }
                }
                Ok(Cmd::Stop) => {
                    let _ = client.control("stop");
                    if prog.running {
                        prog.running = false;
                        let _ = app.emit("laser-progress", prog.clone());
                    }
                    console("info", "Stopped.".into());
                }
                Ok(Cmd::Disconnect) | Err(TryRecvError::Disconnected) => break 'main,
                Err(TryRecvError::Empty) => break,
            }
        }
        if last_poll.elapsed() > Duration::from_millis(500) {
            last_poll = Instant::now();
            match client.status() {
                Ok(st) => {
                    failures = 0;
                    let working = st.working != 0;
                    let state = if !working { "Idle" } else if paused { "Hold" } else { "Run" };
                    let _ = app.emit("laser-status", Status { state: state.into(), has_pos: false, ..Default::default() });
                    if prog.running {
                        was_working |= working;
                        prog.acked = (st.line as usize).min(prog.total);
                        prog.elapsed_s = started.elapsed().as_secs_f64();
                        if was_working && !working {
                            prog.running = false;
                            prog.acked = prog.total;
                            console("info", format!("Job complete in {:.1} s", prog.elapsed_s));
                        } else if !was_working && started.elapsed() > Duration::from_secs(120) {
                            prog.running = false;
                            console("error", "The machine never started the job (no button press within 2 minutes?).".into());
                        }
                        let _ = app.emit("laser-progress", prog.clone());
                    }
                }
                Err(e) => {
                    failures += 1;
                    if failures >= 6 {
                        console("error", format!("Lost contact with the xTool: {e}"));
                        break 'main;
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let _ = app.emit("laser-closed", ());
    console("info", "Disconnected.".into());
}
