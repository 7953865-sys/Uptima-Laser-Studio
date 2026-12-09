//! A session with a JCZ galvo card (any laser on it): burns, the frame (the red pointer port; on some UV lasers that
//! is the laser itself at low power), Stop and status,
//! done in the order the manufacturer's software did in our recording (2026-12-04). Messages come from
//! `pilight_core::jcz`.
//!
//! Lists go to the card only while it says it has room (status bit 0x20); the card runs them once
//! told to start (0x05, after the first two lists, as recorded). Stop is the card's own stop (0x1f),
//! which the recording used to end the frame; it wasn't recorded during a burn.

use std::collections::VecDeque;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

use pilight_core::jcz;
use pilight_core::machine::Machine;
use tauri::AppHandle;

use crate::jcz_link::JczLink;

/// The JCZ plug-in's connect side: its card on raw USB, which PiLight finds itself.
pub struct ConnectJcz;
pub static CONNECT: ConnectJcz = ConnectJcz;

impl crate::connect::Connect for ConnectJcz {
    fn id(&self) -> &'static str {
        "jcz"
    }
    fn opens(&self, kind: &str, _m: &pilight_core::Machine) -> Result<bool, String> {
        Ok(kind == "usb-galvo")
    }
    fn open(&self, cx: &crate::connect::Cx, _kind: &str, _address: &str, _machine: pilight_core::Machine) -> Result<(), String> {
        let link = JczLink::open()?;
        cx.start(move |app, rx| run_jcz(app, link, rx));
        Ok(())
    }
}
use crate::session::{Cmd, ConsoleMsg, Host, MeasureHow, Next, Progress, Session, Status};

/// Frame loops per refill.
const FRAME_LOOPS: usize = 40;

struct Run {
    frame: Option<(Vec<(f64, f64)>, Box<Machine>)>,
    /// lists still to send, with the µs of motion in each
    queue: VecDeque<(Vec<u8>, u64)>,
    sent_lists: usize,
    started_card: bool,
    finished_sending: bool,
    started: Instant,
    total_us: u64,
    stopping: bool,
    /// where the frame's last queued jump ends
    frame_at: (u16, u16),
    /// frame commands not yet in a full list
    frame_rest: jcz::Lists,
    machine: Box<Machine>,
}

pub fn run_jcz(app: AppHandle, link: JczLink, rx: Receiver<Cmd>) {
    for c in jcz::hello() {
        if let Err(e) = link.command(&c) {
            crate::session::emit(&app, "laser-console", ConsoleMsg { dir: "error", text: format!("The laser's USB card didn't answer: {e}") });
            crate::session::closed(&app);
            return;
        }
    }
    crate::session::emit(&app, "laser-console", ConsoleMsg { dir: "info", text: "Connected ✓ (JCZ galvo card)".into() });
    status_ev(&app, "Idle");
    let mut s = Jcz { link, run: None, last_prog: Instant::now(), failures: 0, mo_used: false };
    crate::session::run(&app, &rx, &mut s);
}

fn status_ev(app: &AppHandle, state: &str) {
    crate::session::emit(&app, "laser-status", Status { state: state.into(), has_pos: false, ..Default::default() });
}

/// Start a set of lists: red pointer on (frame) or off, new list, position as the card reports it.
fn begin(link: &mut JczLink, red: bool) -> Result<(), String> {
    let cs = jcz::before_lists(red);
    let mut pos = (jcz::CENTRE, jcz::CENTRE);
    for c in &cs {
        let r = link.command(c)?;
        if c[0] == jcz::OP_POS as u8 {
            pos = jcz::position(&r).unwrap_or(pos);
        }
    }
    link.command(&jcz::goto_after(pos))?;
    Ok(())
}

struct Jcz {
    link: JczLink,
    run: Option<Run>,
    last_prog: Instant,
    failures: u32,
    /// a fiber / MOPA source's master oscillator was switched on this session (switched off on disconnect)
    mo_used: bool,
}

impl Session for Jcz {
    fn planned_job(&mut self, h: &Host, job: Box<pilight_core::plan::Job>, machine: Box<Machine>, _thickness: f64, _task_id: String) -> Next {
        if self.run.is_some() {
            h.console("error", "The laser is still busy; stop it or wait for it to finish.".into());
            return Next::Go;
        }
        if let Some(why) = machine.power_unknown() {
            h.console("error", why);
            return Next::Go;
        }
        if pilight_core::galvo_rotary::applies(&machine) {
            h.console("error", "PiLight can't turn a rotary on JCZ (EZCAD) cards yet. Turn Rotary off in the Rotary tab to burn flat.".into());
            return Next::Go;
        }
        // the card's list commands, from the laser's plug-in
        let lists = match pilight_core::plugin::plugin_for(&machine).job_file(&job, &machine, &Default::default()) {
            Ok(pilight_core::plugin::JobFile::Jcz(l)) => l,
            Ok(_) => {
                h.console("error", "This laser isn't on a JCZ (EZCAD) card.".into());
                return Next::Go;
            }
            Err(e) => {
                h.console("error", e);
                return Next::Go;
            }
        };
        let m2 = machine.clone();
        if !lists.cmds.iter().any(|c| c[0] == 0x05 && c[1] == 0x80) {
            h.console("error", "Nothing to burn.".into());
            return Next::Go;
        }
        if let Err(e) = begin(&mut self.link, false) {
            h.console("error", format!("The laser didn't take the job: {e}"));
            return Next::Go;
        }
        // fiber and MOPA: the master oscillator on before the lists (off once the card is idle)
        if jcz::is_fiber(&machine) {
            if let Err(e) = self.link.command(&jcz::fiber_mo(true)) {
                h.console("error", format!("The laser didn't take the job: {e}"));
                return Next::Go;
            }
            self.mo_used = true;
        }
        let total_us = lists.total_us();
        let secs = total_us as f64 / 1e6;
        let about = if secs < 10.0 { format!("{secs:.1} s") } else { format!("{secs:.0} s") };
        h.console("info", format!("Burning… (about {about})"));
        status_ev(h.app, "Run");
        self.run = Some(Run {
            frame: None,
            queue: lists.packed().into(),
            sent_lists: 0,
            started_card: false,
            finished_sending: false,
            started: Instant::now(),
            total_us,
            stopping: false,
            frame_at: (jcz::CENTRE, jcz::CENTRE),
            frame_rest: jcz::Lists { cmds: vec![], us: vec![] },
            machine: m2,
        });
        Next::Go
    }

    fn planned_frame(&mut self, h: &Host, path: Vec<(f64, f64)>, machine: Box<Machine>, _thickness: f64) {
        if self.run.is_some() {
            h.console("error", "The laser is busy; stop it first.".into());
            return;
        }
        if path.len() < 2 {
            return;
        }
        if let Err(e) = begin(&mut self.link, true) {
            h.console("error", format!("The laser didn't start the frame: {e}"));
            return;
        }
        let mut l = jcz::frame_header(&machine);
        let mut at = (jcz::CENTRE, jcz::CENTRE);
        while l.cmds.len() < jcz::LIST_LEN * 2 {
            at = jcz::frame_loops(&mut l, &path, &machine, at, FRAME_LOOPS);
        }
        let first: VecDeque<(Vec<u8>, u64)> = l.take_full().into_iter().map(|b| (b, 0)).collect();
        let m2 = machine.clone();
        h.console("info", "Framing — press Stop when you're done.".into());
        status_ev(h.app, "Run");
        self.run = Some(Run {
            frame: Some((path, machine)),
            queue: first,
            sent_lists: 0,
            started_card: false,
            finished_sending: false,
            started: Instant::now(),
            total_us: 0,
            stopping: false,
            frame_at: at,
            frame_rest: l,
            machine: m2,
        });
    }

    fn stop(&mut self, h: &Host) {
        if let Some(r) = self.run.as_mut() {
            if !r.stopping {
                r.stopping = true;
                let framing = r.frame.is_some();
                r.frame = None;
                r.queue.clear();
                let res = stop(&mut self.link, framing, &r.machine);
                r.finished_sending = true;
                r.started_card = true;
                if let Err(e) = res {
                    h.console("error", format!("Stopping: {e}"));
                }
            }
        }
    }

    fn realtime(&mut self, h: &Host, byte: u8) {
        if byte == 0x18 {
            self.stop(h);
        }
    }

    fn measure(&mut self, h: &Host, _x: f64, _y: f64, _bed_w: f64, _bed_h: f64, _how: MeasureHow) {
        h.console("error", "This laser focuses by hand (bring the two red dots together).".into());
    }

    fn line(&mut self, h: &Host, l: String) {
        h.console("error", format!("This laser doesn't take G-code lines ({l})."));
    }

    fn poll(&mut self, h: &Host) -> Next {
        let link = &mut self.link;
        // ---- feed lists while the card has room, then start it and say no more are coming
        if let Some(r) = self.run.as_mut() {
            if !r.finished_sending {
                let mut fed = 0;
                while fed < 4 {
                    if r.queue.is_empty() {
                        if let Some((path, m)) = r.frame.as_ref() {
                            // more of the outline, sent as full lists only (padding would end the frame)
                            while r.frame_rest.cmds.len() < jcz::LIST_LEN {
                                r.frame_at = jcz::frame_loops(&mut r.frame_rest, path, m, r.frame_at, FRAME_LOOPS);
                            }
                            r.queue = r.frame_rest.take_full().into_iter().map(|b| (b, 0)).collect();
                            continue;
                        }
                        break;
                    }
                    match link.status() {
                        Ok(st) if st & jcz::ST_READY != 0 => {}
                        Ok(_) => break,
                        Err(e) => {
                            h.console("error", format!("Lost contact with the laser: {e}"));
                            return Next::Quit;
                        }
                    }
                    let (b, _) = r.queue.pop_front().unwrap();
                    let sent = link.list(&b).and_then(|_| link.command(&jcz::cmd(jcz::OP_LIST_SENT, [0; 5])));
                    if let Err(e) = sent {
                        h.console("error", format!("Lost contact with the laser: {e}"));
                        return Next::Quit;
                    }
                    r.sent_lists += 1;
                    fed += 1;
                    // the card starts once it has two lists (or all of them, if fewer)
                    if !r.started_card && (r.sent_lists >= 2 || (r.queue.is_empty() && r.frame.is_none())) {
                        let _ = link.command(&jcz::c0(jcz::OP_START));
                        r.started_card = true;
                    }
                }
                if r.queue.is_empty() && r.frame.is_none() {
                    if !r.started_card {
                        let _ = link.command(&jcz::c0(jcz::OP_START));
                        r.started_card = true;
                    }
                    let _ = link.command(&jcz::cmd(jcz::OP_LAST_LIST, [1, 0, 0, 0, 0]));
                    r.finished_sending = true;
                }
            }
        }

        // ---- done?
        if let Some(r) = self.run.as_ref() {
            if r.finished_sending && r.started.elapsed() > Duration::from_millis(100) {
                match link.status() {
                    Ok(st) => {
                        self.failures = 0;
                        if st & jcz::ST_BUSY == 0 {
                            let stopped = r.stopping;
                            let total = r.total_us;
                            let took = r.started.elapsed().as_secs_f64();
                            if jcz::is_fiber(&r.machine) {
                                let _ = link.command(&jcz::fiber_mo(false));
                            }
                            for c in jcz::after_burn() {
                                let _ = link.command(&c);
                            }
                            self.run = None;
                            status_ev(h.app, "Idle");
                            if total > 0 {
                                crate::session::emit(&h.app, "laser-progress",
                                    Progress { running: false, by_time: true, estimate_s: total as f64 / 1e6, sent: 1000, acked: 1000, total: 1000, errors: 0, elapsed_s: took },
                                );
                            }
                            h.console("info", if total == 0 { "Frame stopped.".into() } else if stopped { "Stopped.".into() } else { format!("Job finished ✓ ({took:.1} s)") });
                        }
                    }
                    Err(e) => {
                        self.failures += 1;
                        if self.failures >= 5 {
                            h.console("error", format!("Lost contact with the laser: {e}"));
                            return Next::Quit;
                        }
                    }
                }
            }
        }
        // ---- progress by time (the card doesn't say how far it is)
        if let Some(r) = self.run.as_ref() {
            if r.total_us > 0 && self.last_prog.elapsed() > Duration::from_millis(500) {
                self.last_prog = Instant::now();
                let el = r.started.elapsed().as_secs_f64();
                let share = (el / (r.total_us as f64 / 1e6).max(0.1)).min(0.99);
                let acked = (share * 1000.0) as usize;
                crate::session::emit(&h.app, "laser-progress", Progress { running: true, by_time: true, estimate_s: r.total_us as f64 / 1e6, sent: acked, acked, total: 1000, errors: 0, elapsed_s: el });
            }
        }
        std::thread::sleep(Duration::from_millis(if self.run.is_some() { 3 } else { 30 }));
        Next::Go
    }

    /// frame light off, lists stopped and a fiber source's master oscillator off, whatever was going on
    fn close(&mut self, _h: &Host) {
        let _ = self.link.command(&jcz::c0(jcz::OP_STOP));
        if self.mo_used {
            let _ = self.link.command(&jcz::fiber_mo(false));
        }
        let _ = self.link.command(&jcz::c0(jcz::OP_PORT));
    }
}

/// Stop what the card is running, then send the beam back to the middle, as the recording ended a
/// frame: stop, new list, position, one short list home, start, no more lists. The frame light goes
/// off once the card is idle (`after_burn`).
fn stop(link: &mut JczLink, framing: bool, m: &Machine) -> Result<(), String> {
    link.command(&jcz::c0(jcz::OP_STOP))?;
    if jcz::is_fiber(m) {
        link.command(&jcz::fiber_mo(false))?;
    }
    let cs = jcz::before_lists(framing);
    let mut pos = (jcz::CENTRE, jcz::CENTRE);
    for c in &cs {
        let r = link.command(c)?;
        if c[0] == jcz::OP_POS as u8 {
            pos = jcz::position(&r).unwrap_or(pos);
        }
    }
    link.command(&jcz::goto_after(pos))?;
    let home = jcz::frame_end(m, pos);
    link.wait_ready(Duration::from_secs(2))?;
    for (b, _) in home.packed() {
        link.list(&b)?;
        link.command(&jcz::cmd(jcz::OP_LIST_SENT, [1, 0, 0, 0, 0]))?;
    }
    link.command(&jcz::c0(jcz::OP_START))?;
    link.command(&jcz::cmd(jcz::OP_LAST_LIST, [1, 0, 0, 0, 0]))?;
    Ok(())
}
