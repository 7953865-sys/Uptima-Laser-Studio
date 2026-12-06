//! The session runner (`run`) and a session on it end to end: the GRBL session on the virtual laser, as the app
//! runs it, and a stand-in session that records what the runner calls.

use super::*;
use std::sync::atomic::AtomicU64;
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use tauri::test::MockRuntime;
use tauri::Listener;

type Mock = MockRuntime;

/// Every event of these names the app emits, as (name, payload), in order.
fn record(app: &AppHandle<Mock>, names: &[&'static str]) -> Arc<Mutex<Vec<(String, String)>>> {
    let log = Arc::new(Mutex::new(Vec::new()));
    for &n in names {
        let log = log.clone();
        app.listen_any(n, move |e| log.lock().unwrap().push((n.to_string(), e.payload().to_string())));
    }
    log
}

/// Wait until `ok` holds for the events so far (at most 10 s).
fn wait_for(log: &Arc<Mutex<Vec<(String, String)>>>, ok: impl Fn(&[(String, String)]) -> bool) -> bool {
    let end = Instant::now() + Duration::from_secs(10);
    while Instant::now() < end {
        if ok(&log.lock().unwrap()) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

fn console_has(ev: &[(String, String)], text: &str) -> bool {
    ev.iter().any(|(n, p)| n == "laser-console" && p.contains(text))
}

#[test]
fn a_job_on_the_virtual_laser_runs_to_the_end() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-progress", "laser-closed"]);
    let machine: Machine = serde_json::from_str(r#"{"bedW":100,"bedH":100,"maxRate":6000}"#).unwrap();
    // 50× real time, so a small square takes a moment
    let speed = Arc::new(AtomicU64::new(50.0f64.to_bits()));
    let link: Box<dyn Link> = Box::new(crate::link::VirtualLink::new(100.0, 100.0, 6000.0, speed, Box::new(|_| {})));
    let (tx, rx) = channel();
    let h2 = h.clone();
    let t = std::thread::spawn(move || run_grbl(h2, link, machine, rx, Flow::grbl()));
    let job: Vec<String> = ["G90", "M4 S0", "G0 X10 Y10", "G1 X20 Y10 S100 F3000", "G1 X20 Y20", "G1 X10 Y20", "G1 X10 Y10", "M5"].iter().map(|s| s.to_string()).collect();
    tx.send(Cmd::Job(job)).unwrap();
    assert!(wait_for(&log, |ev| console_has(ev, "Job complete")), "the job finishes: {:?}", log.lock().unwrap());
    let ev = log.lock().unwrap().clone();
    assert!(console_has(&ev, "Connected via virtual laser"));
    assert!(console_has(&ev, "Job started: 8 lines"));
    assert!(ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":false") && p.contains("\"acked\":8")), "the last progress says all 8 lines were taken");
    tx.send(Cmd::Disconnect).unwrap();
    t.join().unwrap();
    let ev = log.lock().unwrap().clone();
    let last_two: Vec<&str> = ev.iter().rev().take(2).map(|(n, _)| n.as_str()).collect();
    assert_eq!(last_two, ["laser-console", "laser-closed"], "closed, then \"Disconnected.\"");
    assert!(ev.last().unwrap().1.contains("Disconnected."));
}

#[test]
fn stop_on_the_virtual_laser_ends_the_job() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-progress"]);
    let machine: Machine = serde_json::from_str(r#"{"bedW":100,"bedH":100,"maxRate":6000}"#).unwrap();
    // real time: a long job, stopped early
    let speed = Arc::new(AtomicU64::new(1.0f64.to_bits()));
    let link: Box<dyn Link> = Box::new(crate::link::VirtualLink::new(100.0, 100.0, 6000.0, speed, Box::new(|_| {})));
    let (tx, rx) = channel();
    let h2 = h.clone();
    let t = std::thread::spawn(move || run_grbl(h2, link, machine, rx, Flow::grbl()));
    let job: Vec<String> = (0..200).map(|i| format!("G1 X{} Y{} S50 F600", 10 + i % 80, 10 + (i * 7) % 80)).collect();
    tx.send(Cmd::Job(job)).unwrap();
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":true"))));
    tx.send(Cmd::Stop).unwrap();
    assert!(wait_for(&log, |ev| console_has(ev, "Stopped (soft reset).")));
    assert!(wait_for(&log, |ev| ev.iter().any(|(n, p)| n == "laser-progress" && p.contains("\"running\":false"))));
    assert!(!console_has(&log.lock().unwrap(), "Job complete"), "a stopped job isn't reported complete");
    drop(tx); // the app going away ends the session too
    t.join().unwrap();
}

/// Records what the runner calls, and quits from `poll` when told to.
struct Stand {
    calls: Arc<Mutex<Vec<String>>>,
    quit_after: Option<usize>,
    polls: usize,
}

impl Session<Mock> for Stand {
    fn line(&mut self, _h: &Host<Mock>, l: String) {
        self.calls.lock().unwrap().push(format!("line {l}"));
    }
    fn stop(&mut self, _h: &Host<Mock>) {
        self.calls.lock().unwrap().push("stop".into());
    }
    fn prompt_ok(&mut self, _h: &Host<Mock>) {
        self.calls.lock().unwrap().push("prompt_ok".into());
    }
    fn photo(&mut self, _h: &Host<Mock>, camera: String, _t: f64) -> Next {
        self.calls.lock().unwrap().push(format!("photo {camera}"));
        if camera == "quit" { Next::Quit } else { Next::Go }
    }
    fn poll(&mut self, _h: &Host<Mock>) -> Next {
        self.polls += 1;
        std::thread::sleep(Duration::from_millis(1));
        if self.quit_after.is_some_and(|n| self.polls >= n) { Next::Quit } else { Next::Go }
    }
    fn close(&mut self, _h: &Host<Mock>) {
        self.calls.lock().unwrap().push("close".into());
    }
}

#[test]
fn the_runner_hands_each_command_to_its_method_in_order_and_closes_once() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log = record(&h, &["laser-console", "laser-closed"]);
    let calls = Arc::new(Mutex::new(Vec::new()));
    let (tx, rx) = channel();
    for c in [Cmd::Line("G0 X1".into()), Cmd::Realtime(b'?'), Cmd::PromptOk, Cmd::Stop, Cmd::CameraSnap("far".into(), 0.0), Cmd::Disconnect, Cmd::Line("never".into())] {
        tx.send(c).unwrap();
    }
    let mut s = Stand { calls: calls.clone(), quit_after: None, polls: 0 };
    run(&h, &rx, &mut s);
    // realtime isn't taken by this session: the default ignores it; nothing after Disconnect is handled
    assert_eq!(*calls.lock().unwrap(), ["line G0 X1", "prompt_ok", "stop", "photo far", "close"]);
    assert!(wait_for(&log, |ev| ev.len() == 2));
    let ev = log.lock().unwrap().clone();
    assert_eq!(ev[0].0, "laser-closed");
    assert!(ev[1].1.contains("Disconnected."));
}

#[test]
fn a_method_or_poll_can_end_the_connection() {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    // a method says Quit (the X1's lid wait heard Disconnect): the rest of the queue isn't handled
    let calls = Arc::new(Mutex::new(Vec::new()));
    let (tx, rx) = channel();
    tx.send(Cmd::CameraSnap("quit".into(), 0.0)).unwrap();
    tx.send(Cmd::Stop).unwrap();
    run(&h, &rx, &mut Stand { calls: calls.clone(), quit_after: None, polls: 0 });
    assert_eq!(*calls.lock().unwrap(), ["photo quit", "close"]);
    // poll says Quit (the connection was lost), with the app still connected
    let calls = Arc::new(Mutex::new(Vec::new()));
    let (_tx, rx) = channel::<Cmd>();
    let mut s = Stand { calls: calls.clone(), quit_after: Some(3), polls: 0 };
    run(&h, &rx, &mut s);
    assert_eq!(s.polls, 3);
    assert_eq!(*calls.lock().unwrap(), ["close"]);
}
