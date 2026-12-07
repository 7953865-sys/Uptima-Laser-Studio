//! A session with a BSL galvo card (any laser on it): jobs, framing, Stop and status, done as ComMarker
//! Studio does in our recording of the user's COX (2026-12-02). Packets come from `pilight_core::bsl`.
//!
//! The recording has no stop command (Studio never stopped a burn), so PiLight streams a job about
//! two seconds ahead of the laser: Stop stops sending and the laser runs out within ~2 s. The
//! laser's own emergency stop is the instant stop. Framing streams the outline loop after loop
//! until Stop.

use std::collections::VecDeque;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

use pilight_core::bsl;
use tauri::AppHandle;

use crate::bsl_link::BslLink;

/// The BSL plug-in's connect side: its card on raw USB, which PiLight finds itself.
pub struct ConnectBsl;
pub static CONNECT: ConnectBsl = ConnectBsl;

impl crate::connect::Connect for ConnectBsl {
    fn id(&self) -> &'static str {
        "bsl"
    }
    fn opens(&self, kind: &str, _m: &pilight_core::Machine) -> Result<bool, String> {
        Ok(kind == "usb-galvo")
    }
    fn open(&self, cx: &crate::connect::Cx, _kind: &str, _address: &str, _machine: pilight_core::Machine) -> Result<(), String> {
        let link = BslLink::open()?;
        cx.start(move |app, rx| run_bsl(app, link, rx));
        Ok(())
    }
}
use crate::session::{Cmd, ConsoleMsg, HeightMsg, Host, MeasureHow, Next, Progress, Session, Status};

/// How far ahead of the laser PiLight sends, µs of moves.
const LEAD_US: u64 = 2_000_000;
/// Body bytes per packet (Studio's packets were up to 506 bytes in all).
const MAX_BODY: usize = 498;
/// Frame loops queued at a time.
const FRAME_LOOPS: usize = 4;

struct Run {
    frame: Option<(Vec<(f64, f64)>, Box<pilight_core::machine::Machine>)>,
    /// packets still to send, with the µs of moves in each
    queue: VecDeque<(Vec<u8>, u64)>,
    end: Vec<Vec<u8>>,
    started: Instant,
    sent_us: u64,
    total_us: u64,
    stopping: bool,
}

pub fn run_bsl(app: AppHandle, link: BslLink, rx: Receiver<Cmd>) {
    let console = |dir: &'static str, text: String| {
        crate::session::emit(&app, "laser-console", ConsoleMsg { dir, text });
    };
    // Studio's first messages, then a jump to the center
    let mut seq: u8 = 0;
    for p in bsl::hello() {
        if let Err(e) = link.status(&p) {
            console("error", format!("The laser's USB card didn't answer: {e}"));
            crate::session::closed(&app);
            return;
        }
    }
    for p in bsl::pack(&[bsl::hello_jump()], &mut seq, MAX_BODY) {
        if let Err(e) = link.command(&p) {
            console("error", format!("The laser's USB card didn't take a command: {e}"));
            crate::session::closed(&app);
            return;
        }
    }
    console("info", "Connected ✓ (BSL galvo card)".into());
    status_ev(&app, "Idle");
    let mut s = Bsl { link, seq, screen: 0x0a, run: None, last_poll: Instant::now(), last_prog: Instant::now(), failures: 0 };
    crate::session::run(&app, &rx, &mut s);
}

fn status_ev(app: &AppHandle, state: &str) {
    crate::session::emit(&app, "laser-status", Status { state: state.into(), has_pos: false, ..Default::default() });
}

/// Queue a set of records as packets, each with the µs of moves it carries.
fn queue_records(records: &[Vec<u8>], times: Option<&[u32]>, seq: &mut u8, q: &mut VecDeque<(Vec<u8>, u64)>) {
    let mut body: Vec<u8> = Vec::new();
    let mut us = 0u64;
    for (i, r) in records.iter().enumerate() {
        if !body.is_empty() && body.len() + r.len() > MAX_BODY {
            q.push_back((bsl::packet(bump(seq), &body), us));
            body.clear();
            us = 0;
        }
        body.extend_from_slice(r);
        us += times.and_then(|t| t.get(i)).copied().unwrap_or(0) as u64;
    }
    if !body.is_empty() {
        q.push_back((bsl::packet(bump(seq), &body), us));
    }
}

struct Bsl {
    link: BslLink,
    seq: u8,
    screen: u8,
    run: Option<Run>,
    last_poll: Instant,
    last_prog: Instant,
    failures: u32,
}

impl Session for Bsl {
    fn planned_job(&mut self, h: &Host, job: Box<pilight_core::plan::Job>, machine: Box<pilight_core::machine::Machine>, _thickness: f64, _task_id: String) -> Next {
        if self.run.is_some() {
            h.console("error", "The laser is still busy; stop it or wait for it to finish.".into());
            return Next::Go;
        }
        if let Some(why) = machine.power_unknown() {
            h.console("error", why);
            return Next::Go;
        }
        // the card's records, from the laser's plug-in
        let recs = match pilight_core::plugin::plugin_for(&machine).job_file(&job, &machine, &Default::default()) {
            Ok(pilight_core::plugin::JobFile::Bsl(r)) => r,
            Ok(_) => {
                h.console("error", "This laser isn't on a BSL card.".into());
                return Next::Go;
            }
            Err(e) => {
                h.console("error", e);
                return Next::Go;
            }
        };
        if recs.moves.is_empty() {
            h.console("error", "Nothing to burn.".into());
            return Next::Go;
        }
        for p in bsl::before_job(self.screen) {
            let _ = self.link.status(&p);
        }
        let mut q = VecDeque::new();
        queue_records(&recs.start, None, &mut self.seq, &mut q);
        queue_records(&recs.moves, Some(&recs.moves_us), &mut self.seq, &mut q);
        queue_records(&recs.end, None, &mut self.seq, &mut q);
        let total_us: u64 = recs.moves_us.iter().map(|&t| t as u64).sum();
        let secs = total_us as f64 / 1e6;
        let about = if secs < 10.0 { format!("{secs:.1} s") } else { format!("{secs:.0} s") };
        h.console("info", format!("Burning… (about {about}). The laser's emergency stop stops it at once; PiLight's Stop within ~2 s."));
        status_ev(h.app, "Run");
        self.run = Some(Run { frame: None, queue: q, end: vec![], started: Instant::now(), sent_us: 0, total_us, stopping: false });
        Next::Go
    }

    fn planned_frame(&mut self, h: &Host, path: Vec<(f64, f64)>, machine: Box<pilight_core::machine::Machine>, _thickness: f64) {
        if self.run.is_some() {
            h.console("error", "The laser is busy; stop it first.".into());
            return;
        }
        if path.len() < 2 {
            return;
        }
        let recs = bsl::encode_frame(&path, &machine, FRAME_LOOPS);
        for p in bsl::before_job(self.screen) {
            let _ = self.link.status(&p);
        }
        let mut q = VecDeque::new();
        queue_records(&recs.start, None, &mut self.seq, &mut q);
        queue_records(&recs.moves, Some(&recs.moves_us), &mut self.seq, &mut q);
        h.console("info", "Framing (laser off) — press Stop when you're done.".into());
        status_ev(h.app, "Run");
        self.run = Some(Run { frame: Some((path, machine)), queue: q, end: recs.end, started: Instant::now(), sent_us: 0, total_us: 0, stopping: false });
    }

    fn stop(&mut self, h: &Host) {
        if let Some(r) = self.run.as_mut() {
            if !r.stopping {
                r.stopping = true;
                r.queue.clear();
                let end = if r.frame.is_some() { std::mem::take(&mut r.end) } else { encode_end() };
                queue_records(&end, None, &mut self.seq, &mut r.queue);
                r.frame = None;
                h.console("info", "Stopping… the laser finishes what it already has (under 2 s).".into());
            }
        }
    }

    fn realtime(&mut self, h: &Host, byte: u8) {
        if byte == 0x18 {
            self.stop(h);
        }
    }

    /// Focus: the head's distance sensor, as ComMarker Studio does (see bsl.rs)
    fn measure(&mut self, h: &Host, _x: f64, _y: f64, _bed_w: f64, _bed_h: f64, _how: MeasureHow) {
        if self.run.is_some() {
            h.console("error", "The laser is busy; focus when it's idle.".into());
            crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
            return;
        }
        h.console("info", "Focusing… (the head moves; the laser stays off)".into());
        let r = focus(&mut self.link, &mut self.screen, &mut self.seq, &|d, t| h.console(d, t));
        match &r {
            Ok(d) => h.console("info", format!("Focused ✓ (the sensor reads {d:.1} mm)")),
            Err(e) => h.console("error", e.clone()),
        }
        crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: r.is_ok() });
        self.last_poll = Instant::now();
    }

    fn line(&mut self, h: &Host, l: String) {
        h.console("error", format!("This laser doesn't take G-code lines ({l})."));
    }

    fn poll(&mut self, h: &Host) -> Next {
        // ---- send ahead of the laser
        if let Some(r) = self.run.as_mut() {
            let elapsed = r.started.elapsed().as_micros() as u64;
            while r.sent_us.saturating_sub(elapsed) < LEAD_US {
                if r.queue.is_empty() {
                    // framing: another few loops until Stop
                    if let Some((path, m)) = r.frame.as_ref() {
                        let recs = bsl::encode_frame(path, m, FRAME_LOOPS);
                        queue_records(&recs.moves, Some(&recs.moves_us), &mut self.seq, &mut r.queue);
                        continue;
                    }
                    break;
                }
                let (p, us) = r.queue.pop_front().unwrap();
                if let Err(e) = self.link.command(&p) {
                    h.console("error", format!("Lost contact with the laser: {e}"));
                    return Next::Quit;
                }
                r.sent_us += us;
            }
        }

        // ---- status
        let busy = self.run.is_some();
        if self.last_poll.elapsed() >= Duration::from_millis(if busy { 50 } else { 100 }) {
            self.last_poll = Instant::now();
            match self.link.poll() {
                Ok(Some(st)) => {
                    self.failures = 0;
                    if let Some(r) = self.run.as_ref() {
                        let all_sent = r.queue.is_empty() && r.frame.is_none();
                        // the moves have run out: finish as Studio does
                        if all_sent && st.done && r.started.elapsed() > Duration::from_millis(150) {
                            let stopped = r.stopping;
                            let framing = r.total_us == 0;
                            let total = r.total_us;
                            let took = r.started.elapsed().as_secs_f64();
                            let tail = [bsl::record(0x0a, 0, &[0, 0, 0, 2]), bsl::record(0, 0, &[])].concat();
                            let _ = self.link.command(&bsl::packet(bump(&mut self.seq), &tail));
                            for p in bsl::after_job(self.screen) {
                                let _ = self.link.status(&p);
                            }
                            self.screen = self.screen.wrapping_add(2);
                            self.run = None;
                            status_ev(h.app, "Idle");
                            if total > 0 {
                                crate::session::emit(&h.app, "laser-progress",
                                    Progress { running: false, by_time: true, estimate_s: total as f64 / 1e6, sent: 1000, acked: 1000, total: 1000, errors: 0, elapsed_s: took },
                                );
                            }
                            h.console("info", if framing { "Frame stopped.".into() } else if stopped { "Stopped.".into() } else { format!("Job finished ✓ ({took:.1} s)") });
                        }
                    }
                }
                Ok(None) => {}
                Err(e) => {
                    self.failures += 1;
                    if self.failures >= 5 {
                        h.console("error", format!("Lost contact with the laser: {e}"));
                        return Next::Quit;
                    }
                }
            }
        }
        // ---- progress (by time, as the card doesn't say how far it is)
        if let Some(r) = self.run.as_ref() {
            if r.total_us > 0 && self.last_prog.elapsed() > Duration::from_millis(500) {
                self.last_prog = Instant::now();
                let el = r.started.elapsed().as_secs_f64();
                let share = (el / (r.total_us as f64 / 1e6).max(0.1)).min(0.99);
                let acked = (share * 1000.0) as usize;
                crate::session::emit(&h.app, "laser-progress", Progress { running: true, by_time: true, estimate_s: r.total_us as f64 / 1e6, sent: acked, acked, total: 1000, errors: 0, elapsed_s: el });
            }
        }
        std::thread::sleep(Duration::from_millis(if self.run.is_some() { 2 } else { 20 }));
        Next::Go
    }
}

/// Read the head's distance sensor: relay the request, wait for the sensor, fetch the answer.
fn read_distance(link: &mut BslLink, n: &mut u8) -> Result<f64, String> {
    *n = n.wrapping_add(1);
    link.status(&bsl::sensor_request(*n))?;
    // Studio fetched the answer 0.2 s later
    std::thread::sleep(Duration::from_millis(200));
    for _ in 0..10 {
        *n = n.wrapping_add(1);
        let r = link.status(&bsl::sensor_fetch(*n))?;
        if let Some(d) = bsl::parse_distance(&r) {
            return Ok(d);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("The height sensor didn't answer. Is the material under the left red dot?".into())
}

/// Wait until the card has finished a head move (its flag goes back to 1), at most `max`.
fn wait_idle(link: &mut BslLink, max: Duration) -> Result<(), String> {
    let end = Instant::now() + max;
    // the flag drops to 0 while moving; give it a moment to start
    std::thread::sleep(Duration::from_millis(100));
    while Instant::now() < end {
        if let Some(st) = link.poll()? {
            if st.done {
                return Ok(());
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err("The head didn't finish moving in time.".into())
}

/// Auto focus: move the head closer until the sensor reads Studio's 210.0 mm. Only moves closer
/// (a move away was never recorded); checks each move went the expected way before the next.
fn focus(link: &mut BslLink, n: &mut u8, seq: &mut u8, console: &dyn Fn(&'static str, String)) -> Result<f64, String> {
    let mut d = read_distance(link, n)?;
    console("info", format!("The sensor reads {d:.1} mm."));
    if !(50.0..=400.0).contains(&d) {
        return Err(format!("The sensor read {d:.1} mm, which can't be right. Is the material under the left red dot? (Clear material: lay paper on it.)"));
    }
    for _ in 0..3 {
        let off = d - bsl::FOCUS_TARGET_MM;
        if off.abs() <= bsl::FOCUS_TOLERANCE_MM {
            return Ok(d);
        }
        if off < 0.0 {
            return Err(format!(
                "The material is {:.1} mm too close to the head. Raise the head with the laser's up button (about {:.0} mm), then press Focus again.",
                -off,
                -off + 1.0
            ));
        }
        if off > bsl::FOCUS_MAX_MOVE_MM {
            return Err(format!("The material is {off:.0} mm too far away for one move. Lower the head with the laser's down button, then press Focus again."));
        }
        link.status(&bsl::status_cmd(0x10, &[0, 1]))?;
        link.status(&bsl::status_cmd(0x10, &[0, 3]))?;
        let p = bsl::packet(bump(seq), &bsl::z_closer(off));
        link.command(&p)?;
        // ~2 s for the recorded 15.6 mm move
        wait_idle(link, Duration::from_secs(5 + off as u64 / 3))?;
        let before = d;
        d = read_distance(link, n)?;
        let moved = before - d;
        // it must have come closer by about the amount asked
        if moved < off * 0.5 || moved > off * 1.5 + 1.0 {
            return Err(format!(
                "The head moved {moved:.1} mm, not the {off:.1} mm expected, so PiLight stopped. Use the laser's up and down buttons, then try again."
            ));
        }
    }
    let off = d - bsl::FOCUS_TARGET_MM;
    if off.abs() <= bsl::FOCUS_TOLERANCE_MM * 2.0 {
        Ok(d)
    } else {
        Err(format!("Focus ended {off:.1} mm away from the best height. Press Focus again."))
    }
}

/// The records Studio sent after a job's moves (end of moves, back to the center).
fn encode_end() -> Vec<Vec<u8>> {
    vec![
        bsl::record(0x0a, 0, &[0, 0, 0, 0x64]),
        bsl::record(2, 0x05, &[]),
        bsl::move_rec(false, 5000, 200, bsl::CENTRE, bsl::CENTRE),
        bsl::record(2, 0x10, &[0; 4]),
        bsl::record(0x0a, 0, &[0, 0, 0, 2]),
    ]
}

fn bump(seq: &mut u8) -> u8 {
    *seq = if *seq >= 0x7f { 1 } else { *seq + 1 };
    *seq
}
