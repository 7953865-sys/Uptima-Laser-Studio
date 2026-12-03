//! GRBL lasers (USB, network, the virtual laser): streaming G-code with flow control, status, alarms.

use super::*;

pub fn run_grbl(app: AppHandle, mut link: Box<dyn Link>, machine: Machine, rx: Receiver<Cmd>, flow: Flow) {
    let console = |dir: &'static str, text: String| {
        let _ = app.emit("laser-console", ConsoleMsg { dir, text });
    };
    console("info", format!("Connected via {}", link.describe()));

    let mut manual: VecDeque<String> = VecDeque::new();
    let mut job: Vec<String> = Vec::new();
    let mut job_idx = 0usize;
    let mut inflight: VecDeque<(usize, bool, Instant)> = VecDeque::new();
    let mut prog = Progress::default();
    let mut job_started = Instant::now();
    let mut linebuf: Vec<u8> = Vec::new();
    let mut buf = [0u8; 8192];
    let mut last_poll = Instant::now();
    let mut last_prog = Instant::now();
    let mut unlock_after_reset = false;
    let mut idle_seen_after_job = 0u32;

    'main: loop {
        // ---- commands from the UI
        loop {
            match rx.try_recv() {
                Ok(Cmd::Line(l)) => manual.push_back(l),
                Ok(Cmd::JobV2(..)) | Ok(Cmd::FrameV2(..)) | Ok(Cmd::Measure { .. }) | Ok(Cmd::CameraSnap(..)) | Ok(Cmd::LookAt { .. }) | Ok(Cmd::LearnCamera(..)) | Ok(Cmd::PromptOk) => {} // xTool-V2 only
                Ok(Cmd::Realtime(b)) => {
                    let _ = link.write_all(&[b]);
                }
                Ok(cmd @ Cmd::Job(_)) | Ok(cmd @ Cmd::Frame(_)) => {
                    let (lines, framing) = match cmd {
                        Cmd::Job(l) => (l, false),
                        Cmd::Frame(l) => (l, true),
                        _ => unreachable!(),
                    };
                    job = lines
                        .into_iter()
                        .map(|l| strip(&l))
                        .filter(|l| !l.is_empty())
                        .collect();
                    job_idx = 0;
                    prog = Progress { running: true, total: job.len(), ..Default::default() };
                    job_started = Instant::now();
                    idle_seen_after_job = 0;
                    console("info", format!("{}: {} lines", if framing { "Framing" } else { "Job started" }, job.len()));
                }
                Ok(Cmd::Stop) => {
                    let _ = link.write_all(&[0x18]);
                    job.clear();
                    job_idx = 0;
                    manual.clear();
                    inflight.clear();
                    if prog.running {
                        prog.running = false;
                        let _ = app.emit("laser-progress", prog.clone());
                    }
                    unlock_after_reset = true;
                    console("info", "Stopped (soft reset).".into());
                }
                Ok(Cmd::Disconnect) | Err(TryRecvError::Disconnected) => break 'main,
                Err(TryRecvError::Empty) => break,
            }
        }

        // ---- send (character-counting flow control)
        let used = |q: &VecDeque<(usize, bool, Instant)>| q.iter().map(|x| x.0).sum::<usize>();
        while let Some(l) = manual.front() {
            if used(&inflight) + l.len() + 1 > flow.rx_limit && !inflight.is_empty() {
                break;
            }
            let l = manual.pop_front().unwrap();
            if link.write_all(format!("{l}\n").as_bytes()).is_err() {
                break 'main;
            }
            console("tx", l.clone());
            inflight.push_back((l.len() + 1, false, Instant::now()));
        }
        while prog.running && job_idx < job.len() {
            let l = &job[job_idx];
            if used(&inflight) + l.len() + 1 > flow.rx_limit && !inflight.is_empty() {
                break;
            }
            if link.write_all(format!("{l}\n").as_bytes()).is_err() {
                break 'main;
            }
            inflight.push_back((l.len() + 1, true, Instant::now()));
            job_idx += 1;
            prog.sent = job_idx;
        }

        // ---- status polling
        if flow.poll_status && last_poll.elapsed() > Duration::from_millis(150) {
            if link.write_all(b"?").is_err() {
                break 'main;
            }
            last_poll = Instant::now();
        }

        // ---- receive
        match link.read(&mut buf) {
            Ok(n) => linebuf.extend_from_slice(&buf[..n]),
            Err(e) => {
                console("error", format!("Connection lost: {e}"));
                break 'main;
            }
        }
        while let Some(pos) = linebuf.iter().position(|&b| b == b'\n') {
            let raw: Vec<u8> = linebuf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&raw).trim().to_string();
            if line.is_empty() {
                continue;
            }
            if line == "ok" || line.starts_with("error") {
                if let Some((_, is_job, _)) = inflight.pop_front() {
                    if is_job {
                        prog.acked += 1;
                    }
                }
                if line.starts_with("error") {
                    prog.errors += 1;
                    let at = if prog.running { format!(" (job line {})", prog.acked) } else { String::new() };
                    console("error", format!("{}{at} — {}", line, grbl_error(&line)));
                }
            } else if line.starts_with('<') {
                if let Some(st) = parse_status(&line, &machine) {
                    if prog.running && prog.acked >= prog.total && st.state == "Idle" {
                        idle_seen_after_job += 1;
                    }
                    let _ = app.emit("laser-status", st);
                }
            } else if line.starts_with("ALARM") {
                console("error", format!("{line} — {}", grbl_alarm(&line)));
                if prog.running {
                    job.clear();
                    inflight.clear();
                    prog.running = false;
                    let _ = app.emit("laser-progress", prog.clone());
                }
            } else {
                if line.starts_with("Grbl") && unlock_after_reset {
                    unlock_after_reset = false;
                    manual.push_back("$X".into());
                }
                console("rx", line);
            }
        }

        // ---- unanswered lines: stop rather than guess
        if let (Some(limit), Some(front)) = (flow.ok_timeout, inflight.front()) {
            if front.2.elapsed() > limit {
                let in_job = front.1;
                inflight.clear();
                if in_job && prog.running {
                    job.clear();
                    prog.running = false;
                    let _ = app.emit("laser-progress", prog.clone());
                    console(
                        "error",
                        format!(
                            "No reply from the machine for {:.0} s after line {} — job stopped for safety. This machine may not acknowledge G-code over USB; try Wi-Fi, and please keep this console log.",
                            limit.as_secs_f64(),
                            prog.sent
                        ),
                    );
                } else {
                    console("error", "No reply from the machine to that command.".into());
                }
            }
        }

        // ---- progress / completion (without status polls: finished when all lines are acknowledged)
        if prog.running && !flow.poll_status && job_idx >= job.len() && inflight.is_empty() {
            idle_seen_after_job = 2;
        }
        if prog.running && idle_seen_after_job >= 2 {
            prog.running = false;
            prog.elapsed_s = job_started.elapsed().as_secs_f64();
            console("info", format!("Job complete in {:.1} s ({} errors)", prog.elapsed_s, prog.errors));
            let _ = app.emit("laser-progress", prog.clone());
        }
        if prog.running && last_prog.elapsed() > Duration::from_millis(120) {
            prog.elapsed_s = job_started.elapsed().as_secs_f64();
            let _ = app.emit("laser-progress", prog.clone());
            last_prog = Instant::now();
        }
    }
    let _ = app.emit("laser-closed", ());
    console("info", "Disconnected.".into());
}


pub(crate) fn parse_status(line: &str, m: &Machine) -> Option<Status> {
    let body = line.trim_start_matches('<').trim_end_matches('>');
    let mut parts = body.split('|');
    let state = parts.next()?.split(':').next()?.to_string();
    let mut st = Status { state, ..Default::default() };
    for p in parts {
        if let Some(v) = p.strip_prefix("MPos:").or_else(|| p.strip_prefix("WPos:")) {
            let n: Vec<f64> = v.split(',').filter_map(|x| x.parse().ok()).collect();
            if n.len() >= 2 {
                st.mx = n[0];
                st.my = n[1];
            }
            if n.len() >= 3 {
                st.mz = n[2];
            }
        } else if let Some(v) = p.strip_prefix("FS:") {
            let n: Vec<f64> = v.split(',').filter_map(|x| x.parse().ok()).collect();
            st.feed = *n.first().unwrap_or(&0.0);
            st.s = *n.get(1).unwrap_or(&0.0);
        }
    }
    let (x, y) = m.to_design(st.mx, st.my);
    st.x = x;
    st.y = y;
    st.has_pos = true;
    Some(st)
}

pub(crate) fn grbl_error(l: &str) -> &'static str {
    match l.trim_start_matches("error:").parse::<u32>().unwrap_or(0) {
        1 => "G-code word missing a letter",
        2 => "Number missing or invalid",
        3 => "Unrecognised $ command",
        5 => "Homing is not enabled ($22)",
        8 => "Command needs the machine to be Idle",
        9 => "Locked by an alarm — unlock ($X) or home first",
        15 => "Jog would leave the work area",
        16 => "Invalid jog command",
        20 => "Unsupported G-code command",
        22 => "Feed rate not set",
        33 => "Invalid arc",
        _ => "See GRBL error table",
    }
}

pub(crate) fn grbl_alarm(l: &str) -> &'static str {
    match l.trim_start_matches("ALARM:").parse::<u32>().unwrap_or(0) {
        1 => "Hard limit triggered — position lost, re-home",
        2 => "Move would exceed the work area (soft limit)",
        3 => "Reset while moving — position may be lost, re-home",
        8 | 9 => "Homing failed",
        _ => "Controller alarm",
    }
}
