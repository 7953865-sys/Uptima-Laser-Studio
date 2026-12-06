//! Sample PiLight plug-in: sends a job's G-code one line at a time and waits for the laser's `ok` before the next
//! (the simplest safe way to stream to a GRBL-like controller). A manufacturer's plug-in starts from this.

mod pilight;

use pilight::{say, Kind};
use std::cell::RefCell;
use std::collections::VecDeque;

#[derive(Default)]
struct State {
    queue: VecDeque<String>,
    /// a line is out and its `ok` hasn't come back
    waiting: bool,
    running: bool,
    sent: usize,
    acked: usize,
    total: usize,
    errors: usize,
    /// bytes from the laser not yet ending in a newline
    partial: Vec<u8>,
}

thread_local! {
    static S: RefCell<State> = RefCell::new(State::default());
}

/// A line without its comment and spaces.
fn clean(l: &str) -> &str {
    let l = l.split(';').next().unwrap_or("");
    l.trim()
}

#[no_mangle]
pub extern "C" fn open() -> i32 {
    say(Kind::Info, "Sample Streamer plug-in ready.");
    0
}

#[no_mangle]
pub extern "C" fn line(ptr: *mut u8, len: usize) {
    let l = pilight::take(ptr, len);
    let l = clean(&l);
    if !l.is_empty() {
        say(Kind::Sent, l);
        let _ = pilight::write(format!("{l}\n").as_bytes());
    }
}

#[no_mangle]
pub extern "C" fn job(ptr: *mut u8, len: usize) {
    let text = pilight::take(ptr, len);
    S.with(|s| {
        let mut s = s.borrow_mut();
        s.queue = text.lines().map(clean).filter(|l| !l.is_empty()).map(String::from).collect();
        s.total = s.queue.len();
        s.sent = 0;
        s.acked = 0;
        s.errors = 0;
        s.waiting = false;
        s.running = true;
        say(Kind::Info, &format!("Job started: {} lines.", s.total));
        pilight::report_status("Run", None);
        pilight::report_progress(true, 0, 0, s.total, 0);
    });
}

#[no_mangle]
pub extern "C" fn stop() {
    S.with(|s| {
        let mut s = s.borrow_mut();
        // GRBL soft reset: the laser stops at once
        let _ = pilight::write(&[0x18]);
        s.queue.clear();
        s.waiting = false;
        if s.running {
            s.running = false;
            say(Kind::Info, "Job stopped.");
            pilight::report_status("Idle", None);
            pilight::report_progress(false, s.sent, s.acked, s.total, s.errors);
        }
        pilight::done();
    });
}

fn finish(s: &mut State) {
    s.running = false;
    pilight::report_status("Idle", None);
    say(Kind::Info, &format!("Job complete: {} lines, {} errors.", s.acked, s.errors));
    pilight::report_progress(false, s.sent, s.acked, s.total, s.errors);
    pilight::done();
}

#[no_mangle]
pub extern "C" fn poll() -> i32 {
    S.with(|s| {
        let mut s = s.borrow_mut();
        // send the next line when the last one is answered
        if s.running && !s.waiting {
            match s.queue.pop_front() {
                Some(l) => match pilight::write(format!("{l}\n").as_bytes()) {
                    Ok(()) => {
                        s.waiting = true;
                        s.sent += 1;
                    }
                    Err(_) => {
                        say(Kind::Error, "Lost contact with the laser.");
                        return 1;
                    }
                },
                None => finish(&mut s),
            }
        }
        // listen
        let mut buf = [0u8; 512];
        let n = match pilight::read(&mut buf) {
            Some(n) => n,
            None => {
                say(Kind::Error, "Lost contact with the laser.");
                return 1;
            }
        };
        s.partial.extend_from_slice(&buf[..n]);
        while let Some(i) = s.partial.iter().position(|&b| b == b'\n') {
            let raw: Vec<u8> = s.partial.drain(..=i).collect();
            let reply = String::from_utf8_lossy(&raw).trim().to_string();
            if reply.is_empty() {
                continue;
            }
            if reply == "ok" {
                if s.waiting {
                    s.waiting = false;
                    s.acked += 1;
                    if s.acked % 10 == 0 || s.queue.is_empty() {
                        pilight::report_progress(true, s.sent, s.acked, s.total, s.errors);
                    }
                }
                continue;
            }
            if reply.starts_with("error") {
                s.errors += 1;
                if s.waiting {
                    s.waiting = false;
                    s.acked += 1;
                }
            }
            if reply.starts_with("ALARM") && s.running {
                say(Kind::Error, &format!("The laser stopped the job: {reply}"));
                s.queue.clear();
                s.waiting = false;
                s.running = false;
                pilight::report_progress(false, s.sent, s.acked, s.total, s.errors);
                pilight::done();
            }
            say(if reply.starts_with("error") || reply.starts_with("ALARM") { Kind::Error } else { Kind::Received }, &reply);
        }
        0
    })
}

#[no_mangle]
pub extern "C" fn close() {
    S.with(|s| {
        let s = s.borrow();
        if s.running {
            // the connection is ending mid-job: stop the laser
            let _ = pilight::write(&[0x18]);
        }
    });
}
