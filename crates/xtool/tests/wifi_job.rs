//! End-to-end: PiLight D1 G-code → Wi-Fi API → virtual D1 → burns.

use std::net::TcpListener;
use std::thread;
use std::time::{Duration, Instant};

use pilight_core::model::*;
use pilight_core::{generate, machine, ImageStore};
use xtool::virtual_d1::{new_state, serve, Run};
use xtool::XtoolD;

fn job() -> (String, f64) {
    let mut doc = Doc::default();
    doc.layers.push(Layer { id: "a".into(), speed: 40.0, ..Default::default() });
    let sq = |x: f64, y: f64, s: f64| Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true);
    doc.items.push(Item::Vector(VectorItem { id: "1".into(), layer_id: "a".into(), name: "sq".into(), paths: vec![sq(20.0, 20.0, 40.0), sq(30.0, 30.0, 10.0)] }));
    let m = machine::presets().into_iter().find(|m| m.id == "xtool-d1pro").unwrap();
    let out = generate(&doc, &m, &ImageStore::new()).unwrap();
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);
    (out.gcode, out.stats.cut_mm)
}

fn server(speed: f64) -> (XtoolD, xtool::virtual_d1::Shared) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap().to_string();
    let st = new_state(430.0, 400.0);
    let s2 = st.clone();
    thread::spawn(move || serve(l, s2, speed));
    (XtoolD::new(&addr), st)
}

fn wait_idle(c: &XtoolD, limit: Duration) -> xtool::Status {
    let t = Instant::now();
    loop {
        let s = c.status().unwrap();
        if s.working == 0 || t.elapsed() > limit {
            return s;
        }
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn upload_run_and_finish() {
    let (gcode, cut) = job();
    let (c, st) = server(400.0);
    c.ping().unwrap();
    assert!(c.machine_type().unwrap().contains("D1"));
    c.start_job(&gcode).unwrap();
    assert_eq!(c.status().unwrap().working, 1);
    let s = wait_idle(&c, Duration::from_secs(20));
    assert_eq!(s.working, 0, "job did not finish");
    assert!((s.progress - 100.0).abs() < 1e-6, "progress {}", s.progress);
    let state = st.lock().unwrap();
    assert!(state.log.is_empty(), "machine errors: {:?}", state.log);
    let burned: f64 = state.burns.iter().map(|b| ((b.x1 - b.x0).hypot(b.y1 - b.y0)) as f64).sum();
    assert!((burned - cut).abs() < 0.01, "burned {burned} vs planned {cut}");
}

#[test]
fn pause_resume_stop() {
    let (gcode, _) = job();
    let (c, st) = server(2.0); // slow so we can interrupt it
    c.start_job(&gcode).unwrap();
    thread::sleep(Duration::from_millis(300));
    c.control("pause").unwrap();
    let burned_at_pause = st.lock().unwrap().burns.len();
    thread::sleep(Duration::from_millis(300));
    assert_eq!(st.lock().unwrap().burns.len(), burned_at_pause, "laser kept burning while paused");
    assert_eq!(st.lock().unwrap().run, Run::Paused);
    c.control("resume").unwrap();
    thread::sleep(Duration::from_millis(200));
    assert!(st.lock().unwrap().burns.len() > burned_at_pause, "did not resume");
    c.control("stop").unwrap();
    assert_eq!(c.status().unwrap().working, 0);
    assert!(c.control("stop").is_err(), "second stop should report fail");
}

#[test]
fn missing_file_and_framing() {
    let (c, st) = server(400.0);
    assert!(c.run("/nope.gcode").is_err());
    c.frame("G90\nM5\nG1 X10 Y10 F3000\nG1 X50 Y10\nG1 X50 Y50\nG1 X10 Y50\nG1 X10 Y10\n").unwrap();
    wait_idle(&c, Duration::from_secs(10));
    assert!(st.lock().unwrap().burns.is_empty(), "framing must not burn");
    c.cmd("G0 X5 Y5").unwrap();
    assert!(c.cmd("Q99").is_err());
}
