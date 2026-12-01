//! xTool V2 job file (the `PROCESSING.zip` the X1 and other V2-firmware
//! machines run). Clean-room: the format here was read from a capture of
//! traffic between a third-party app and the user's own X1 (2026-11-30,
//! `captures/X1-PROTOCOL-NOTES.md` and `captures/x1-sample-job/`). Nothing is
//! taken from xTool's or any other app's code.
//!
//! The zip holds three members:
//!   motor_0.gc     gantry G-code with xTool's setup/auto-focus M-codes
//!   galvo_0.gc     galvo G-code (empty for gantry heads like the X1 CO2 head)
//!   task_multi.json segment list the firmware reads first
//!
//! Scope: only the X1-style **gantry** job (motion = Gantry) is built, because
//! that is the only V2 machine captured. Galvo V2 models (F1, F2, UV) use a
//! different job and are not built here.
//!
//! NOT yet validated on hardware. The frame geometry and coordinates are
//! understood; the opaque setup M-codes are reproduced verbatim from the one
//! capture, and the power/feed and auto-focus values are best-effort. First
//! real jobs must be low power on scrap — the machine's own button press is
//! still required to start, which is the backstop.

use crate::gcode::num;
use crate::machine::Machine;
use crate::plan::Job;

/// V-axis position that focuses on the empty bed when the machine's own
/// calibration can't be read (the user's X1: CO2 b 152.2 + delta −1.043).
/// V is measured downward from the top: a larger V puts the head lower.
pub const DEFAULT_BED_FOCUS_V: f64 = 151.157;

/// Where the head goes for the job.
#[derive(Debug, Clone, Copy)]
pub struct Focus {
    /// V that focuses on the empty bed (from the machine's `laser_force_measure.json`)
    pub bed_v: f64,
    /// material height, mm (the head is raised by this much)
    pub thickness: f64,
}

impl Default for Focus {
    fn default() -> Self {
        Self { bed_v: DEFAULT_BED_FOCUS_V, thickness: 0.0 }
    }
}

impl Focus {
    /// The V position for the job. Errors rather than send a head below the
    /// bed focus or above the top of its travel.
    pub fn v(&self) -> Result<f64, String> {
        if !(0.0..=80.0).contains(&self.thickness) {
            return Err(format!("Material height {:.1} mm is out of range (0–80 mm).", self.thickness));
        }
        let v = self.bed_v - self.thickness;
        if v < 0.0 {
            return Err("The material is too tall for the laser.".into());
        }
        Ok(v)
    }
}

/// CRC-32 (the standard zip/IEEE one) — needed for zip member headers.
pub fn crc32(data: &[u8]) -> u32 {
    let mut c: u32 = 0xFFFF_FFFF;
    for &b in data {
        c ^= b as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 };
        }
    }
    !c
}

/// Machine-coordinate bounding box of the cutting (laser-on) moves.
pub fn cut_bbox(job: &Job, m: &Machine) -> Option<(f64, f64, f64, f64)> {
    let mut b: Option<(f64, f64, f64, f64)> = None;
    for s in &job.sections {
        for mv in &s.moves {
            if mv.rapid || mv.power <= 0.0 {
                continue;
            }
            let (x, y) = m.to_machine(mv.x, mv.y);
            b = Some(match b {
                None => (x, y, x, y),
                Some((a, c, d, e)) => (a.min(x), c.min(y), d.max(x), e.max(y)),
            });
        }
    }
    b
}

/// Build `motor_0.gc` for a gantry V2 head (the X1 CO2 head in the capture).
pub fn x1_motor_gcode(job: &Job, m: &Machine, focus: Focus) -> Result<String, String> {
    let focus_v = focus.v()?;
    // the machine's own markers: "# JS001 55W HEAD", "# JS001 55W VECTOR START", "… VECTOR TAIL", "… TAIL"
    let watt_label = format!("JS001 {}W", m.watts.round() as i64);
    let (bx0, by0, bx1, by1) = cut_bbox(job, m).unwrap_or((0.0, 0.0, 0.0, 0.0));
    let max_power = job
        .sections
        .iter()
        .flat_map(|s| s.moves.iter())
        .filter(|mv| !mv.rapid)
        .map(|mv| mv.power)
        .fold(0.0_f64, f64::max);

    let mut g = String::new();
    // --- header comments the firmware parses ---
    g.push_str(&format!("# {watt_label} HEAD\n"));
    g.push_str("# WorkingInfo={\"head\":4}\n");
    g.push_str("# WorkingInfo={\"proc_mode\":[1]}\n");
    g.push_str(&format!("# WorkingInfo={{\"thickness\":{}}}\n", num(focus.thickness)));
    g.push_str(&format!(
        "# WorkingInfo={{\"process_bbox\":[{},{},{},{}]}}\n",
        num(bx0), num(by0), num(bx1), num(by1)
    ));
    g.push_str(&format!("# WorkingInfo={{\"max_power\":{}}}\n", (max_power * 100.0).round() as i64));
    g.push_str("# WorkingInfo={\"min_speed\":100}\n");
    g.push_str(&format!("# gc={{\"skipVAxis\":true,\"keys\":[\"x\",\"y\"],\"maxZ\":{},\"cameraYDir\":-1}}\n", num(focus_v)));
    // --- setup block (verbatim from the capture; opaque xTool M-codes) ---
    for line in [
        "G90", "G1 F30000", "G0 F30000", "G20",
        "M4711 S2000", "M32 X1500 Y1500 U200", "M4708 A1", "M541 S0",
        "G0 X0 Y0 F30000", "M4710 S1", "M4642 S3300", "G4 P100", "M4641 S1", "G4 P2000",
    ] {
        g.push_str(line);
        g.push('\n');
    }
    g.push_str(&format!("G0 V{} F2400\n", num(focus_v)));
    for line in ["G0 F30000", "M4706 S0", "M15 S1000", "M4685 S1", "G4 P2000", "M4685 S0", "M15 S0"] {
        g.push_str(line);
        g.push('\n');
    }
    // --- motion ---
    g.push_str(&format!("# {} VECTOR START\n", watt_label));
    g.push_str(&format!(
        "# blockConfig={{\"powerFactor\":{},\"isVector\":true,\"useOffset\":false,\"offset\":{{\"x\":0,\"y\":0}}}}\n",
        num(max_power)
    ));
    g.push_str("# motion_start\nM1002 P1\nM4707 S0.5\n");
    for s in &job.sections {
        for mv in &s.moves {
            let (x, y) = m.to_machine(mv.x, mv.y);
            if mv.rapid || mv.power <= 0.0 {
                g.push_str(&format!("G0X{}Y{}\n", num(x), num(y)));
            } else {
                // S scaled by s_max (1000 for xTool), matching the capture's S20 at ~2%.
                let sv = (mv.power * m.s_max).round() as i64;
                g.push_str(&format!("G1X{}Y{}S{}F{}\n", num(x), num(y), sv, num(mv.feed)));
            }
        }
    }
    g.push_str("G0X0Y0\n");
    // --- tail (verbatim) ---
    g.push_str(&format!("# {} VECTOR TAIL\nG1 S0\n# motion_end\n# END\n", watt_label));
    for line in ["G0 V0 F2400", "G0 F30000", "G0 X0 Y0 F30000", "G0 U0 F30000", "G1 S0", "M6", "M4641 S0"] {
        g.push_str(line);
        g.push('\n');
    }
    g.push_str(&format!("# {} TAIL\n", watt_label));
    Ok(g)
}

fn task_multi_json(motor_len: usize) -> String {
    format!(
        "{{\n  \"seg-0\": {{\n    \"cycle_num\": 1,\n    \"galvo_file_name\": \"galvo_0.gc\",\n    \"galvo_file_size\": 0,\n    \"mode\": \"MOTOR\",\n    \"motor_file_name\": \"motor_0.gc\",\n    \"motor_file_size\": {motor_len},\n    \"workhead\": \"CO2\"\n  }},\n  \"task_list\": [\n    \"seg-0\"\n  ],\n  \"task_total\": 1\n}}"
    )
}

/// One member of a stored (uncompressed) zip.
fn zip_member(name: &str, data: &[u8], out: &mut Vec<u8>, central: &mut Vec<u8>, offset: u32) {
    let crc = crc32(data);
    let n = name.len() as u16;
    let sz = data.len() as u32;
    // local file header
    out.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04]);
    // version needed, flags, method 0 (stored), mod time, mod date (1980-01-01)
    out.extend_from_slice(&[20, 0, 0, 0, 0, 0, 0, 0, 0x21, 0]);
    out.extend_from_slice(&crc.to_le_bytes());
    out.extend_from_slice(&sz.to_le_bytes()); // compressed
    out.extend_from_slice(&sz.to_le_bytes()); // uncompressed
    out.extend_from_slice(&n.to_le_bytes());
    out.extend_from_slice(&[0, 0]); // extra len
    out.extend_from_slice(name.as_bytes());
    out.extend_from_slice(data);
    // central directory record
    central.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02]);
    // made by, needed, flags, method (stored), mod time, mod date (match the local header)
    central.extend_from_slice(&[20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0x21, 0]);
    central.extend_from_slice(&crc.to_le_bytes());
    central.extend_from_slice(&sz.to_le_bytes());
    central.extend_from_slice(&sz.to_le_bytes());
    central.extend_from_slice(&n.to_le_bytes());
    central.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // extra/comment/disk/attrs
    central.extend_from_slice(&offset.to_le_bytes());
    central.extend_from_slice(name.as_bytes());
}

/// Build the complete `PROCESSING.zip` for a gantry V2 job.
pub fn build_job_zip(job: &Job, m: &Machine, focus: Focus) -> Result<Vec<u8>, String> {
    let motor = x1_motor_gcode(job, m, focus)?;
    let galvo = String::new();
    let task = task_multi_json(motor.len());
    let members: [(&str, &[u8]); 3] =
        [("galvo_0.gc", galvo.as_bytes()), ("motor_0.gc", motor.as_bytes()), ("task_multi.json", task.as_bytes())];

    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in members {
        let offset = out.len() as u32;
        zip_member(name, data, &mut out, &mut central, offset);
    }
    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);
    // end of central directory
    out.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0]);
    out.extend_from_slice(&3u16.to_le_bytes()); // entries on disk
    out.extend_from_slice(&3u16.to_le_bytes()); // total entries
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&[0, 0]); // comment len
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_standard_vector() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn zip_is_well_formed() {
        let m = crate::machine::presets().into_iter().find(|m| m.id == "xtool-x1").unwrap();
        let mut job = Job::default();
        let sec = crate::plan::Section {
            layer: crate::model::Layer::default(),
            depth: 0.0,
            moves: vec![
                crate::plan::Mv { x: 10.0, y: 10.0, power: 0.0, feed: 30000.0, rapid: true },
                crate::plan::Mv { x: 40.0, y: 10.0, power: 0.2, feed: 6000.0, rapid: false },
                crate::plan::Mv { x: 40.0, y: 40.0, power: 0.2, feed: 6000.0, rapid: false },
            ],
        };
        job.sections.push(sec);
        let zip = build_job_zip(&job, &m, Focus::default()).unwrap();
        assert_eq!(&zip[..4], &[0x50, 0x4b, 0x03, 0x04], "zip local header");
        assert_eq!(&zip[zip.len() - 22..zip.len() - 18], &[0x50, 0x4b, 0x05, 0x06], "zip EOCD");
        // read it back the way unzip does: central directory → each local header → data + CRC
        let u16le = |o: usize| u16::from_le_bytes([zip[o], zip[o + 1]]) as usize;
        let u32le = |o: usize| u32::from_le_bytes(zip[o..o + 4].try_into().unwrap()) as usize;
        let eocd = zip.len() - 22;
        let (count, mut cd) = (u16le(eocd + 10), u32le(eocd + 16));
        let mut names = Vec::new();
        for _ in 0..count {
            assert_eq!(&zip[cd..cd + 4], &[0x50, 0x4b, 0x01, 0x02], "central header");
            let (crc, size, nlen) = (u32le(cd + 16), u32le(cd + 24), u16le(cd + 28));
            let extra = u16le(cd + 30) + u16le(cd + 32);
            let local = u32le(cd + 42);
            let name = std::str::from_utf8(&zip[cd + 46..cd + 46 + nlen]).unwrap().to_string();
            assert_eq!(&zip[local..local + 4], &[0x50, 0x4b, 0x03, 0x04], "local header for {name}");
            let (lnlen, lextra) = (u16le(local + 26), u16le(local + 28));
            assert_eq!(&zip[local + 30..local + 30 + lnlen], name.as_bytes(), "local name for {name}");
            let data = &zip[local + 30 + lnlen + lextra..local + 30 + lnlen + lextra + size];
            assert_eq!(crc32(data) as usize, crc, "crc of {name}");
            names.push(name);
            cd += 46 + nlen + extra;
        }
        assert_eq!(names, ["galvo_0.gc", "motor_0.gc", "task_multi.json"]);
        let gc = x1_motor_gcode(&job, &m, Focus { bed_v: 151.157, thickness: 3.0 }).unwrap();
        assert!(gc.contains("G0 V148.157 F2400"), "head raised by the material height");
        assert!(gc.contains("\"thickness\":3"));
        assert!(gc.contains("G1X40Y10S200F6000"), "motion with S=power*s_max:\n{gc}");
        assert!(gc.contains("process_bbox"), "header present");
    }

    #[test]
    fn focus_limits() {
        assert_eq!(Focus::default().v().unwrap(), 151.157);
        assert!(Focus { bed_v: 151.0, thickness: -1.0 }.v().is_err());
        assert!(Focus { bed_v: 151.0, thickness: 90.0 }.v().is_err());
        assert!(Focus { bed_v: 40.0, thickness: 50.0 }.v().is_err());
    }
}
