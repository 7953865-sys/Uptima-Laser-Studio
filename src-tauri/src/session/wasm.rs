//! A sandboxed plug-in's session (docs/PLUGINS.md §6): a manufacturer's WebAssembly plug-in
//! (`pilight-plugin-host`) runs the laser through the link PiLight opened. PiLight keeps the link: the plug-in only
//! reads and writes it through the host, and if it fails or breaks a rule, the session ends and the link closes.
//! Stop always works: a plug-in that doesn't stop is stopped and its link closed.
//!
//! Not yet reachable from the app: choosing a sandboxed plug-in for a laser (a device naming one, installing it)
//! is Phase 2's next step. The tests run the sample plug-in on the virtual laser.

use std::sync::mpsc::Receiver;
use std::time::Instant;

use pilight_plugin_host::{Console, Fault, Io, Manifest, Plugin};
use tauri::{AppHandle, Emitter, Runtime};

use super::{closed, run, Cmd, ConsoleMsg, Host, Next, Progress, Session, Status};
use crate::link::Link;

/// What a plug-in reaches: its laser's link and the app's laser events.
struct AppIo<R: Runtime> {
    app: AppHandle<R>,
    link: Box<dyn Link>,
    /// when the running job started (the plug-in has no clock)
    started: Option<Instant>,
}

impl<R: Runtime> Io for AppIo<R> {
    fn write(&mut self, b: &[u8]) -> std::io::Result<()> {
        self.link.write_all(b)
    }
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.link.read(buf)
    }
    fn console(&mut self, kind: Console, text: &str) {
        let dir = match kind {
            Console::Info => "info",
            Console::Error => "error",
            Console::Sent => "tx",
            Console::Received => "rx",
        };
        let _ = self.app.emit("laser-console", ConsoleMsg { dir, text: text.to_string() });
    }
    fn status(&mut self, s: pilight_plugin_host::Status) {
        let [x, y, z] = s.pos.unwrap_or_default();
        let _ = self.app.emit("laser-status", Status { state: s.state, x, y, mx: x, my: y, mz: z, has_pos: s.pos.is_some(), ..Default::default() });
    }
    fn progress(&mut self, p: pilight_plugin_host::Progress) {
        let started = *self.started.get_or_insert_with(Instant::now);
        let elapsed_s = started.elapsed().as_secs_f64();
        if !p.running {
            self.started = None;
        }
        let _ = self.app.emit(
            "laser-progress",
            Progress { running: p.running, by_time: false, estimate_s: 0.0, sent: p.sent, acked: p.acked, total: p.total, errors: p.errors, elapsed_s },
        );
    }
}

pub struct WasmSession<R: Runtime> {
    plugin: Plugin<AppIo<R>>,
    /// the plug-in failed: end the connection at the next poll
    lost: bool,
}

impl<R: Runtime> WasmSession<R> {
    fn failed(&mut self, h: &Host<R>, f: Fault) {
        h.console("error", f.0);
        self.lost = true;
    }
}

impl<R: Runtime> Session<R> for WasmSession<R> {
    fn line(&mut self, h: &Host<R>, line: String) {
        if let Err(f) = self.plugin.line(&line) {
            self.failed(h, f);
        }
    }
    fn job(&mut self, h: &Host<R>, lines: Vec<String>) {
        if let Err(f) = self.plugin.job(&lines) {
            self.failed(h, f);
        }
    }
    /// a frame is G-code with the laser off: the plug-in runs it as a job
    fn frame(&mut self, h: &Host<R>, lines: Vec<String>) {
        self.job(h, lines);
    }
    fn stop(&mut self, h: &Host<R>) {
        if let Err(f) = self.plugin.stop() {
            // Stop always works: a plug-in that can't stop loses its link (the runner closes it next)
            self.failed(h, f);
            h.console("error", "PiLight closed the connection to stop the laser.".into());
        }
    }
    fn poll(&mut self, h: &Host<R>) -> Next {
        if self.lost {
            return Next::Quit;
        }
        match self.plugin.poll() {
            Ok(pilight_plugin_host::Next::Go) => Next::Go,
            Ok(pilight_plugin_host::Next::Quit) => Next::Quit,
            Err(f) => {
                h.console("error", f.0);
                Next::Quit
            }
        }
    }
    fn close(&mut self, _h: &Host<R>) {
        self.plugin.close();
    }
}

/// Run a sandboxed plug-in's session on `link` until it or the app ends the connection.
pub fn run_plugin<R: Runtime>(app: AppHandle<R>, link: Box<dyn Link>, manifest: Manifest, wasm: &[u8], rx: Receiver<Cmd>) {
    let say = |dir: &'static str, text: String| {
        let _ = app.emit("laser-console", ConsoleMsg { dir, text });
    };
    say("info", format!("Connected via {} (the {} plug-in, version {})", link.describe(), manifest.name, manifest.version));
    let io = AppIo { app: app.clone(), link, started: None };
    let mut plugin = match Plugin::load(manifest, wasm, io) {
        Ok(p) => p,
        Err(e) => {
            say("error", e);
            closed(&app);
            say("info", "Disconnected.".into());
            return;
        }
    };
    let opened = plugin.open();
    let mut s = WasmSession { plugin, lost: false };
    match opened {
        Ok(pilight_plugin_host::Next::Go) => {}
        Ok(pilight_plugin_host::Next::Quit) => s.lost = true,
        Err(f) => {
            say("error", f.0);
            s.lost = true;
        }
    }
    run(&app, &rx, &mut s);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;
    use std::sync::mpsc::channel;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;
    use tauri::test::MockRuntime;
    use tauri::Listener;

    const SAMPLE_WASM: &[u8] = include_bytes!("../../../plugins/sample-stream/plugin.wasm");
    const SAMPLE_JSON: &str = include_str!("../../../plugins/sample-stream/plugin.json");

    fn record(app: &AppHandle<MockRuntime>) -> Arc<Mutex<Vec<(String, String)>>> {
        let log = Arc::new(Mutex::new(Vec::new()));
        for n in ["laser-console", "laser-progress", "laser-status", "laser-closed"] {
            let log = log.clone();
            app.listen_any(n, move |e| log.lock().unwrap().push((n.to_string(), e.payload().to_string())));
        }
        log
    }

    fn wait_for(log: &Arc<Mutex<Vec<(String, String)>>>, text: &str) -> bool {
        let end = Instant::now() + Duration::from_secs(10);
        while Instant::now() < end {
            if log.lock().unwrap().iter().any(|(_, p)| p.contains(text)) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    fn virtual_link(burned: Arc<AtomicU64>) -> Box<dyn Link> {
        // 50× real time
        let speed = Arc::new(AtomicU64::new(50.0f64.to_bits()));
        Box::new(crate::link::VirtualLink::new(100.0, 100.0, 6000.0, speed, Box::new(move |b| {
            burned.fetch_add(b.len() as u64, std::sync::atomic::Ordering::Relaxed);
        })))
    }

    #[test]
    fn the_sample_plugin_runs_a_job_on_the_virtual_laser() {
        let app = tauri::test::mock_app();
        let h = app.handle().clone();
        let log = record(&h);
        let burned = Arc::new(AtomicU64::new(0));
        let link = virtual_link(burned.clone());
        let (tx, rx) = channel();
        let h2 = h.clone();
        let t = std::thread::spawn(move || run_plugin(h2, link, Manifest::parse(SAMPLE_JSON).unwrap(), SAMPLE_WASM, rx));
        let job: Vec<String> = ["G90", "M4 S0", "G0 X10 Y10", "G1 X20 Y10 S100 F3000", "G1 X20 Y20", "G1 X10 Y20", "G1 X10 Y10", "M5"].iter().map(|s| s.to_string()).collect();
        tx.send(Cmd::Job(job)).unwrap();
        assert!(wait_for(&log, "Job complete: 8 lines, 0 errors."), "{:?}", log.lock().unwrap());
        let ev = log.lock().unwrap().clone();
        assert!(ev.iter().any(|(_, p)| p.contains("Connected via virtual laser (the Sample Streamer plug-in, version 1.0.0)")));
        assert!(ev.iter().any(|(_, p)| p.contains("Sample Streamer plug-in ready.")));
        assert!(ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":false") && p.contains("\"acked\":8")));
        assert!(ev.iter().any(|(n, p)| n == "laser-status" && p.contains("\"state\":\"Idle\"")));
        // give the virtual laser time to finish the moves
        let end = Instant::now() + Duration::from_secs(5);
        while burned.load(std::sync::atomic::Ordering::Relaxed) == 0 && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(burned.load(std::sync::atomic::Ordering::Relaxed) > 0, "the virtual laser burned the square");
        tx.send(Cmd::Disconnect).unwrap();
        t.join().unwrap();
        assert!(wait_for(&log, "Disconnected."));
        assert!(log.lock().unwrap().iter().any(|(n, _)| n == "laser-closed"));
    }

    #[test]
    fn stop_mid_job_resets_the_laser() {
        let app = tauri::test::mock_app();
        let h = app.handle().clone();
        let log = record(&h);
        let (tx, rx) = channel();
        let h2 = h.clone();
        let t = std::thread::spawn(move || run_plugin(h2, virtual_link(Arc::new(AtomicU64::new(0))), Manifest::parse(SAMPLE_JSON).unwrap(), SAMPLE_WASM, rx));
        // a long job: Stop comes before it ends
        let job: Vec<String> = (0..2000).map(|i| format!("G1 X{} Y10 S100 F600", 10 + i % 50)).collect();
        tx.send(Cmd::Job(job)).unwrap();
        assert!(wait_for(&log, "Job started: 2000 lines."));
        tx.send(Cmd::Stop).unwrap();
        assert!(wait_for(&log, "Job stopped."), "{:?}", log.lock().unwrap());
        assert!(!log.lock().unwrap().iter().any(|(_, p)| p.contains("Job complete")));
        tx.send(Cmd::Disconnect).unwrap();
        t.join().unwrap();
    }

    #[test]
    fn a_plugin_that_wont_load_closes_the_connection() {
        let app = tauri::test::mock_app();
        let h = app.handle().clone();
        let log = record(&h);
        let (_tx, rx) = channel();
        let mut m = Manifest::parse(SAMPLE_JSON).unwrap();
        m.name = "Broken".into();
        run_plugin(h, virtual_link(Arc::new(AtomicU64::new(0))), m, b"not wasm", rx);
        let ev = log.lock().unwrap().clone();
        assert!(ev.iter().any(|(_, p)| p.contains("The Broken plug-in can't be loaded")), "{ev:?}");
        assert!(ev.iter().any(|(n, _)| n == "laser-closed"));
    }
}
