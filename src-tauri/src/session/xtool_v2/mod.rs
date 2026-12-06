//! Newer xTool lasers (X1, F2 Ultra, P2 / P3) on the network: the session loop.

mod camera;
mod gs;
mod pairing;
pub(crate) use pairing::{load_pairing, save_pairing};

use camera::*;
use gs::*;
use pairing::*;
use super::*;
use pilight_core::plugin::{JobCtx, JobFile};

/// Read the machine's CO2 focus calibration (V that focuses on the empty bed).
pub(crate) fn v2_bed_focus(client: &mut xtool::v2::XtoolV2, console: &impl Fn(&'static str, String)) -> Option<f64> {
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
/// `options`: the laser's driver options (docs/PIDEV.md §6.3), from its device's profile. They say how it takes
/// jobs, photos and measurements; the session never goes by the model's name.
/// The file a job is uploaded as, from the laser's plug-in (`LaserPlugin::job_file`).
fn job_upload(job: &pilight_core::plan::Job, m: &Machine, ctx: &JobCtx) -> Result<Vec<u8>, String> {
    match pilight_core::plugin::plugin_for(m).job_file(job, m, ctx)? {
        JobFile::Upload(b) => Ok(b),
        _ => Err("This laser's driver doesn't upload job files.".into()),
    }
}

pub fn run_xtool_v2(app: AppHandle, mut client: xtool::v2::XtoolV2, host: String, pair_key: String, options: std::collections::BTreeMap<String, String>, rx: Receiver<Cmd>) {
    let console = |dir: &'static str, text: String| {
        let _ = app.emit("laser-console", ConsoleMsg { dir, text });
    };
    match client.ping() {
        Ok(()) => console("info", format!("Connected to the xTool at {host}. Pairing…")),
        Err(e) => {
            console("error", format!("Reached {host} but it did not answer a ping: {e}"));
            crate::session::closed(&app);
            return;
        }
    }
    let _ = app.emit("laser-status", Status { state: "Idle".into(), has_pos: false, ..Default::default() });
    if let Paired::Quit = v2_pair(&app, &mut client, &host, &pair_key, &rx) {
        crate::session::closed(&app);
        console("info", "Disconnected.".into());
        return;
    }
    // xTool F2 Ultra and kin (the P3 too) speak a different request set from the X1 (same framing and pairing);
    // the Console doesn't name it: people care that it connected, not which xTool dialect it speaks
    let gs = client.is_gs();
    if gs {
        console("info", "Connected ✓".into());
    }
    // the model, as the laser names it (shown, and Add Laser can offer its device)
    let model_type = if gs { client.gs_machine_type().unwrap_or_default() } else { String::new() };
    let option = |k: &str| options.get(k).map(String::as_str).unwrap_or("");
    // its camera is in the lid, which must be open for a photo (P3)
    let lid_camera = option("camera") == "lidOpen";
    // jobs go as one packed G-code file, not the F2 Ultra's .xf (P2, P2S, P3), and the material is measured with the
    // IR sensor and the bed lifted to focus
    let gcode_jobs = option("jobFormat") == "gcode";
    // its overview camera is fixed above the bed, no lid to open (P2 / P2S)
    let fixed_camera = option("camera") == "overview";
    // its camera grid, fetched with the first photo
    let mut p2s_grid: Option<xtool::v2::P2sGrid> = None;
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
                        // the job file from the laser's plug-in: the P-series' packed G-code or the F2 Ultra's .xf
                        let file = job_upload(&job, &machine, &JobCtx { thickness, bed_focus_v: None });
                        let sent = if gcode_jobs {
                            // P3 (and P2 / P2S): one packed G-code file, not the F2 Ultra's .xf
                            file.and_then(|b| {
                                console("info", format!("Uploading job ({:.1} KB)…", b.len() as f64 / 1024.0));
                                upload_event(&app, "sending", b.len());
                                if option("jobStart") == "upload" {
                                    // a plain upload (P2 / P2S); its lid has to be shut before it will take a job
                                    if client.p2s_lid_closed() == Some(false) {
                                        return Err("Close the laser's lid first.".to_string());
                                    }
                                    client.p2s_send_job(&b, tid36)
                                } else {
                                    client.p3_send_job(&b, tid36, est_s.round() as i64)
                                }
                            })
                        } else {
                            file.and_then(|xf| {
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
                    est_s = pilight_core::xtool_v2::estimate_seconds(&job, &machine);
                    framing = false;
                    // the job zip from the laser's plug-in, the head raised by the material height from the bed's focus
                    let zip = match job_upload(&job, &machine, &JobCtx { thickness, bed_focus_v }) {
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
                Ok(Cmd::Measure { x, y, bed_w, how: MeasureHow::BedLift, .. }) if gs => {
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
                Ok(Cmd::Measure { how: MeasureHow::Center { bed_z }, .. }) if gs => {
                    // F2 Ultra: Measure is its own auto-focus, at the field's center; it moves its lift
                    // to focus and reports where. Material height = z − the lift on the bare bed.
                    if mode == "WorkPause" || mode == "WorkPlay" {
                        console("error", "The laser is busy with a job; measure when it's idle.".into());
                        let _ = app.emit("xtool-height", HeightMsg { height: None, ok: false });
                        continue;
                    }
                    console("info", "Measuring and focusing (the head moves, the laser stays off)…".into());
                    match client.gs_autofocus().and_then(|_| client.gs_wait_focus(Duration::from_secs(60))) {
                        Ok(z) => {
                            let h = ((z - bed_z).max(0.0) * 10.0).round() / 10.0;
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
                Ok(Cmd::Measure { x, y, bed_w, bed_h, how: MeasureHow::AtPoint { bed_below_focus } }) if !gs => {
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
                Ok(Cmd::Measure { how, .. }) => {
                    // a way of measuring this laser doesn't answer to (its device and the laser disagree)
                    console("error", format!("This laser doesn't measure that way ({how:?}). Type the material height instead."));
                    let _ = app.emit("xtool-height", HeightMsg { height: None, ok: false });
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
                                    Ok(Cmd::Stop) => break Err("Photo canceled.".into()),
                                    Ok(Cmd::Disconnect) | Err(TryRecvError::Disconnected) => {
                                        prompt("done");
                                        crate::session::closed(&app);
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
                Ok(Cmd::CameraSnap(..)) if gs && fixed_camera => {
                    // P2 / P2S: the overview camera, straightened onto the bed with its factory grid
                    let msg = if mode == "WorkPause" || mode == "WorkPlay" {
                        PhotoMsg { camera: "field".into(), path: None, error: Some("The laser is busy; take the photo when it's idle.".into()), blobs: vec![] }
                    } else {
                        console("info", "Taking a photo with the laser's camera…".into());
                        let grid = match p2s_grid.take() {
                            Some(g) => Ok(g),
                            None => client.p2s_camera_grid(),
                        };
                        let res = grid.and_then(|g| {
                            let jpg = client.p2s_photo()?;
                            // the grid's points are P2S_PITCH mm apart from the bed's back-left corner
                            let field = pilight_core::xcam::warp_grid_rect(&jpg, &g.pts, (g.w, g.h), P2S_PITCH, P2S_FIELD, P2S_FIELD_PPM)?;
                            p2s_grid = Some(g);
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
    crate::session::closed(&app);
    console("info", "Disconnected.".into());
}
