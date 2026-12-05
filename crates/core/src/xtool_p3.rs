//! xTool P-series (P3, and the P2 / P2S, which the user says work the same way) job files,
//! clean-room from our own recording of xTool Studio burning a square on the user's P3
//! (2026-12-02, report 2026-12-02-d1320662 in PiLight-reports).
//!
//! The connection, pairing and upload are the F2 Ultra's (`xtool::v2` `gs_*`); the job is a
//! single `tmp.bgcode`: G-code packed like the F2 Ultra's `motion.bgcode` (`encode_bgcode`),
//! with `# P100` markers, the P3's setup codes, and `WorkingInfo` comments. It's uploaded as
//! fileType "bin" with mode `LIFTING_PLATFORM_PROCESS`; the laser's button starts it.
//! Coordinates are the canvas's own: mm from the top-left of the 915 × 458 bed (checked
//! 2026-12-02: Studio's square, centered at 500.7, 209.6 in its job, shows at 501, 207 in the
//! P3's own 3 px/mm camera photo). S is power in tenths of a percent, F is mm/min.
//!
//! Focus: the lift (`V`, mm) raises the bed toward the head. Studio's Measure (same recording)
//! reads the head's IR distance sensor, raises the bed to 1.5 mm short, reads again and puts the
//! job at `V = V now + distance − 142.3`: the material's surface 142.3 mm from the sensor. A
//! material height `h` focuses at `V = 179.85 − h` (`lift_for_height`): PiLight's Measure focused
//! 5.95 mm plywood (calipers) at V 173.9 (2026-12-02). The black bed slats read about 1.6 mm farther
//! than wood (Studio's bare-bed readings gave 181.5), so the constant comes from the wood.

use crate::machine::Machine;
use crate::plan::Job;
use crate::xtool_gs::encode_bgcode;

fn num(v: f64) -> String {
    crate::gcode::num(v)
}

/// The IR sensor's distance to the material's surface when it's in focus (40 mm lens), mm.
pub const FOCUS_DISTANCE: f64 = 142.3;
/// The lift position that would focus on a 0 mm surface, mm: measured focus 173.9 + 5.95 mm plywood
/// by calipers (the user's P3, 2026-12-02).
pub const BED_FOCUS_V: f64 = 179.85;
/// Measure stops the bed this far short of focus, then reads again (as Studio does).
pub const APPROACH_MARGIN: f64 = 1.5;

/// The lift position that focuses on material `height` mm thick.
pub fn lift_for_height(height: f64) -> f64 {
    BED_FOCUS_V - height.max(0.0)
}

/// The material height a focused lift position means (0 for the bare bed).
pub fn height_for_lift(v: f64) -> f64 {
    (BED_FOCUS_V - v).max(0.0)
}

/// Where the lift should be for focus, from where it is and the sensor's reading there.
pub fn focus_lift(v_now: f64, distance: f64) -> f64 {
    v_now + distance - FOCUS_DISTANCE
}

/// The P3's fixed start and end of a job, seconds (bed to focus, setup moves, going home): two
/// runs of one picture (2026-12-02) took 28 s and 31 s longer than their motion estimates.
pub const JOB_OVERHEAD_S: f64 = 30.0;
/// The P3's accelerations for the estimate, mm/s²: lines (420, `vectorAccel` in Studio's P3 job
/// header; not yet checked against a real job) and fill / picture rows. Studio's header says 3200
/// for rows, but one picture timed on the P3 (2026-12-02, `plan_autosave` with PILIGHT_SPEED /
/// PILIGHT_ACCELS) fits 2700: 300 mm/s took 1:44 (estimate 1:46), 500 mm/s 2:14 (estimate 2:10).
pub const VECTOR_ACCEL: f64 = 420.0;
pub const BITMAP_ACCEL: f64 = 2700.0;

/// The acceleration the P3 runs a layer at.
pub fn accel_for(layer: &crate::model::Layer) -> f64 {
    if crate::xtool_v2::raster_kind(layer).is_some() { BITMAP_ACCEL } else { VECTOR_ACCEL }
}

/// xTool's P-series CO2 lasers (P2, P2S, P3), by the model the laser reports.
pub fn is_p_series(m: &Machine) -> bool {
    matches!(p_family(&m.model).as_str(), "P2" | "P2S" | "P3")
}

/// An xTool model's family name ("P2", "P2S", "P3"…), however it is dressed: "xTool P2", "P2-55W", "p2s".
pub fn p_family(model: &str) -> String {
    let u = model.trim().to_ascii_uppercase();
    let u = u.trim_start_matches("XTOOL").trim();
    let end = u.find(|c: char| !c.is_ascii_alphanumeric()).unwrap_or(u.len());
    u[..end].to_string()
}

#[cfg(test)]
mod family_tests {
    #[test]
    fn names_the_family() {
        for (m, f) in [("P2", "P2"), ("p2s", "P2S"), ("xTool P2", "P2"), ("P2-55W", "P2"), (" P3 ", "P3"), ("F2 Ultra", "F2")] {
            assert_eq!(super::p_family(m), f, "{m}");
        }
    }
}

/// Studio's run-up past each end of a picture row was 8.798 mm at 300 mm/s (P3, 2026-12-02
/// recording, every one of 287 rows). That fits both v² / (2 · 5115) (a steady acceleration) and
/// 2.93 % of the speed (LightBurn-style, the user's suggestion). Only one speed is recorded, so the
/// minimum is the longer of the two until a second recording settles it.
pub const RASTER_RUNUP_ACCEL: f64 = 5115.0;
/// 8.798 mm at 300 mm/s as a share of the speed, %.
pub const RASTER_RUNUP_PCT: f64 = 8.798 / 300.0 * 100.0;

/// Run-up at each end of a scan line, mm (at least 1).
pub fn raster_overscan(speed: f64) -> f64 {
    let v = speed.max(0.0);
    (v * v / (2.0 * RASTER_RUNUP_ACCEL)).max(v * RASTER_RUNUP_PCT / 100.0).max(1.0)
}

/// A layer as the P3 burns it: fills and pictures get the P3's own run-ups.
pub fn p3_layer_for_job(l: &crate::model::Layer) -> crate::model::Layer {
    let mut l = l.clone();
    if crate::xtool_v2::raster_kind(&l).is_some() {
        // Studio's run-up is the minimum; the layer's value can be longer
        l.overscan = l.overscan.max(raster_overscan(l.speed));
        l.overscan_auto = false;
    }
    l
}

/// The power value for a move (tenths of a percent with `s_max` 1000).
fn s_value(mv: &crate::plan::Mv, m: &Machine) -> i64 {
    if mv.rapid || mv.power <= 0.0 { 0 } else { (mv.power * m.s_max).round().max(1.0) as i64 }
}

/// A fill or picture layer as Studio writes it (2026-12-02 recording): a `BITMAP` block in which
/// every move after the first is a modal `G1` (only what changes), run-ups and row changes
/// included, with the laser at `S0`; the speed is set once.
fn write_bitmap_block(g: &mut String, s: &crate::plan::Section, m: &Machine, lift: f64, layer_max: f64, air: i64) {
    use crate::model::Dither;
    let mode = if crate::xtool_v2::raster_kind(&s.layer) == Some(2) || s.layer.dither == Dither::Grayscale { "grayscale" } else { "Jarvis" };
    g.push_str("# P100 BITMAP HEAD\nG4 P0.1\nM32X1960Y500\nM540X350000Y200000\n# motion_start\n");
    g.push_str(&format!(
        "# blockConfig={{\"powerFactor\":{},\"density\":\"{:.2}\",\"power\":[0,100],\"bitmapMode\":\"{mode}\",\"useOffset\":true,\"offset\":{{}},\"isVector\":false}}\n",
        num((layer_max * 1000.0).round() / 1000.0),
        1.0 / s.layer.interval.max(0.01)
    ));
    g.push_str(&format!("M2519S2T0\nM2627 S1\nG0 V{} F2400\nG0 F30000\nM32X1960Y1000\nM540X200000Y200000\nM15 S{air}\nM2509 B1\n", num(lift)));
    let feed = s.moves.iter().find(|mv| !mv.rapid).map(|mv| mv.feed).unwrap_or(s.layer.speed * 60.0);
    g.push_str(&format!("G1F{}S0\n", num(feed)));
    let mut moves = s.moves.iter();
    let Some(first) = moves.next() else { return };
    g.push_str(&format!("G0X{}Y{}\nG0Z40\n", num(first.x), num(first.y)));
    let (mut x, mut y, mut sv) = (first.x, first.y, 0i64);
    for mv in moves {
        let mut line = String::from("G1");
        if (mv.x - x).abs() > 1e-6 {
            line.push_str(&format!("X{}", num(mv.x)));
        }
        if (mv.y - y).abs() > 1e-6 {
            line.push_str(&format!("Y{}", num(mv.y)));
        }
        let s_now = s_value(mv, m);
        if line.len() == 2 {
            continue;
        }
        if s_now != sv {
            line.push_str(&format!("S{s_now}"));
            sv = s_now;
        }
        g.push_str(&line);
        g.push('\n');
        (x, y) = (mv.x, mv.y);
    }
    g.push_str("# P100 BITMAP TAIL\n# motion_end\n");
}

/// Studio's per-block setup lines after `# motion_start` (opaque xTool codes, verbatim).
const BLOCK_SETUP: &[&str] = &["M2519S1T0", "M2627 S1"];

/// The job as text, laid out like xTool Studio's.
pub fn p3_gcode(job: &Job, m: &Machine, height: f64) -> String {
    let lift = lift_for_height(height);
    let burning: Vec<&crate::plan::Section> = job
        .sections
        .iter()
        .filter(|s| s.moves.iter().any(|mv| !mv.rapid && mv.power > 0.0))
        .collect();
    let first = burning.first();
    let speed = first.map(|s| s.layer.speed).unwrap_or(100.0);
    let power = first
        .map(|s| s.moves.iter().filter(|mv| !mv.rapid).map(|mv| mv.power).fold(0.0_f64, f64::max) * 100.0)
        .unwrap_or(0.0);

    let mut g = String::new();
    g.push_str("# date=\n# version=1.10.15\n# algorithmVersion=\n");
    g.push_str(&format!("# gc={{\"size\":{{\"w\":{},\"h\":{}}}}}\n", num(m.bed_w), num(m.bed_h)));
    g.push_str("# gc={\"offset\":{\"x\":0,\"y\":0}}\n# gc={\"start\":{\"x\":0,\"y\":0.0000}}\n");
    g.push_str("# gc={\"keys\":[\"x\",\"y\"],\"rm\":1,\"is3DMode\":false}\n");
    g.push_str("# timeConfig={\"vectorAccel\":420,\"bitmapAccel\":3200,\"thresholdAngle\":174}\n");
    g.push_str("G90\nG0 F3000\n# P100 HEAD\n#co2 laser\nM2518S2\n");
    g.push_str("# WorkingInfo={\"mode\":\"LIFTING_PLATFORM_PROCESS\"}\n# WorkingInfo={\"material\":0}\n");
    g.push_str("# WorkingInfo={\"focalLen\":40}\n");
    g.push_str(&format!("# WorkingInfo={{\"speed\":{}}}\n# WorkingInfo={{\"power\":{}}}\n", num(speed.round()), num(power.round())));
    for line in [
        "M9064 B4", "G198 P70 \"M9064 B4\"", "G198 P78 \"M9064 B4\"", "M9039 C2", "G198 P69 \"M9039 C2\"",
        "G198 P76 \"M9039 V50\"", "G198 P76 \"M9043 H5 I5 J5 K194 L5 M5\"", "M32X1960Y500",
    ] {
        g.push_str(line);
        g.push('\n');
    }
    g.push_str(&format!("G0 V{} F2400\n", num(lift)));
    for line in [
        "G4 P1", "G0 F30000", "G0 X0 Y0", "G0 U0", "M4 S0", "G1 F1000", "M19 S1", "M18 S0", "M541 S1",
    ] {
        g.push_str(line);
        g.push('\n');
    }
    for s in &burning {
        let layer_max = s.moves.iter().filter(|mv| !mv.rapid && mv.power > 0.0).map(|mv| mv.power).fold(0.0_f64, f64::max);
        let air = if s.layer.air_assist { (s.layer.air_level.clamp(0.0, 100.0) * 10.0).round() as i64 } else { 0 };
        if crate::xtool_v2::raster_kind(&s.layer).is_some() {
            write_bitmap_block(&mut g, s, m, lift, layer_max, air);
            continue;
        }
        g.push_str("# P100 VECTOR HEAD\nG4 P0.1\nG90\nM32X1960Y500\nM540X350000Y200000\n# motion_start\n");
        g.push_str(&format!(
            "# blockConfig={{\"powerFactor\":{},\"isVector\":true,\"useOffset\":true,\"offset\":{{}}}}\n",
            num((layer_max * 1000.0).round() / 1000.0)
        ));
        for l in BLOCK_SETUP {
            g.push_str(l);
            g.push('\n');
        }
        g.push_str(&format!("G0 V{} F2400\nG0 F30000\nM32X1960Y1000\nM540X200000Y200000\nM15 S{air}\nM2509 B1\n", num(lift)));
        let mut z_set = false;
        let mut sf: Option<(i64, f64)> = None;
        for mv in &s.moves {
            if mv.rapid || mv.power <= 0.0 {
                g.push_str(&format!("G0X{}Y{}\n", num(mv.x), num(mv.y)));
                if !z_set {
                    // Studio's focus-lens move after the first travel, then the travel again
                    g.push_str(&format!("G0Z40\nG0X{}Y{}\n", num(mv.x), num(mv.y)));
                    z_set = true;
                }
            } else {
                let sv = (mv.power * m.s_max).round().max(1.0) as i64;
                let mut line = format!("G1X{}Y{}", num(mv.x), num(mv.y));
                if sf != Some((sv, mv.feed)) {
                    line.push_str(&format!("S{}F{}", sv, num(mv.feed)));
                    sf = Some((sv, mv.feed));
                }
                g.push_str(&line);
                g.push('\n');
            }
        }
        g.push_str("# P100 VECTOR TAIL\n# motion_end\n");
    }
    g.push_str("# END\n# P100 TAIL\nG4 P0.1\nG90\nG0 S0\nM3 S0\nG0 Z0\nG0 X0 Y0 F30000\nG0 U0 F12000\nG0 F10000\nG1 F10000\nM109 S0\nM6 P1");
    g
}

/// The complete `tmp.bgcode` for a job.
pub fn build_bgcode(job: &Job, m: &Machine, height: f64) -> Result<Vec<u8>, String> {
    if !job.sections.iter().any(|s| s.moves.iter().any(|mv| !mv.rapid && mv.power > 0.0)) {
        return Err("Nothing to burn.".into());
    }
    Ok(encode_bgcode(&p3_gcode(job, m, height)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xtool_gs::decode_bgcode;

    #[test]
    fn packs_like_studio() {
        // lines from Studio's own P3 job, packed and unpacked (the unpacker shows padded digits)
        let b = encode_bgcode("G198 P70 \"M9064 B4\"\nG1X506.383Y204.95S100F6000\n# P100 HEAD");
        assert_eq!(&b[..3], &[0xE7, 0x01, 0x98]);
        assert_eq!(decode_bgcode(&b), "G0198 P70 \"M9064 B04\"\nG01X0506.3830Y0204.95S0100F6000\n# P100 HEAD");
    }

    #[test]
    fn studios_measure_gives_studios_lift() {
        // Studio, 2026-12-02: at V 173.4 the sensor read 143.7 over the plywood; its job used V 174.8
        let v = focus_lift(173.4000091552734, 143.69999694824219);
        assert!((v - 174.80000594824220).abs() < 1e-6, "{v}");
        // the first, coarse reading: V 30, 287.2 → 174.9, approached to 173.4
        assert!((focus_lift(30.0, 287.2) - APPROACH_MARGIN - 173.4).abs() < 0.01);
        assert!((lift_for_height(height_for_lift(v)) - v).abs() < 1e-9);
        assert_eq!(lift_for_height(-3.0), BED_FOCUS_V);
    }

    #[test]
    fn shorter_run_ups_than_the_x1() {
        assert!((raster_overscan(300.0) - 8.798).abs() < 0.001, "Studio's run-up at 300 mm/s");
        assert!((raster_overscan(100.0) - 2.933).abs() < 0.001, "the % rule is longer when slow");
        assert!((raster_overscan(500.0) - 24.438).abs() < 0.01, "the v² rule is longer when fast");
        assert!(raster_overscan(300.0) < crate::xtool_v2::x1_raster_overscan(300.0) / 2.0);
        let m = Machine { model: "P3".into(), ..Default::default() };
        assert!(is_p_series(&m) && !is_p_series(&Machine { model: "X1".into(), ..Default::default() }));
    }

    #[test]
    fn a_square_job() {
        let layer = crate::model::Layer { speed: 100.0, ..Default::default() };
        let mv = |x: f64, y: f64, rapid: bool| crate::plan::Mv { x, y, rapid, power: if rapid { 0.0 } else { 0.1 }, feed: 6000.0 };
        let job = Job {
            sections: vec![crate::plan::Section {
                layer,
                moves: vec![mv(494.92, 204.95, true), mv(506.383, 204.95, false), mv(506.383, 214.236, false), mv(494.92, 214.236, false), mv(494.92, 204.95, false)],
                depth: 0.0,
            }],
            ..Default::default()
        };
        let m = Machine { bed_w: 915.0, bed_h: 458.0, s_max: 1000.0, ..Default::default() };
        let g = p3_gcode(&job, &m, 5.05);
        assert!(g.contains("# gc={\"size\":{\"w\":915,\"h\":458}}"), "{g}");
        assert!(g.contains("G0X494.92Y204.95\nG0Z40\nG0X494.92Y204.95\nG1X506.383Y204.95S100F6000\nG1X506.383Y214.236\n"), "{g}");
        assert!(g.contains("# WorkingInfo={\"power\":10}"), "{g}");
        assert_eq!(g.matches("G0 V174.8 F2400\n").count(), 2, "lift for 6.7 mm, in the header and the block: {g}");
        assert!(build_bgcode(&job, &m, 0.0).is_ok());
    }
}
