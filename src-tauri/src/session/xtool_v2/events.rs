//! What a V2 xTool reports between commands: state, lid, the job's and the frame's process events; keeping the
//! link alive, and the job's progress by time.

use super::*;
use super::gs::gs_translate;

/// How long a dropped link keeps trying to come back before the session ends.
const RECONNECT_FOR: Duration = Duration::from_secs(60);

impl XtoolV2 {
    /// the job's progress: the X1 only says start / pause / finish, so it's the time against PiLight's estimate
    fn emit_prog(&self, app: &AppHandle, running: bool, done: bool) {
        let elapsed = self.run_start.map(|t| t.elapsed().saturating_sub(self.paused_for + self.paused_at.map(|p| p.elapsed()).unwrap_or_default())).unwrap_or_default();
        let share = if done { 1.0 } else { (elapsed.as_secs_f64() / self.est_s.max(1.0)).min(0.99) };
        let acked = (share * 1000.0).round() as usize;
        crate::session::emit(&app, "laser-progress", Progress { running, by_time: true, estimate_s: self.est_s, sent: acked, acked, total: 1000, errors: 0, elapsed_s: elapsed.as_secs_f64() });
    }

    /// Between commands: progress, keep-alive, the laser's reports, and the time limits.
    pub(super) fn listen(&mut self, h: &Host) -> Next {
        let app = h.app;
        if self.run_start.is_some() && self.paused_at.is_none() && self.last_prog.elapsed() > Duration::from_millis(500) {
            self.last_prog = Instant::now();
            self.emit_prog(app, true, false);
        }
        if self.last_ping.elapsed() > Duration::from_secs(3) {
            self.last_ping = Instant::now();
            if let Err(e) = self.client.keepalive() {
                return self.reconnect(h, &e);
            }
        }
        // listen to what the machine reports (process events, state, lid)
        match self.client.next_event(Duration::from_millis(100)) {
            Ok(Some(raw)) => {
                self.last_heard = Instant::now();
                match raw.get("url").and_then(|u| u.as_str()) {
                    Some("/camera/imu_limit_status") => self.cam_lid = Some(true),
                    Some("/camera/imu_check_no_limit_trigger") => self.cam_lid = Some(false),
                    _ => {}
                }
                let evs = if self.gs { gs_translate(&raw, &mut self.gs_prev, &mut self.gs_stop_sent) } else { vec![raw] };
                for v in evs {
                    self.report(h, &v);
                }
            }
            Ok(None) => {}
            Err(e) => return self.reconnect(h, &e),
        }
        if self.last_heard.elapsed() > Duration::from_secs(15) {
            return self.reconnect(h, "no reply for 15 s");
        }
        if self.awaiting_ready.is_some_and(|t| t.elapsed() > Duration::from_secs(10)) {
            self.awaiting_ready = None;
            h.console("error", "The laser didn't confirm the job, so it probably didn't accept the file. Nothing will run.".into());
        }
        Next::Go
    }

    /// The link dropped (a USB adapter that went away for a moment, Wi-Fi, the laser hanging up): connect again
    /// by itself, with the saved pairing, for up to a minute. A job the laser is running carries on meanwhile; its
    /// reports pick up again once connected. Disconnect stops the wait.
    pub(super) fn reconnect(&mut self, h: &Host, why: &str) -> Next {
        h.console("error", format!("Lost contact with the xTool ({why}). Reconnecting…"));
        let until = Instant::now() + RECONNECT_FOR;
        let mut tries = 0;
        // a Stop pressed now, or just before the link was known to be gone, is sent as soon as the laser is back
        let mut stop = self.stop_failed.take().is_some_and(|t| t.elapsed() < Duration::from_secs(30));
        while Instant::now() < until {
            // hear Disconnect; anything else can't be done until the laser is back
            loop {
                match h.rx.try_recv() {
                    Ok(Cmd::Disconnect) | Err(TryRecvError::Disconnected) => return Next::Quit,
                    Err(TryRecvError::Empty) => break,
                    Ok(Cmd::Stop) => {
                        if !stop {
                            h.alert("PiLight isn't connected to the laser right now. Stop goes to it as soon as it's back; to stop it now, press Stop on the laser or open its lid.".into());
                        }
                        stop = true;
                    }
                    Ok(_) => h.console("error", "Not connected to the laser right now (reconnecting); try again in a moment.".into()),
                }
            }
            if tries > 0 {
                std::thread::sleep(Duration::from_secs(2));
            }
            tries += 1;
            let host = if self.usb { crate::linktest::find_xtool_usb().ok() } else { Some(self.host.clone()) };
            let Some(host) = host else { continue };
            let Ok(mut client) = xtool::v2::XtoolV2::connect(&host) else { continue };
            if client.ping().is_err() {
                continue;
            }
            match v2_pair(h.app, &mut client, &host, &self.pair_key, h.rx, &mut stop) {
                Paired::Quit => return Next::Quit,
                Paired::No => continue,
                Paired::Yes => {}
            }
            self.client = client;
            self.host = host;
            self.heard();
            h.console("info", "Reconnected ✓".into());
            if stop {
                self.send_stop(h);
            }
            return Next::Go;
        }
        h.console(
            "error",
            "Couldn't reconnect to the xTool. Check that it's on and its cable or Wi-Fi, then Connect again. If xTool Studio is open, close it: the laser may talk to one program at a time.".into(),
        );
        if stop {
            h.alert("Stop never reached the laser: PiLight couldn't reconnect. Stop it at the laser.".into());
        }
        Next::Quit
    }

    /// One report, in the X1's shape (the F2 Ultra's are translated first).
    fn report(&mut self, h: &Host, v: &serde_json::Value) {
        let app = h.app;
        if let Some(m) = v.pointer("/data/~1v1~1platform~1device~1state/mode").and_then(|m| m.as_str()) {
            if m != self.mode {
                self.mode = m.to_string();
                let state = match m {
                    "WorkPlay" => "Run",
                    "WorkPause" => "Hold",
                    _ => "Idle",
                };
                crate::session::emit(&app, "laser-status", Status { state: state.into(), has_pos: false, ..Default::default() });
            }
        }
        if let Some(open) = v.pointer("/data/~1v1~1project~1peripheral~1lid/state").and_then(|s| s.as_bool()) {
            if open != self.lid_open {
                self.lid_open = open;
                h.console("info", (if open { "Lid opened." } else { "Lid closed." }).into());
            }
        }
        for ev in v.get("data").and_then(|d| d.as_array()).into_iter().flatten() {
            let name = ev.get("name").and_then(|n| n.as_str()).unwrap_or("");
            if name == "/v1/platform/device/process" {
                let action = ev.pointer("/content/action").and_then(|a| a.as_str()).unwrap_or("");
                let prev_action = std::mem::replace(&mut self.last_action, action.to_string());
                if self.framing {
                    self.frame_event(h, action);
                    continue;
                }
                let msg = match action {
                    "ready" => {
                        self.awaiting_ready = None;
                        "Ready ✓ — press the button on the laser to start.".to_string()
                    }
                    "start" => {
                        if let Some(p) = self.paused_at.take() {
                            self.paused_for += p.elapsed();
                        } else if self.run_start.is_none() {
                            self.run_start = Some(Instant::now());
                            self.paused_for = Duration::ZERO;
                        }
                        self.emit_prog(app, true, false);
                        "Running…".into()
                    }
                    "resume" => {
                        if let Some(p) = self.paused_at.take() {
                            self.paused_for += p.elapsed();
                        }
                        "Resumed.".into()
                    }
                    "pause" => {
                        self.paused_at.get_or_insert_with(Instant::now);
                        "Paused (press the button to resume).".into()
                    }
                    "pausing" => continue,
                    "finish" | "stop" | "cancel" => {
                        // a stop sends `cancel` and then `finish`: report it once
                        let stopped = action != "finish";
                        if self.run_start.is_some() {
                            self.emit_prog(app, false, !stopped);
                            self.run_start = None;
                            self.paused_at = None;
                        } else if !stopped || prev_action == "cancel" || prev_action == "stop" {
                            // the X1 repeats `cancel`, then sends `finish`: say it once
                            continue;
                        }
                        if stopped { "Job stopped.".into() } else { "Job finished ✓".into() }
                    }
                    other => format!("Laser: {other}"),
                };
                h.console("info", msg);
            } else if matches!(ev.get("level").and_then(|l| l.as_str()), Some("ERROR") | Some("WARN") | Some("ALARM")) {
                h.console("error", format!("Laser reports {name}: {}", ev.get("info").map(|i| i.to_string()).unwrap_or_default()));
            }
        }
    }

    /// A process event while a red-dot frame is armed or running.
    fn frame_event(&mut self, h: &Host, action: &str) {
        match action {
            "ready" if self.gs => self.awaiting_ready = None,
            "ready" => {
                self.awaiting_ready = None;
                h.console("info", "Frame ready ✓ — press the button on the laser to trace it.".into());
            }
            "start" => h.console("info", "Tracing the frame…".into()),
            "finish" => {
                // as xTool Studio: cancel after the trace so the head goes home (X1)
                self.framing = false;
                if !self.gs {
                    let _ = self.client.cancel_job();
                }
                h.console("info", "Frame done ✓".into());
            }
            "cancel" | "stop" => self.framing = false,
            _ => {}
        }
    }
}
