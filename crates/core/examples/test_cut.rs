//! Headless test cut: design JSON → G-code → virtual GRBL → burn image.
//!
//!   cargo run --release -p pilight-core --example test_cut -- \
//!       design.json --kerf 0.15 --tcp 127.0.0.1:2323 --out ./testcut
//!
//! 1. Applies kerf compensation (outline offset of kerf/2) like the app does.
//! 2. Generates G-code with the real planner + emitter (arcs on).
//! 3. If --tcp is given, streams it to a running `virtual-laser` server with
//!    GRBL character-counting flow control and reports errors / alarms.
//! 4. Replays the same G-code through an in-process virtual GRBL to capture
//!    every laser-on segment, then renders the bed and close-ups to PNG.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

use grbl_sim::{Burn, Emulator};
use image::{Rgb, RgbImage};
use pilight_core::model::{Doc, Item};
use pilight_core::{machine, shapes, ImageStore};

struct Args {
    doc: String,
    kerf: f64,
    tcp: Option<String>,
    out: String,
}

fn args() -> Args {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let mut r = Args { doc: a.first().cloned().expect("design.json"), kerf: 0.0, tcp: None, out: ".".into() };
    let mut i = 1;
    while i < a.len() {
        match a[i].as_str() {
            "--kerf" => r.kerf = a[i + 1].parse().unwrap(),
            "--tcp" => r.tcp = Some(a[i + 1].clone()),
            "--out" => r.out = a[i + 1].clone(),
            x => panic!("unknown arg {x}"),
        }
        i += 2;
    }
    r
}

/// Stream G-code to a GRBL over TCP with 127-byte character counting.
fn stream_tcp(addr: &str, gcode: &str) -> (usize, usize, Vec<String>, f64) {
    let mut s = TcpStream::connect(addr).expect("connect to virtual-laser");
    s.set_read_timeout(Some(Duration::from_millis(5))).unwrap();
    let lines: Vec<String> = gcode
        .lines()
        .map(|l| l.split(';').next().unwrap().trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    let mut inflight: std::collections::VecDeque<usize> = Default::default();
    let (mut sent, mut oks) = (0usize, 0usize);
    let mut problems = Vec::new();
    let mut buf = [0u8; 8192];
    let mut acc = String::new();
    let t0 = Instant::now();
    let mut last_poll = Instant::now();
    let mut idle_after_done = 0;
    loop {
        while sent < lines.len() && inflight.iter().sum::<usize>() + lines[sent].len() + 1 <= 127 {
            s.write_all(format!("{}\n", lines[sent]).as_bytes()).unwrap();
            inflight.push_back(lines[sent].len() + 1);
            sent += 1;
        }
        if last_poll.elapsed() > Duration::from_millis(100) {
            s.write_all(b"?").unwrap();
            last_poll = Instant::now();
        }
        match s.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => acc.push_str(&String::from_utf8_lossy(&buf[..n])),
            Err(_) => {}
        }
        while let Some(p) = acc.find('\n') {
            let line: String = acc.drain(..=p).collect::<String>().trim().to_string();
            if line == "ok" || line.starts_with("error") {
                inflight.pop_front();
                oks += 1;
                if line != "ok" {
                    problems.push(format!("{line} after line {oks}: {}", lines.get(oks - 1).cloned().unwrap_or_default()));
                }
            } else if line.starts_with("ALARM") {
                problems.push(line.clone());
            } else if line.starts_with("<Idle") && oks == lines.len() {
                idle_after_done += 1;
            }
        }
        if idle_after_done >= 2 || t0.elapsed() > Duration::from_secs(600) {
            break;
        }
    }
    (lines.len(), oks, problems, t0.elapsed().as_secs_f64())
}

/// Replay G-code through an in-process virtual GRBL and collect the burns.
fn replay(gcode: &str, m: &machine::Machine) -> (Vec<Burn>, Vec<String>, f64) {
    let mut emu = Emulator::new(m.bed_w, m.bed_h, m.max_rate);
    emu.take_output();
    let mut burns = Vec::new();
    let mut errs = Vec::new();
    let mut sim_t = 0.0;
    for line in gcode.lines() {
        emu.feed(format!("{line}\n").as_bytes());
        let o = emu.take_output();
        if o.contains("error") || o.contains("ALARM") {
            errs.push(format!("{} -> {}", line, o.trim()));
        }
        while emu.is_busy() {
            emu.tick(0.01);
            sim_t += 0.01;
            burns.extend(emu.take_burns());
        }
    }
    (burns, errs, sim_t)
}

fn draw_line(img: &mut RgbImage, x0: f64, y0: f64, x1: f64, y1: f64, w: i32, c: Rgb<u8>) {
    let n = ((x1 - x0).abs().max((y1 - y0).abs()).ceil() as usize).max(1);
    for k in 0..=n {
        let t = k as f64 / n as f64;
        let (x, y) = ((x0 + (x1 - x0) * t) as i32, (y0 + (y1 - y0) * t) as i32);
        for dx in 0..w {
            for dy in 0..w {
                let (px, py) = (x + dx - w / 2, y + dy - w / 2);
                if px >= 0 && py >= 0 && (px as u32) < img.width() && (py as u32) < img.height() {
                    img.put_pixel(px as u32, py as u32, c);
                }
            }
        }
    }
}

/// Render a region of the bed (design mm) at `ppm` pixels per mm.
fn render(burns: &[Burn], design: &Doc, m: &machine::Machine, x0: f64, y0: f64, w: f64, h: f64, ppm: f64, lw: i32) -> RgbImage {
    let mut img = RgbImage::from_pixel((w * ppm) as u32, (h * ppm) as u32, Rgb([216, 176, 124]));
    // faint wood grain
    for y in 0..img.height() {
        if (y as f64 / ppm * 1.7).sin() > 0.93 {
            for x in 0..img.width() {
                img.put_pixel(x, y, Rgb([204, 162, 110]));
            }
        }
    }
    let px = |x: f64, y: f64| ((x - x0) * ppm, (y - y0) * ppm);
    // the un-compensated design outline, in blue, to show the kerf offset
    if ppm >= 10.0 {
        for it in &design.items {
            if let Item::Vector(v) = it {
                for p in &v.paths {
                    let n = p.pts.len();
                    for i in 0..n {
                        let (a, b) = (p.pts[i], p.pts[(i + 1) % n]);
                        let (ax, ay) = px(a.x, a.y);
                        let (bx, by) = px(b.x, b.y);
                        draw_line(&mut img, ax, ay, bx, by, 1, Rgb([40, 110, 230]));
                    }
                }
            }
        }
    }
    for b in burns {
        let (ax, ay) = m.to_design(b.x0 as f64, b.y0 as f64);
        let (bx, by) = m.to_design(b.x1 as f64, b.y1 as f64);
        let (ax, ay) = px(ax, ay);
        let (bx, by) = px(bx, by);
        draw_line(&mut img, ax, ay, bx, by, lw, Rgb([28, 14, 6]));
    }
    img
}

fn main() {
    let a = args();
    let design: Doc = serde_json::from_str(&std::fs::read_to_string(&a.doc).unwrap()).unwrap();
    let mut doc = design.clone();
    if a.kerf > 0.0 {
        for it in &mut doc.items {
            if let Item::Vector(v) = it {
                v.paths = shapes::offset(&v.paths, a.kerf / 2.0, false);
            }
        }
    }
    let m = machine::presets().remove(0);
    let out = pilight_core::generate(&doc, &m, &ImageStore::new()).expect("generate");
    std::fs::create_dir_all(&a.out).unwrap();
    std::fs::write(format!("{}/box.gcode", a.out), &out.gcode).unwrap();
    println!("Machine        {}", m.name);
    println!("G-code         {} lines, {} arcs, {:.1} KB", out.gcode.lines().count(), out.stats.arcs, out.gcode.len() as f64 / 1024.0);
    println!("Cut length     {:.1} mm, estimated {:.0} s", out.stats.cut_mm, out.stats.time_s);
    for w in &out.warnings {
        println!("WARNING        {w}");
    }

    if let Some(addr) = &a.tcp {
        let (total, oks, problems, secs) = stream_tcp(addr, &out.gcode);
        println!("TCP stream     {oks}/{total} lines acknowledged in {secs:.1} s wall time, {} problem(s)", problems.len());
        for p in problems.iter().take(10) {
            println!("  ! {p}");
        }
    }

    let (burns, errs, sim_t) = replay(&out.gcode, &m);
    let burned: f64 = burns.iter().map(|b| ((b.x1 - b.x0).hypot(b.y1 - b.y0)) as f64).sum();
    println!("Virtual burn   {} segments, {:.1} mm burned (planner says {:.1}), simulated {:.0} s, {} error(s)", burns.len(), burned, out.stats.cut_mm, sim_t, errs.len());
    for e in errs.iter().take(10) {
        println!("  ! {e}");
    }

    // overview of the used area + close-ups of two joints
    let bb = out.stats.bbox;
    let (ox, oy) = ((bb.min_x - 5.0).max(0.0), (bb.min_y - 5.0).max(0.0));
    render(&burns, &design, &m, ox, oy, bb.max_x - ox + 5.0, bb.max_y - oy + 5.0, 6.0, 2)
        .save(format!("{}/overview.png", a.out))
        .unwrap();
    render(&burns, &design, &m, bb.min_x - 2.0, bb.min_y - 2.0, 26.0, 18.0, 30.0, 2)
        .save(format!("{}/corner-closeup.png", a.out))
        .unwrap();
    println!("Images         {0}/overview.png, {0}/corner-closeup.png", a.out);
}
