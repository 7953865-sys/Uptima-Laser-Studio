//! Older xTool lasers (D1, S1…) over Wi-Fi: the HTTP connection.

use super::*;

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
