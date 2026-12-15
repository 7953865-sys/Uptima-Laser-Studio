//! The Acme Beam's own job file: plain text, one move per line. Pure code: no network, no app, so it's easy to test.
//!
//! ```text
//! ACME 1
//! BOX 20 30 60 70      the job's box on the bed, mm
//! M 20 30              move, beam off
//! L 60 30 500 3000     line at 50.0 % power (tenths of a percent), 3000 mm/min
//! END
//! ```

use crate::gcode::num;
use crate::machine::Machine;
use crate::plan::Job;

/// Where a job or frame sits on the bed, in the laser's own millimeters.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

fn bounds(points: impl Iterator<Item = (f64, f64)>) -> Option<Bounds> {
    points.fold(None, |b, (x, y)| {
        Some(match b {
            None => Bounds { x0: x, y0: y, x1: x, y1: y },
            Some(b) => Bounds { x0: b.x0.min(x), y0: b.y0.min(y), x1: b.x1.max(x), y1: b.y1.max(y) },
        })
    })
}

/// The box round a frame's path (design mm), refused when it leaves the bed.
pub fn frame_box(path: &[(f64, f64)], m: &Machine) -> Result<Bounds, String> {
    on_bed(bounds(path.iter().map(|&(x, y)| m.to_machine(x, y))).ok_or("Nothing to frame.")?, m)
}

fn on_bed(b: Bounds, m: &Machine) -> Result<Bounds, String> {
    let slack = 0.01;
    if b.x0 < -slack || b.y0 < -slack || b.x1 > m.bed_w + slack || b.y1 > m.bed_h + slack {
        return Err("This runs off the work area. Move the design in, or turn overscan down.".into());
    }
    Ok(b)
}

/// The job file. Every number the laser gets is made here.
pub fn build_job(job: &Job, m: &Machine) -> Result<Vec<u8>, String> {
    let moves = || job.sections.iter().flat_map(|s| s.moves.iter());
    if !moves().any(|v| !v.rapid && v.power > 0.0) {
        return Err("Nothing to burn.".into());
    }
    // `to_machine` turns PiLight's design millimeters (0, 0 at the rear left, Y toward the front) into the laser's
    let b = on_bed(bounds(moves().map(|v| m.to_machine(v.x, v.y))).ok_or("Nothing to burn.")?, m)?;
    let mut out = format!("ACME 1\nBOX {} {} {} {}\n", num(b.x0), num(b.y0), num(b.x1), num(b.y1));
    for v in moves() {
        let (x, y) = m.to_machine(v.x, v.y);
        if v.rapid {
            out += &format!("M {} {}\n", num(x), num(y));
        } else {
            // power is 0 to 1 in the plan. It can be 0 on a line too: that's the run-up before an engraved row
            let power = (v.power.clamp(0.0, 1.0) * 1000.0).round() as i64;
            out += &format!("L {} {} {power} {}\n", num(x), num(y), num(v.feed));
        }
    }
    out += "END\n";
    Ok(out.into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::{Mv, Section};

    fn acme() -> Machine {
        serde_json::from_str(r#"{"controller":"grbl","family":"acme","origin":"rearLeft","bedW":300,"bedH":200,"maxRate":6000}"#).unwrap()
    }
    fn mv(x: f64, y: f64, power: f64, rapid: bool) -> Mv {
        Mv { x, y, power, feed: 3000.0, rapid }
    }
    fn job(moves: Vec<Mv>) -> Job {
        Job { sections: vec![Section { layer: Default::default(), moves, depth: 0.0, repeat: 1 }], ..Default::default() }
    }

    #[test]
    fn writes_the_file_the_laser_expects() {
        let j = job(vec![mv(20.0, 30.0, 0.0, true), mv(60.0, 30.0, 0.5, false), mv(60.0, 70.0, 0.5, false)]);
        let text = String::from_utf8(build_job(&j, &acme()).unwrap()).unwrap();
        assert_eq!(text, "ACME 1\nBOX 20 30 60 70\nM 20 30\nL 60 30 500 3000\nL 60 70 500 3000\nEND\n");
    }

    #[test]
    fn refuses_what_it_must_not_burn() {
        assert!(build_job(&job(vec![mv(20.0, 30.0, 0.0, true)]), &acme()).is_err(), "nothing to burn");
        assert!(build_job(&job(vec![mv(0.0, 0.0, 0.0, true), mv(301.0, 10.0, 0.5, false)]), &acme()).is_err(), "off the bed");
        assert!(frame_box(&[(-5.0, 10.0), (20.0, 20.0)], &acme()).is_err());
    }
}
