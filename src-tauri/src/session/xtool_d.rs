//! Older xTool lasers (D1, S1…) over Wi-Fi: the HTTP connection.

use super::*;
use crate::connect::{stream, Connect, Cx};

/// Older xTools over USB take G-code one line at a time and stop if the machine goes quiet.
fn xtool_flow(kind: &str) -> Flow {
    if kind == "serial" { Flow::careful() } else { Flow::grbl() }
}

/// The xTool D-series plug-in's connect side: Wi-Fi (its HTTP connection), or G-code over USB or the network. An
/// xTool on no known protocol family lands on this plug-in too, and can't connect.
pub struct XtoolDConnect;
pub static XTOOL_D_CONNECT: XtoolDConnect = XtoolDConnect;

impl Connect for XtoolDConnect {
    fn id(&self) -> &'static str {
        "xtool-d"
    }
    fn opens(&self, kind: &str, m: &Machine) -> Result<bool, String> {
        let d = m.family == "xtool-d";
        match kind {
            "xtool-wifi" => Ok(d),
            "serial" | "tcp" if d => Ok(true),
            "serial" | "tcp" => Err(super::xtool_v2::NEEDS_V2.into()),
            _ => Ok(false),
        }
    }
    fn open(&self, cx: &Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        if kind != "xtool-wifi" {
            return stream(cx, kind, address, machine, xtool_flow(kind));
        }
        let client = xtool::XtoolD::new(address.trim());
        client.ping().map_err(|e| format!("No xTool answered at {}: {e}", client.addr))?;
        cx.start(move |app, rx| run_xtool_http(app, client, rx));
        Ok(())
    }
}

/// The xTool S1 plug-in's connect side: G-code over USB or the network.
pub struct XtoolS1Connect;
pub static XTOOL_S1_CONNECT: XtoolS1Connect = XtoolS1Connect;

impl Connect for XtoolS1Connect {
    fn id(&self) -> &'static str {
        "xtool-s1"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        Ok(matches!(kind, "serial" | "tcp"))
    }
    fn open(&self, cx: &Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        stream(cx, kind, address, machine, xtool_flow(kind))
    }
}

/// xTool D-series over Wi-Fi: jobs are uploaded as a file and run by the
/// machine; we poll its status and progress.
pub fn run_xtool_http(app: AppHandle, client: xtool::XtoolD, rx: Receiver<Cmd>) {
    let console = |dir: &'static str, text: String| {
        crate::session::emit(&app, "laser-console", ConsoleMsg { dir, text });
    };
    match client.machine_type() {
        Ok(t) => console("info", format!("Connected to {t} at {}", client.addr)),
        Err(e) => {
            console("error", format!("Could not reach the xTool at {}: {e}", client.addr));
            crate::session::closed(&app);
            return;
        }
    }
    let mut s = XtoolD {
        client,
        prog: Progress::default(),
        paused: false,
        started: Instant::now(),
        last_poll: Instant::now() - Duration::from_secs(1),
        was_working: false,
        failures: 0,
    };
    super::run(&app, &rx, &mut s);
}

struct XtoolD {
    client: xtool::XtoolD,
    prog: Progress,
    paused: bool,
    started: Instant,
    last_poll: Instant,
    was_working: bool,
    failures: u32,
}

impl Session for XtoolD {
    fn line(&mut self, h: &Host, l: String) {
        h.console("tx", l.clone());
        match self.client.cmd(&l) {
            Ok(()) => h.console("rx", "ok".into()),
            Err(e) => h.console("error", e),
        }
    }

    fn frame(&mut self, h: &Host, lines: Vec<String>) {
        // framing uses the machine's separate frame file (laser off)
        match self.client.frame(&lines.join("\n")) {
            Ok(()) => h.console("info", "Framing… (press the machine's button if it waits)".into()),
            Err(e) => h.console("error", format!("Could not frame: {e}")),
        }
    }

    fn job(&mut self, h: &Host, lines: Vec<String>) {
        let gcode = lines.join("\n");
        let n = lines.iter().filter(|l| !strip(l).is_empty()).count();
        h.console("info", format!("Uploading {n} lines ({:.1} KB)…", gcode.len() as f64 / 1024.0));
        upload_event(h.app, "sending", gcode.len());
        let sent = self.client.start_job(&gcode);
        upload_event(h.app, if sent.is_ok() { "done" } else { "failed" }, 0);
        match sent {
            Ok(()) => {
                h.console("info", "Job uploaded and started. If it does not move, press the button on the machine.".into());
                self.prog = Progress { running: true, total: n, sent: n, ..Default::default() };
                self.started = Instant::now();
                self.paused = false;
                self.was_working = false;
            }
            Err(e) => h.console("error", format!("Could not start the job: {e}")),
        }
    }

    fn realtime(&mut self, h: &Host, b: u8) {
        let action = match b {
            b'!' => Some("pause"),
            b'~' => Some("resume"),
            0x18 => Some("stop"),
            _ => None,
        };
        if let Some(a) = action {
            match self.client.control(a) {
                Ok(()) => {
                    self.paused = a == "pause";
                    h.console("info", format!("{a} ✓"));
                }
                Err(e) => h.console("error", format!("{a}: {e}")),
            }
        }
    }

    fn stop(&mut self, h: &Host) {
        // asked again if the laser doesn't answer; never called stopped when it didn't hear
        let mut sent = self.client.control("stop");
        for _ in 0..2 {
            if sent.is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(200));
            sent = self.client.control("stop");
        }
        if let Err(e) = sent {
            h.alert(format!("Stop didn't reach the laser, so it may still be burning: stop it at the laser. ({e})"));
            return;
        }
        if self.prog.running {
            self.prog.running = false;
            crate::session::emit(&h.app, "laser-progress", self.prog.clone());
        }
        h.console("info", "Stopped.".into());
    }

    fn poll(&mut self, h: &Host) -> Next {
        if self.last_poll.elapsed() > Duration::from_millis(500) {
            self.last_poll = Instant::now();
            match self.client.status() {
                Ok(st) => {
                    self.failures = 0;
                    let working = st.working != 0;
                    let state = if !working { "Idle" } else if self.paused { "Hold" } else { "Run" };
                    crate::session::emit(&h.app, "laser-status", Status { state: state.into(), has_pos: false, ..Default::default() });
                    let prog = &mut self.prog;
                    if prog.running {
                        self.was_working |= working;
                        prog.acked = (st.line as usize).min(prog.total);
                        prog.elapsed_s = self.started.elapsed().as_secs_f64();
                        if self.was_working && !working {
                            prog.running = false;
                            prog.acked = prog.total;
                            h.console("info", format!("Job complete in {:.1} s", prog.elapsed_s));
                        } else if !self.was_working && self.started.elapsed() > Duration::from_secs(120) {
                            prog.running = false;
                            h.console("error", "The machine never started the job (no button press within 2 minutes?).".into());
                        }
                        crate::session::emit(&h.app, "laser-progress", prog.clone());
                    }
                }
                Err(e) => {
                    self.failures += 1;
                    if self.failures >= 6 {
                        h.console("error", format!("Lost contact with the xTool: {e}"));
                        return Next::Quit;
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(20));
        Next::Go
    }
}
