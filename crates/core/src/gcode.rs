//! Job → GRBL 1.1 G-code, plus a time/length estimate.

use std::fmt::Write;

use serde::Serialize;

use crate::arcs;
use crate::geom::BBox;
use crate::machine::{Machine, Motion};
use crate::model::{LayerMode, Pt};
use crate::plan::Job;

pub fn num(v: f64) -> String {
    let mut s = format!("{:.3}", v);
    if s.contains('.') {
        while s.ends_with('0') {
            s.pop();
        }
        if s.ends_with('.') {
            s.pop();
        }
    }
    if s == "-0" {
        s = "0".into();
    }
    s
}

/// Arc-fitting tolerance, mm.
const ARC_TOL: f64 = 0.02;

/// Controller-specific lines around the motion body.
pub struct Dialect {
    /// lines before `G21`/`G90` (machine setup)
    pub header: Vec<String>,
    /// lines after the laser is switched off (park, end of program)
    pub footer: Vec<String>,
}

impl Dialect {
    pub fn grbl(job: &Job, m: &Machine) -> Self {
        let (hx, hy) = m.to_machine(job.start.x, job.start.y);
        let end = crate::machine::GcodeBlocks::lines(&m.gcode.end);
        if !end.is_empty() {
            // the manufacturer's end block parks and finishes the machine itself
            return Dialect { header: vec![], footer: end };
        }
        Dialect { header: vec![], footer: vec![format!("G0 X{} Y{}", num(hx), num(hy)), "M2".into()] }
    }
}

pub fn emit_grbl(job: &Job, m: &Machine) -> String {
    emit_grbl_counted(job, m, &mut 0)
}

pub fn emit_grbl_counted(job: &Job, m: &Machine, arc_count: &mut usize) -> String {
    emit_gcode(job, m, &Dialect::grbl(job, m), arc_count)
}

/// Converts distances along a cylinder's surface (the design's Y) into the
/// rotary's motion, keeping the job's top edge where it was placed.
pub struct RotaryMap {
    /// machine units per surface mm (Y mm, or A degrees)
    k: f64,
    /// design Y of the job's top edge
    y0: f64,
    sign: f64,
    axis_a: bool,
}

impl RotaryMap {
    pub fn new(job: &Job, m: &Machine) -> Option<RotaryMap> {
        let r = &m.rotary;
        if !r.enabled || m.motion != Motion::Gantry {
            return None;
        }
        let y0 = job.sections.iter().flat_map(|s| s.moves.iter()).map(|mv| mv.y).fold(f64::INFINITY, f64::min);
        Some(RotaryMap {
            k: r.units_per_surface_mm(),
            y0: if y0.is_finite() { y0 } else { 0.0 },
            sign: if r.reverse { -1.0 } else { 1.0 },
            axis_a: r.axis == crate::machine::RotaryAxis::A,
        })
    }
    /// Design point → machine X, Y and (A-axis mode) A.
    pub fn map(&self, m: &Machine, x: f64, y: f64) -> (f64, f64, Option<f64>) {
        let d = self.sign * self.k * (y - self.y0);
        if self.axis_a {
            let (mx, my) = m.to_machine(x, self.y0);
            (mx, my, Some(d))
        } else {
            let (mx, my) = m.to_machine(x, self.y0 + d);
            (mx, my, None)
        }
    }
    /// Feed that gives the layer's speed *on the surface*: GRBL times a move
    /// by its machine-space length, which differs from the surface length.
    pub fn feed(&self, from: (f64, f64), to: (f64, f64), feed: f64) -> f64 {
        let (dx, ds) = (to.0 - from.0, to.1 - from.1);
        let surface = dx.hypot(ds);
        if surface < 1e-9 {
            return feed;
        }
        feed * dx.hypot(self.k * ds) / surface
    }
}

pub fn emit_gcode(job: &Job, m: &Machine, dialect: &Dialect, arc_count: &mut usize) -> String {
    let mut out = String::with_capacity(job.sections.iter().map(|s| s.moves.len() * 24).sum::<usize>() + 512);
    let blocks = &m.gcode;
    for l in crate::machine::GcodeBlocks::lines(&blocks.header) {
        let _ = writeln!(out, "{l}");
    }
    let _ = writeln!(out, "; PiLight G-code for {}", m.name);
    let _ = writeln!(out, "; Work area {}×{} mm, origin {:?}", num(m.bed_w), num(m.bed_h), m.origin);
    for l in &dialect.header {
        let _ = writeln!(out, "{l}");
    }
    for l in crate::machine::GcodeBlocks::lines(&blocks.start) {
        let _ = writeln!(out, "{l}");
    }
    out.push_str("G21\nG90\n");
    let pwr = if m.dynamic_power { "M4" } else { "M3" };
    if blocks.fire_codes {
        let _ = writeln!(out, "{pwr} S0");
    }
    let air_on = if blocks.air_on.trim().is_empty() { "M8".to_string() } else { blocks.air_on.trim().to_string() };
    let air_off = if blocks.air_off.trim().is_empty() { "M9".to_string() } else { blocks.air_off.trim().to_string() };

    let mut last_g = -1i32;
    let mut last_f = -1i64;
    let mut last_s = -1i64;
    let (sx, sy) = m.to_machine(job.start.x, job.start.y);
    let mut cur = [sx, sy];
    let rotary = RotaryMap::new(job, m);
    if let Some(r) = &rotary {
        let ro = &m.rotary;
        let _ = writeln!(
            out,
            "; Rotary: {:?} on {}, object Ø{} mm, {} units per surface mm",
            ro.kind,
            if r.axis_a { "A axis (degrees)" } else { "Y port" },
            num(ro.object_diameter),
            num(r.k)
        );
    }
    let mut prev_design = (job.start.x, job.start.y);
    // focus depth so far; Z moves are relative, so the job ends where it began
    let mut depth = 0.0f64;
    let z_dir = if m.z_reverse { 1.0 } else { -1.0 };
    let z_to = |out: &mut String, want: f64, depth: &mut f64| {
        if m.z_axis && (want - *depth).abs() > 1e-9 {
            let _ = writeln!(out, "G91\nG0 Z{}\nG90", num((want - *depth) * z_dir));
            *depth = want;
            true
        } else {
            false
        }
    };
    for sec in &job.sections {
        let l = &sec.layer;
        if z_to(&mut out, sec.depth, &mut depth) {
            let _ = writeln!(out, "; focus {} mm below the surface", num(sec.depth));
            last_g = -1;
        }
        let mode = match l.mode {
            LayerMode::Line => "line",
            LayerMode::Fill => "fill",
            LayerMode::Image => "image",
            LayerMode::Tool => "tool",
        };
        let _ = writeln!(
            out,
            "; Layer '{}' ({mode}) {} mm/s, {}% power, {} pass(es)",
            l.name,
            num(l.speed),
            num(l.power_max),
            l.passes.max(1)
        );
        if m.motion == Motion::Galvo {
            let _ = writeln!(out, "; galvo: frequency {} kHz, pulse {} ns", num(l.frequency_khz), num(l.pulse_ns));
        }
        let _ = writeln!(out, "{}", if l.air_assist { &air_on } else { &air_off });
        let moves = &sec.moves;
        if let Some(r) = &rotary {
            // rotary: straight segments only (arcs would be distorted), surface-speed feeds
            for mv in moves {
                let (x, y, a) = r.map(m, mv.x, mv.y);
                let axes = match a {
                    Some(a) => format!("X{}A{}", num(x), num(a)),
                    None => format!("X{}Y{}", num(x), num(y)),
                };
                if mv.rapid {
                    if last_g != 0 {
                        out.push_str("G0");
                        last_g = 0;
                    }
                    let _ = writeln!(out, "{axes}");
                } else {
                    if last_g != 1 {
                        out.push_str("G1");
                        last_g = 1;
                    }
                    out.push_str(&axes);
                    let s_val = (mv.power * m.s_max).round() as i64;
                    if s_val != last_s {
                        let _ = write!(out, "S{s_val}");
                        last_s = s_val;
                    }
                    let f_val = r.feed(prev_design, (mv.x, mv.y), mv.feed).round().max(1.0) as i64;
                    if f_val != last_f {
                        let _ = write!(out, "F{f_val}");
                        last_f = f_val;
                    }
                    out.push('\n');
                }
                prev_design = (mv.x, mv.y);
            }
            continue;
        }
        let mut i = 0;
        while i < moves.len() {
            let mv = moves[i];
            if mv.rapid {
                let (x, y) = m.to_machine(mv.x, mv.y);
                if last_g != 0 {
                    out.push_str("G0");
                    last_g = 0;
                }
                let _ = writeln!(out, "X{}Y{}", num(x), num(y));
                cur = [x, y];
                i += 1;
                continue;
            }
            // a run of cuts at the same power and feed can be arc-fitted
            let mut j = i;
            while j < moves.len() && !moves[j].rapid && moves[j].power == mv.power && moves[j].feed == mv.feed {
                j += 1;
            }
            let mut pts: Vec<[f64; 2]> = Vec::with_capacity(j - i + 1);
            pts.push(cur);
            for q in &moves[i..j] {
                let (x, y) = m.to_machine(q.x, q.y);
                pts.push([x, y]);
            }
            let segs = if m.arc_fitting && j - i >= 3 {
                arcs::fit_arcs(&pts, ARC_TOL)
            } else {
                pts[1..].iter().map(|p| arcs::Seg::Line(*p)).collect()
            };
            let s_val = (mv.power * m.s_max).round() as i64;
            let f_val = mv.feed.round() as i64;
            for seg in segs {
                let end = match seg {
                    arcs::Seg::Line(e) => {
                        if last_g != 1 {
                            out.push_str("G1");
                            last_g = 1;
                        }
                        let _ = write!(out, "X{}Y{}", num(e[0]), num(e[1]));
                        e
                    }
                    arcs::Seg::Arc { end, center, ccw } => {
                        // arcs always name G2/G3 (I/J are not modal)
                        last_g = if ccw { 3 } else { 2 };
                        let _ = write!(
                            out,
                            "G{}X{}Y{}I{}J{}",
                            last_g,
                            num(end[0]),
                            num(end[1]),
                            num(center[0] - cur[0]),
                            num(center[1] - cur[1])
                        );
                        *arc_count += 1;
                        end
                    }
                };
                if s_val != last_s {
                    let _ = write!(out, "S{s_val}");
                    last_s = s_val;
                }
                if f_val != last_f {
                    let _ = write!(out, "F{f_val}");
                    last_f = f_val;
                }
                out.push('\n');
                cur = end;
            }
            i = j;
        }
    }
    let _ = writeln!(out, "{air_off}");
    if blocks.fire_codes {
        out.push_str("M5\n");
    }
    // back to the focus the job started at
    z_to(&mut out, 0.0, &mut depth);
    for l in &dialect.footer {
        // with a rotary, "park" means turning back to the job's start, not to machine zero
        if rotary.is_some() && l.starts_with("G0") {
            continue;
        }
        let _ = writeln!(out, "{l}");
    }
    if let Some(r) = &rotary {
        let (x, y, a) = r.map(m, job.start.x, r.y0);
        match a {
            Some(_) => {
                let _ = writeln!(out, "G0 X{} A0", num(x));
            }
            None => {
                let _ = writeln!(out, "G0 X{} Y{}", num(x), num(y));
            }
        }
    }
    out
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub time_s: f64,
    pub cut_mm: f64,
    pub travel_mm: f64,
    pub moves: usize,
    /// G2/G3 arcs in the emitted G-code
    pub arcs: usize,
    pub bbox: BBox,
}

/// Time estimate with a simple trapezoid model: each move accelerates from
/// rest at `accel` and decelerates back to rest.
/// Seconds for one move of `d` mm at `feed` mm/min, starting and ending at rest
/// (trapezoid, or triangle when it's too short to reach speed).
pub fn move_time(d: f64, feed: f64, accel: f64) -> f64 {
    let a = accel.max(1.0);
    let v = (feed / 60.0).max(0.01);
    if d > v * v / a { d / v + v / a } else { 2.0 * (d / a).sqrt() }
}

/// Seconds for each move of the job, in order. Moves that carry straight on at the same feed
/// don't stop in between (a picture row is many short on/off moves in one line): each straight
/// run is timed as one move from rest to rest and shared out by length. Before 2026-12-02 each
/// move was timed from rest, which made a 30 mm dithered picture on the P3 (accel 3000) 7 min
/// 54 s instead of xTool Studio's 1 min 20 s.
pub fn move_times(job: &Job, m: &Machine) -> Vec<f64> {
    // a laser that runs layers at their own acceleration (xTool P-series: lines vs pictures)
    let accel_of = |sec: &crate::plan::Section| -> f64 {
        if crate::xtool_p3::p_series_rules(m) { crate::xtool_p3::accel_for(&sec.layer) } else { m.accel }.max(1.0)
    };
    let mut a = job.sections.first().map(accel_of).unwrap_or(m.accel.max(1.0));
    let mut out = Vec::new();
    let mut pos = job.start;
    // the straight run being built: direction, feed, total length, first move's index
    let mut run: Option<((f64, f64), f64, f64, usize)> = None;
    let mut lens = Vec::new();
    let close = |out: &mut Vec<f64>, lens: &[f64], r: Option<((f64, f64), f64, f64, usize)>, a: f64| {
        if let Some((_, f, len, from)) = r {
            let t = move_time(len, f, a);
            for i in from..out.len() {
                out[i] = if len > 0.0 { t * lens[i] / len } else { 0.0 };
            }
        }
    };
    for sec in &job.sections {
        // a new section with another acceleration: finish the run so far at the old one
        let sa = accel_of(sec);
        if (sa - a).abs() > 1e-9 {
            close(&mut out, &lens, run.take(), a);
            a = sa;
        }
        for mv in &sec.moves {
            let p = Pt::new(mv.x, mv.y);
            let d = p.dist(pos);
            let i = out.len();
            out.push(0.0);
            lens.push(d);
            if d > 1e-9 {
                let dir = ((p.x - pos.x) / d, (p.y - pos.y) / d);
                match run {
                    Some((rd, f, len, from)) if (f - mv.feed).abs() < 1e-6 && rd.0 * dir.0 + rd.1 * dir.1 > 0.9998 => {
                        run = Some((rd, f, len + d, from));
                    }
                    r => {
                        // the run ended before this move: time it (moves up to i - 1)
                        let o = out.pop();
                        close(&mut out, &lens, r, a);
                        out.push(o.unwrap_or(0.0));
                        run = Some((dir, mv.feed, d, i));
                    }
                }
            }
            pos = p;
        }
    }
    close(&mut out, &lens, run, a);
    out
}

pub fn estimate(job: &Job, m: &Machine) -> Stats {
    let mut st = Stats { bbox: BBox::empty(), ..Default::default() };
    let mut pos = job.start;
    let times = move_times(job, m);
    let mut k = 0;
    for sec in &job.sections {
        for mv in &sec.moves {
            let p = Pt::new(mv.x, mv.y);
            let d = p.dist(pos);
            st.time_s += times[k];
            k += 1;
            if mv.power > 0.0 {
                st.cut_mm += d;
                st.bbox.add(pos);
                st.bbox.add(p);
            } else {
                st.travel_mm += d;
            }
            st.moves += 1;
            pos = p;
        }
    }
    st
}

#[cfg(test)]
mod timing_tests {
    use super::*;

    #[test]
    fn a_picture_row_is_one_run() {
        use crate::plan::{Job, Mv, Section};
        // 100 on/off moves of 0.1 mm in one line at 300 mm/s: timed like one 10 mm move
        let moves: Vec<Mv> = (1..=100).map(|i| Mv { x: i as f64 * 0.1, y: 0.0, power: if i % 2 == 0 { 0.5 } else { 0.0 }, feed: 18000.0, rapid: false }).collect();
        let job = Job { sections: vec![Section { layer: Default::default(), moves, depth: 0.0 }], ..Default::default() };
        let m = Machine { accel: 3000.0, ..Default::default() };
        let t = estimate(&job, &m).time_s;
        assert!((t - move_time(10.0, 18000.0, 3000.0)).abs() < 1e-9, "{t}");
        assert!((move_times(&job, &m).iter().sum::<f64>() - t).abs() < 1e-9);
    }
}
