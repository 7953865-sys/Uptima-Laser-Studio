//! Output drivers: turn a machine-neutral `Job` into whatever a controller
//! family consumes. GRBL G-code is the first; xTool, Ruida and BJJCZ/EZCAD
//! galvo boards plug in here without touching planning or the UI.

use serde::Serialize;

use crate::machine::{Controller, Machine};
use crate::plan::Job;

pub enum Payload {
    /// Line-oriented text (G-code). Streamed line by line.
    Text(String),
    /// Binary job file / command buffer (Ruida .rd, BJJCZ list commands, …).
    Binary(Vec<u8>),
}

impl Payload {
    pub fn as_text(&self) -> Option<&str> {
        match self {
            Payload::Text(s) => Some(s),
            Payload::Binary(_) => None,
        }
    }
}

pub trait OutputDriver: Send + Sync {
    fn controller(&self) -> Controller;
    fn name(&self) -> &'static str;
    /// Suggested file extension when saving the job.
    fn file_ext(&self) -> &'static str;
    fn emit(&self, job: &Job, machine: &Machine) -> Result<Payload, String>;
}

pub struct GrblDriver;

impl OutputDriver for GrblDriver {
    fn controller(&self) -> Controller {
        Controller::Grbl
    }
    fn name(&self) -> &'static str {
        "GRBL 1.1 / grblHAL / FluidNC G-code"
    }
    fn file_ext(&self) -> &'static str {
        "gcode"
    }
    fn emit(&self, job: &Job, machine: &Machine) -> Result<Payload, String> {
        Ok(Payload::Text(crate::gcode::emit_grbl(job, machine)))
    }
}

/// xTool machines. D1-series and S1 run G-code with xTool's setup M-codes
/// (from xTool's public LightBurn device profiles); newer models whose
/// firmware uses the encrypted "V2" protocol are not supported yet.
pub struct XtoolDriver;

impl XtoolDriver {
    pub fn dialect(job: &Job, m: &Machine) -> Result<crate::gcode::Dialect, String> {
        use crate::gcode::{num, Dialect};
        let origin = if m.home_first { vec!["M28".to_string(), "G92 X0 Y0".into()] } else { vec!["G92 X0 Y0".into()] };
        match m.family.as_str() {
            "xtool-d" => {
                // steppers on, laser module on, cross pointer off, work area, flat mode
                let mut header = vec!["M17 S1".into(), "M207 S1".into(), "M106 S0".into()];
                header.push(format!("M205 X{} Y{}", num(m.bed_w), num(m.bed_h)));
                header.push("M101".into());
                header.extend(origin);
                let (hx, hy) = m.to_machine(job.start.x, job.start.y);
                Ok(Dialect { header, footer: vec![format!("G0 X{} Y{}", num(hx), num(hy)), "M18".into()] })
            }
            "xtool-s1" => Ok(Dialect {
                header: vec!["$L".into(), "M109 S1".into(), "M96 S0".into(), "M110 X1Y1Z1".into(), "M7 S1".into()],
                footer: vec![],
            }),
            "xtool-v2" if m.motion == crate::machine::Motion::Galvo => Err(
                "This xTool galvo model uses the V2 protocol; PiLight has no captured job format for the galvo head yet."
                    .to_string(),
            ),
            // xtool-v2 gantry heads (X1, P2, M1) emit a job zip, handled in emit().
            other => Err(format!(
                "This xTool model ({}) uses xTool's newer network protocol, which PiLight does not build jobs for yet.",
                if other.is_empty() { "unknown family" } else { other }
            )),
        }
    }
}

impl OutputDriver for XtoolDriver {
    fn controller(&self) -> Controller {
        Controller::Xtool
    }
    fn name(&self) -> &'static str {
        "xTool (D1 series, S1)"
    }
    fn file_ext(&self) -> &'static str {
        "gcode"
    }
    fn emit(&self, job: &Job, machine: &Machine) -> Result<Payload, String> {
        // V2 gantry heads (X1 and kin) run a job zip, not streamed G-code.
        if machine.family == "xtool-v2" {
            if machine.motion == crate::machine::Motion::Galvo {
                return Err(
                    "This xTool galvo model uses the V2 protocol; PiLight has no captured job format for the galvo head yet."
                        .to_string(),
                );
            }
            return Ok(Payload::Binary(crate::xtool_v2::build_job_zip(job, machine, Default::default())?));
        }
        let d = Self::dialect(job, machine)?;
        Ok(Payload::Text(crate::gcode::emit_gcode(job, machine, &d, &mut 0)))
    }
}

/// Placeholder for controller families whose drivers are not written yet.
pub struct PlannedDriver {
    pub controller: Controller,
    pub name: &'static str,
    pub ext: &'static str,
}

impl OutputDriver for PlannedDriver {
    fn controller(&self) -> Controller {
        self.controller
    }
    fn name(&self) -> &'static str {
        self.name
    }
    fn file_ext(&self) -> &'static str {
        self.ext
    }
    fn emit(&self, _job: &Job, _machine: &Machine) -> Result<Payload, String> {
        Err(format!("The {} output driver is not implemented yet.", self.name))
    }
}

pub fn driver_for(c: Controller) -> Box<dyn OutputDriver> {
    match c {
        Controller::Grbl => Box::new(GrblDriver),
        Controller::Xtool => Box::new(XtoolDriver),
        Controller::Ruida => Box::new(PlannedDriver { controller: c, name: "Ruida DSP", ext: "rd" }),
        Controller::Bjjcz => Box::new(PlannedDriver { controller: c, name: "BJJCZ / EZCAD galvo", ext: "bjj" }),
        Controller::Bsl => Box::new(PlannedDriver { controller: c, name: "BSL galvo", ext: "bsl" }),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverInfo {
    pub controller: Controller,
    pub name: &'static str,
    pub ext: &'static str,
    pub ready: bool,
}

pub fn drivers() -> Vec<DriverInfo> {
    [Controller::Grbl, Controller::Xtool, Controller::Ruida, Controller::Bjjcz, Controller::Bsl]
        .into_iter()
        .map(|c| {
            let d = driver_for(c);
            DriverInfo { controller: c, name: d.name(), ext: d.file_ext(), ready: matches!(c, Controller::Grbl | Controller::Xtool) }
        })
        .collect()
}
