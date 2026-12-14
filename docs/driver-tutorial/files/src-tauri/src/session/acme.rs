//! Acme Beam lasers. Wi-Fi: Acme's own protocol (`crate::acme`): a frame or job goes to the laser whole, and a job waits
//! for the laser's button. USB: plain GRBL G-code (`stream`).

use super::*;
use crate::acme::{Acme, Report};
use crate::connect::{stream, Connect, Cx};

pub struct AcmeConnect;
pub static ACME_CONNECT: AcmeConnect = AcmeConnect;

impl Connect for AcmeConnect {
    fn id(&self) -> &'static str {
        "acme"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        Ok(matches!(kind, "acme" | "serial"))
    }
    fn open(&self, cx: &Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        if kind == "serial" {
            return stream(cx, kind, address, machine, Flow::grbl());
        }
        // fail here, before the session starts, so the user sees why at once
        let mut client = Acme::connect(address).map_err(|e| format!("No Acme laser answered at {}: {e}", address.trim()))?;
        let info = client.info().map_err(|e| format!("The laser at {} didn't say what it is: {e}", address.trim()))?;
        cx.start(move |app, rx| {
            let hello = format!("Connected to an Acme {} ({} W, firmware {}) at {}.", info.model, info.watts, info.firmware, client.host);
            emit(&app, "laser-console", ConsoleMsg { dir: "info", text: hello });
            run(&app, &rx, &mut AcmeSession::new(client));
        });
        Ok(())
    }
}

/// The job PiLight sent, if it isn't over yet.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Job {
    None,
    /// on the laser, waiting for its button
    Ready,
    Running { since: Instant },
}

pub struct AcmeSession {
    client: Acme,
    state: String,
    job: Job,
    asked: Instant,
}

/// What PiLight calls each of the laser's states.
fn state_name(state: &str) -> &'static str {
    match state {
        "idle" => "Idle",
        "ready" | "paused" => "Hold",
        "alarm" => "Alarm",
        _ => "Run",
    }
}

impl AcmeSession {
    pub fn new(client: Acme) -> Self {
        AcmeSession { client, state: "idle".into(), job: Job::None, asked: Instant::now() - Duration::from_secs(1) }
    }

    fn progress<R: Runtime>(&self, h: &Host<R>, running: bool, done_ms: u64, total_ms: u64, since: Instant) {
        let total = total_ms.max(1) as usize;
        emit(h.app, "laser-progress", Progress {
            running,
            // a share of the time, not of the lines sent
            by_time: true,
            estimate_s: total_ms as f64 / 1000.0,
            sent: total,
            acked: (done_ms as usize).min(total),
            total,
            elapsed_s: since.elapsed().as_secs_f64(),
            ..Default::default()
        });
    }

    /// The job is over. The app waits for this to let the next one start.
    fn end_job<R: Runtime>(&mut self, h: &Host<R>, done_ms: u64, total_ms: u64, say: String) {
        let since = if let Job::Running { since } = self.job { since } else { Instant::now() };
        self.job = Job::None;
        h.console("info", say);
        self.progress(h, false, done_ms, total_ms, since);
    }

    fn on_report<R: Runtime>(&mut self, h: &Host<R>, r: Report) {
        emit(h.app, "laser-status", Status { state: state_name(&r.state).into(), x: r.x, y: r.y, mx: r.x, my: r.y, has_pos: true, ..Default::default() });
        let was = std::mem::replace(&mut self.state, r.state.clone());
        match (self.job, r.state.as_str()) {
            (Job::Ready, "running") => {
                h.console("info", "The button was pressed: the job is running.".into());
                let since = Instant::now();
                self.job = Job::Running { since };
                self.progress(h, true, r.done_ms, r.total_ms, since);
            }
            (Job::Running { since }, "running") => self.progress(h, true, r.done_ms, r.total_ms, since),
            (Job::Running { since }, "idle") => {
                self.end_job(h, r.total_ms, r.total_ms, format!("Job complete in {:.1} s.", since.elapsed().as_secs_f64()))
            }
            (Job::Ready, "idle") => self.end_job(h, 0, 0, "The laser dropped the job without running it.".into()),
            (_, "alarm") if was != "alarm" => {
                if self.job != Job::None {
                    self.end_job(h, 0, 0, "The job stopped.".into());
                }
                h.alert("The laser reports an alarm. Check it before you go on.".into());
            }
            _ => {}
        }
    }

    /// Why the laser can't take a frame or a job now.
    fn busy(&self) -> Option<String> {
        match self.state.as_str() {
            "idle" => None,
            "ready" => Some("A job is waiting for the laser's button. Press it, or press Stop in PiLight first.".into()),
            s => Some(format!("The laser is busy ({s}). Wait until it's idle.")),
        }
    }

    fn send_job<R: Runtime>(&mut self, h: &Host<R>, job: &pilight_core::plan::Job, m: &Machine, thickness: f64) -> Result<(), String> {
        if let Some(why) = self.busy() {
            return Err(why);
        }
        let ctx = pilight_core::plugin::JobCtx { thickness, ..Default::default() };
        let file = match pilight_core::plugin::plugin_for(m).job_file(job, m, &ctx)? {
            pilight_core::plugin::JobFile::Upload(b) => b,
            _ => return Err("This isn't an Acme job.".into()),
        };
        upload_event(h.app, "sending", file.len());
        self.client.upload(&file)?;
        if let Err(e) = self.client.arm() {
            // it may have heard that, with only its answer lost: never leave a job the button would start
            return Err(match self.client.stop() {
                Ok(()) => e,
                Err(_) => {
                    h.alert("The laser stopped answering while it got the job ready. Don't press its button: turn the laser off and on first.".into());
                    e
                }
            });
        }
        Ok(())
    }
}

impl<R: Runtime> Session<R> for AcmeSession {
    fn line(&mut self, h: &Host<R>, _line: String) {
        h.console("error", "This laser doesn't take typed commands over Wi-Fi.".into());
    }

    fn planned_frame(&mut self, h: &Host<R>, path: Vec<(f64, f64)>, m: Box<Machine>, _thickness: f64) {
        let sent = match self.busy() {
            Some(why) => Err(why),
            None => pilight_core::acme::frame_box(&path, &m).and_then(|b| self.client.frame(&b)),
        };
        match sent {
            Ok(()) => h.console("info", "Framing with the red dot…".into()),
            Err(e) => h.console("error", format!("Could not frame: {e}")),
        }
    }

    fn planned_job(&mut self, h: &Host<R>, job: Box<pilight_core::plan::Job>, m: Box<Machine>, thickness: f64, _task: String) -> Next {
        match self.send_job(h, &job, &m, thickness) {
            Ok(()) => {
                // don't wait for the next report: a second Start must be refused from now on
                self.job = Job::Ready;
                self.state = "ready".into();
                upload_event(h.app, "done", 0);
                h.console("info", "Ready ✓ Press the button on the laser to start.".into());
            }
            Err(e) => {
                upload_event(h.app, "failed", 0);
                h.console("error", format!("Could not send the job: {e}"));
            }
        }
        Next::Go
    }

    /// Pause (`!`) and carry on (`~`), as the app sends them to every laser.
    fn realtime(&mut self, h: &Host<R>, byte: u8) {
        let done = match byte {
            b'!' => self.client.pause(),
            // only a paused job: this must never start one that waits for the button
            b'~' if self.state == "paused" => self.client.resume(),
            _ => return,
        };
        if let Err(e) = done {
            h.console("error", format!("The laser didn't take that: {e}"));
        }
    }

    fn stop(&mut self, h: &Host<R>) {
        match self.client.stop() {
            Ok(()) => {
                self.state = "idle".into();
                if self.job == Job::None {
                    h.console("info", "Stopped.".into());
                } else {
                    self.end_job(h, 0, 0, "Stopped.".into());
                }
            }
            // a Stop that didn't get through is never just a line in the Console
            Err(e) => h.alert(format!("The laser didn't answer Stop ({e}). Stop it at the laser now.")),
        }
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        // the runner calls this over and over: ask five times a second, and rest in between
        if self.asked.elapsed() < Duration::from_millis(200) {
            std::thread::sleep(Duration::from_millis(10));
            return Next::Go;
        }
        self.asked = Instant::now();
        match self.client.report() {
            Ok(r) => {
                self.on_report(h, r);
                Next::Go
            }
            Err(e) => {
                let say = format!("Lost the laser: {e}.");
                if let Job::Running { .. } = self.job {
                    h.alert(format!("{say} Its job may still be running: check the laser."));
                } else {
                    h.console("error", say); // `close` deals with a job that waits for the button
                }
                Next::Quit
            }
        }
    }

    /// The connection is ending: take back a job nobody started yet, and stop a frame. A running job carries on; the
    /// laser holds all of it.
    fn close(&mut self, h: &Host<R>) {
        if self.job == Job::Ready || self.state == "framing" {
            if let Err(e) = self.client.stop() {
                h.alert(format!("PiLight couldn't take the job back from the laser ({e}). Don't press its button: turn the laser off and on first."));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acme::fake;
    use std::sync::mpsc::{channel, Sender};
    use std::sync::{Arc, Mutex};
    use tauri::{test::MockRuntime, Listener};

    /// PiLight's side of a connection to the pretend laser.
    struct Bench {
        _app: tauri::App<MockRuntime>,
        laser: fake::Shared,
        tx: Sender<Cmd>,
        log: Arc<Mutex<Vec<String>>>,
        thread: std::thread::JoinHandle<()>,
    }

    impl Bench {
        fn new(job_ms: u64) -> Bench {
            let (address, laser) = fake::start("127.0.0.1:0", job_ms);
            let app = tauri::test::mock_app();
            let log = Arc::new(Mutex::new(Vec::new()));
            for name in ["laser-console", "laser-alert", "laser-progress", "laser-closed"] {
                let log = log.clone();
                app.listen_any(name, move |e| log.lock().unwrap().push(format!("{name} {}", e.payload())));
            }
            let (tx, rx) = channel();
            let (h, client) = (app.handle().clone(), Acme::connect(&address).unwrap());
            let thread = std::thread::spawn(move || run(&h, &rx, &mut AcmeSession::new(client)));
            Bench { _app: app, laser, tx, log, thread }
        }
        /// wait until something said holds `text` (at most 5 s)
        fn hears(&self, text: &str) {
            let end = Instant::now() + Duration::from_secs(5);
            while !self.log.lock().unwrap().iter().any(|l| l.contains(text)) {
                assert!(Instant::now() < end, "never heard {text:?}: {:#?}", self.log.lock().unwrap());
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        fn start_job(&self) {
            let m: Machine = serde_json::from_str(r#"{"controller":"grbl","family":"acme","origin":"rearLeft","bedW":300,"bedH":200,"maxRate":6000}"#).unwrap();
            let mv = |x, power, rapid| pilight_core::plan::Mv { x, y: 20.0, power, feed: 3000.0, rapid };
            let section = pilight_core::plan::Section { layer: Default::default(), moves: vec![mv(20.0, 0.0, true), mv(60.0, 0.5, false)], depth: 0.0, repeat: 1 };
            let job = pilight_core::plan::Job { sections: vec![section], ..Default::default() };
            self.tx.send(Cmd::JobV2(Box::new(job), Box::new(m), 0.0, String::new())).unwrap();
        }
        fn leave(self) -> (Vec<String>, String) {
            self.tx.send(Cmd::Disconnect).unwrap();
            self.thread.join().unwrap();
            let l = self.laser.lock().unwrap();
            (l.asked.clone(), l.state.clone())
        }
    }

    #[test]
    fn a_job_waits_for_the_button_then_runs_to_the_end() {
        let b = Bench::new(500);
        b.start_job();
        b.hears("Press the button");
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(b.laser.lock().unwrap().state, "ready", "nothing burns before the button");
        b.laser.lock().unwrap().press();
        b.hears("Job complete");
        b.hears("\"running\":false");
        assert_eq!(b.leave().0, ["upload", "arm"]);
    }

    #[test]
    fn stop_ends_a_running_job() {
        let b = Bench::new(60_000);
        b.start_job();
        b.hears("Press the button");
        b.laser.lock().unwrap().press();
        b.hears("the job is running");
        b.tx.send(Cmd::Stop).unwrap();
        b.hears("Stopped.");
        b.hears("\"running\":false");
        assert!(!b.log.lock().unwrap().iter().any(|l| l.contains("Job complete")), "a stopped job isn't a finished one");
        assert_eq!(b.leave().1, "idle");
    }

    #[test]
    fn a_job_whose_answer_got_lost_is_taken_back() {
        let b = Bench::new(60_000);
        b.laser.lock().unwrap().hang_up_on = "arm".into();
        b.start_job();
        b.hears("Could not send the job");
        assert_eq!(b.leave(), (vec!["upload".to_string(), "arm".into(), "stop".into()], "idle".into()));
    }

    #[test]
    fn losing_the_laser_during_a_job_is_an_alert() {
        let b = Bench::new(60_000);
        b.start_job();
        b.hears("Press the button");
        b.laser.lock().unwrap().press();
        b.hears("the job is running");
        b.laser.lock().unwrap().hang_up_on = "status".into();
        b.hears("Its job may still be running");
        b.hears("laser-alert");
        b.hears("laser-closed");
    }

    #[test]
    fn disconnecting_takes_back_a_job_nobody_started() {
        let b = Bench::new(60_000);
        b.start_job();
        b.hears("Press the button");
        assert_eq!(b.leave(), (vec!["upload".to_string(), "arm".into(), "stop".into()], "idle".into()));
    }
}
