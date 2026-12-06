//! Sandboxed plug-ins: the sample plug-in (plugins/sample-stream) on PiLight's virtual laser (the GRBL emulator),
//! and plug-ins that break the rules.

use std::io;
use std::time::{Duration, Instant};

use grbl_sim::Emulator;
use pilight_plugin_host::*;

const SAMPLE_WASM: &[u8] = include_bytes!("../../../plugins/sample-stream/plugin.wasm");
const SAMPLE_JSON: &str = include_str!("../../../plugins/sample-stream/plugin.json");

/// The virtual laser, with everything the plug-in does recorded.
struct Virtual {
    emu: Emulator,
    pending: Vec<u8>,
    written: Vec<u8>,
    console: Vec<(Console, String)>,
    statuses: Vec<Status>,
    progress: Vec<Progress>,
    burns: usize,
    /// each read waits this long (a slow link)
    read_wait: Duration,
}

impl Virtual {
    fn new() -> Self {
        let mut emu = Emulator::new(100.0, 100.0, 6000.0);
        let pending = emu.take_output().into_bytes();
        Virtual { emu, pending, written: vec![], console: vec![], statuses: vec![], progress: vec![], burns: 0, read_wait: Duration::ZERO }
    }
    fn said(&self, text: &str) -> bool {
        self.console.iter().any(|(_, t)| t.contains(text))
    }
}

impl Io for Virtual {
    fn write(&mut self, b: &[u8]) -> io::Result<()> {
        self.written.extend_from_slice(b);
        self.emu.feed(b);
        self.pending.extend_from_slice(self.emu.take_output().as_bytes());
        Ok(())
    }
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        std::thread::sleep(self.read_wait);
        // 50 ms of laser time per read
        self.emu.tick(0.05);
        self.burns += self.emu.take_burns().len();
        self.pending.extend_from_slice(self.emu.take_output().as_bytes());
        let n = buf.len().min(self.pending.len());
        buf[..n].copy_from_slice(&self.pending[..n]);
        self.pending.drain(..n);
        Ok(n)
    }
    fn console(&mut self, kind: Console, text: &str) {
        self.console.push((kind, text.to_string()));
    }
    fn status(&mut self, s: Status) {
        self.statuses.push(s);
    }
    fn progress(&mut self, p: Progress) {
        self.progress.push(p);
    }
}

fn sample() -> Plugin<Virtual> {
    Plugin::load(Manifest::parse(SAMPLE_JSON).unwrap(), SAMPLE_WASM, Virtual::new()).unwrap()
}

fn square() -> Vec<String> {
    ["G90", "M4 S0", "G0 X10 Y10", "G1 X20 Y10 S100 F3000 ; first side", "G1 X20 Y20", "G1 X10 Y20", "", "G1 X10 Y10", "M5"].iter().map(|s| s.to_string()).collect()
}

/// Poll until `done` holds (at most 2000 polls).
fn poll_until(p: &mut Plugin<Virtual>, done: impl Fn(&mut Plugin<Virtual>) -> bool) {
    for _ in 0..2000 {
        assert_eq!(p.poll(), Ok(Next::Go));
        if done(p) {
            return;
        }
    }
    panic!("never got there: {:?}", p.io().console);
}

#[test]
fn the_sample_runs_a_job_on_the_virtual_laser() {
    let mut p = sample();
    assert_eq!(p.manifest.id, "sample-stream");
    assert_eq!(p.open(), Ok(Next::Go));
    assert!(p.io().said("Sample Streamer plug-in ready."));
    p.job(&square()).unwrap();
    assert!(p.job_running());
    poll_until(&mut p, |p| !p.job_running());
    let io = p.io();
    // comments and blank lines are left out: 8 lines
    assert!(io.said("Job started: 8 lines."), "{:?}", io.console);
    assert!(io.said("Job complete: 8 lines, 0 errors."), "{:?}", io.console);
    assert_eq!(io.progress.last(), Some(&Progress { running: false, sent: 8, acked: 8, total: 8, errors: 0 }));
    assert_eq!(io.statuses.first().map(|s| s.state.as_str()), Some("Run"));
    assert_eq!(io.statuses.last().map(|s| s.state.as_str()), Some("Idle"));
    let sent = String::from_utf8_lossy(&io.written).to_string();
    assert!(sent.contains("G1 X20 Y10 S100 F3000\n"), "the comment is stripped: {sent:?}");
    // the virtual laser burned the square's sides
    for _ in 0..100 {
        assert_eq!(p.poll(), Ok(Next::Go));
    }
    assert!(p.io().burns > 0, "the laser burned");
    assert!(p.fault().is_none());
}

#[test]
fn stop_stops_the_laser_and_ends_the_job() {
    let mut p = sample();
    p.open().unwrap();
    p.job(&square()).unwrap();
    for _ in 0..3 {
        p.poll().unwrap();
    }
    p.stop().unwrap();
    assert!(!p.job_running());
    let io = p.io();
    assert_eq!(io.written.last(), Some(&0x18), "a GRBL soft reset goes out");
    assert!(io.said("Job stopped."));
    assert!(!io.progress.last().unwrap().running);
    // after Stop, poll may not write to the laser
    let before = p.io().written.len();
    for _ in 0..20 {
        p.poll().unwrap();
    }
    assert_eq!(p.io().written.len(), before);
}

#[test]
fn a_typed_line_goes_out_and_its_answer_comes_back() {
    let mut p = sample();
    p.open().unwrap();
    p.line("$I ; build info").unwrap();
    assert!(String::from_utf8_lossy(&p.io().written).ends_with("$I\n"));
    for _ in 0..10 {
        p.poll().unwrap();
    }
    assert!(p.io().console.iter().any(|(k, _)| *k == Console::Received), "{:?}", p.io().console);
}

// ---------------------------------------------------------------------------------------- plug-ins that misbehave

fn manifest(name: &str) -> Manifest {
    Manifest { id: name.into(), name: name.into(), version: "1.0.0".into(), plugin_api: PLUGIN_API, drivers: vec!["x".into()], wasm: "plugin.wasm".into() }
}

/// A plug-in from WebAssembly text: the imports and `pilight_api` / `pilight_alloc` are added, `body` gives the rest.
fn wat(body: &str) -> Vec<u8> {
    let src = format!(
        r#"(module
            (import "pilight" "link_write" (func $write (param i32 i32) (result i32)))
            (import "pilight" "link_read" (func $read (param i32 i32) (result i32)))
            (import "pilight" "console" (func $console (param i32 i32 i32)))
            (import "pilight" "status" (func $status (param i32 i32)))
            (import "pilight" "job_done" (func $done))
            (memory (export "memory") 1)
            (global $result (mut i32) (i32.const 0))
            (func (export "pilight_api") (result i32) (i32.const 1))
            (func (export "pilight_alloc") (param i32) (result i32) (i32.const 1024))
            {body})"#
    );
    wat::parse_str(src).unwrap()
}

fn load(name: &str, body: &str) -> Result<Plugin<Virtual>, String> {
    Plugin::load(manifest(name), &wat(body), Virtual::new())
}

#[test]
fn a_plugin_that_never_answers_is_stopped() {
    let mut p = load("spinner", r#"(func (export "poll") (result i32) (loop $l (br $l)) (i32.const 0))"#).unwrap();
    let t = Instant::now();
    let f = p.poll().unwrap_err();
    assert!(f.0.contains("spinner plug-in stopped working: it ran too long"), "{f}");
    assert!(t.elapsed() < Duration::from_secs(10));
    // stopped for good
    assert_eq!(p.poll(), Err(f.clone()));
    assert_eq!(p.stop(), Err(f));
}

#[test]
fn a_plugin_that_keeps_waiting_on_the_laser_is_stopped() {
    // reads forever; each read waits, so the time limit ends it, not the instruction count
    let mut p = load("waiter", r#"(func (export "poll") (result i32) (loop $l (drop (call $read (i32.const 0) (i32.const 16))) (br $l)) (i32.const 0))"#).unwrap();
    p.io().read_wait = Duration::from_millis(20);
    let f = p.poll().unwrap_err();
    assert!(f.0.contains("took too long"), "{f}");
}

#[test]
fn a_plugin_cannot_fire_on_its_own() {
    // poll writes "M3 S1000" every time and keeps what link_write said
    let body = r#"
        (data (i32.const 0) "M3 S1000\n")
        (func (export "poll") (result i32) (global.set $result (call $write (i32.const 0) (i32.const 9))) (i32.const 0))
        (func (export "job") (param i32 i32))
        (func (export "said") (result i32) (global.get $result))"#;
    let mut p = load("eager", body).unwrap();
    p.poll().unwrap();
    p.poll().unwrap();
    assert!(p.io().written.is_empty(), "refused with no job running");
    assert_eq!(p.io().console.iter().filter(|(_, t)| t.contains("PiLight refused it")).count(), 1, "said once");
    // during a job it may send
    p.job(&["G1 X1".into()]).unwrap();
    p.poll().unwrap();
    assert_eq!(p.io().written, b"M3 S1000\n");
    // Stop ends the job: refused again
    p.stop().unwrap();
    p.poll().unwrap();
    assert_eq!(p.io().written, b"M3 S1000\n");
}

#[test]
fn job_done_ends_the_plugins_right_to_send() {
    let body = r#"
        (data (i32.const 0) "G1 X1\n")
        (func (export "job") (param i32 i32))
        (func (export "poll") (result i32) (drop (call $write (i32.const 0) (i32.const 6))) (call $done) (i32.const 0))"#;
    let mut p = load("once", body).unwrap();
    p.job(&["G1 X1".into()]).unwrap();
    p.poll().unwrap();
    assert!(!p.job_running());
    p.poll().unwrap();
    assert_eq!(p.io().written, b"G1 X1\n", "the second poll's write was refused");
}

#[test]
fn a_plugin_that_fails_to_stop_is_stopped_and_the_job_ends() {
    let mut p = load("stuck", r#"(func (export "poll") (result i32) (i32.const 0)) (func (export "job") (param i32 i32)) (func (export "stop") (loop $l (br $l)))"#).unwrap();
    p.job(&["G1 X1".into()]).unwrap();
    let f = p.stop().unwrap_err();
    assert!(f.0.contains("stuck plug-in stopped working"), "{f}");
    assert!(!p.job_running());
}

#[test]
fn a_plugin_that_traps_or_points_outside_its_memory_is_stopped() {
    let mut p = load("trap", r#"(func (export "poll") (result i32) unreachable)"#).unwrap();
    assert!(p.poll().unwrap_err().0.contains("it failed"));
    let mut p = load("wild", r#"(func (export "poll") (result i32) (call $console (i32.const 0) (i32.const 65530) (i32.const 100)) (i32.const 0))"#).unwrap();
    assert!(p.poll().unwrap_err().0.contains("outside its memory"));
    let mut p = load("garbled", r#"(data (i32.const 0) "{state") (func (export "poll") (result i32) (call $status (i32.const 0) (i32.const 6)) (i32.const 0))"#).unwrap();
    assert!(p.poll().unwrap_err().0.contains("status isn't readable"));
}

#[test]
fn a_plugin_cannot_take_more_memory_than_allowed() {
    // try to grow by 2000 pages (125 MiB): refused (-1), the plug-in carries on
    let mut p = load("hungry", r#"(func (export "poll") (result i32) (memory.grow (i32.const 2000)))"#).unwrap();
    assert_eq!(p.poll(), Ok(Next::Go), "memory.grow gave -1, which isn't 1 (quit)");
    let mut p = load("hungry2", r#"(func (export "poll") (result i32) (i32.eq (memory.grow (i32.const 2000)) (i32.const -1)))"#).unwrap();
    assert_eq!(p.poll(), Ok(Next::Quit), "the grow failed");
}

#[test]
fn a_plugin_must_have_the_required_parts() {
    let e = load("nopoll", "").err().unwrap();
    assert!(e.contains("no `poll` function"), "{e}");
    let e = Plugin::load(manifest("old"), &wat_without_api(), Virtual::new()).err().unwrap();
    assert!(e.contains("plug-in API 7"), "{e}");
    let e = load("badjob", r#"(func (export "poll") (result i32) (i32.const 0)) (func (export "job") (param i32))"#).err().unwrap();
    assert!(e.contains("no `job` function of the right kind"), "{e}");
    // a plug-in may not import anything but PiLight's functions
    let e = Plugin::load(manifest("files"), &wat::parse_str(r#"(module (import "wasi_snapshot_preview1" "fd_write" (func (param i32 i32 i32 i32) (result i32))))"#).unwrap(), Virtual::new()).err().unwrap();
    assert!(e.contains("can't be loaded"), "{e}");
}

fn wat_without_api() -> Vec<u8> {
    wat::parse_str(
        r#"(module (memory (export "memory") 1)
            (func (export "pilight_api") (result i32) (i32.const 7))
            (func (export "pilight_alloc") (param i32) (result i32) (i32.const 0))
            (func (export "poll") (result i32) (i32.const 0)))"#,
    )
    .unwrap()
}

#[test]
fn manifests_are_checked() {
    let m = Manifest::parse(SAMPLE_JSON).unwrap();
    assert_eq!(m.drivers, vec!["sample-stream".to_string()]);
    let bad = |j: &str| Manifest::parse(j).unwrap_err();
    assert!(bad(r#"{"id":"a b","name":"A","version":"1","pluginApi":1,"drivers":["a"]}"#).contains("id"));
    assert!(bad(r#"{"id":"a","name":"A","version":"1","pluginApi":2,"drivers":["a"]}"#).contains("API 2"));
    assert!(bad(r#"{"id":"a","name":"A","version":"1","pluginApi":1,"drivers":[]}"#).contains("no drivers"));
    assert!(bad(r#"{"id":"a","name":"A","version":"1","pluginApi":1,"drivers":["a"],"wasm":"../x.wasm"}"#).contains("file name"));
    assert_eq!(Manifest::parse(r#"{"id":"a","name":"A","version":"1","pluginApi":1,"drivers":["a"]}"#).unwrap().wasm, "plugin.wasm");
}
