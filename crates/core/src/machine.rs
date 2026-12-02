//! Machine profiles. One profile describes any laser PiLight can drive:
//! gantry machines (diode, CO2) and galvo machines (fiber, MOPA, UV).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LaserKind {
    Diode,
    Co2,
    Fiber,
    Mopa,
    Uv,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Motion {
    Gantry,
    Galvo,
}

/// Where machine (0,0) sits relative to the work area as seen from above.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    FrontLeft,
    RearLeft,
    Center,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Controller {
    /// GRBL 1.1 / grblHAL / FluidNC — G-code over serial or TCP
    Grbl,
    /// BJJCZ / EZCAD2-class galvo boards over USB (driver planned)
    Bjjcz,
    /// xTool machines (proprietary protocol over USB / Wi-Fi; driver planned)
    Xtool,
    /// Ruida DSP (driver planned)
    Ruida,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Machine {
    pub id: String,
    pub name: String,
    pub kind: LaserKind,
    pub motion: Motion,
    pub controller: Controller,
    /// work area, mm
    pub bed_w: f64,
    pub bed_h: f64,
    pub origin: Origin,
    /// GRBL $30 — S value that means 100 %
    pub s_max: f64,
    /// mm/min, used for rapids and time estimates
    pub max_rate: f64,
    /// mm/s²
    pub accel: f64,
    /// beam spot diameter, mm
    pub spot: f64,
    /// laser output, watts (informational, used by the simulator)
    pub watts: f64,
    /// M4 dynamic power (true) or M3 constant power
    pub dynamic_power: bool,
    pub baud: u32,
    /// Emit G2/G3 arcs for curves instead of many short lines
    pub arc_fitting: bool,
    /// Protocol family within a controller, e.g. "xtool-d", "xtool-s1",
    /// "xtool-v2" (empty for plain GRBL)
    pub family: String,
    /// Maker and model (from the catalogue, or what the laser says about itself, e.g. "P3"), for
    /// model-specific rules such as the xTool P-series' raster run-ups; empty when unknown
    pub maker: String,
    pub model: String,
    /// xTool: home (M28) and run in absolute coordinates instead of starting
    /// from the current head position
    pub home_first: bool,
    /// rotary attachment (gantry machines)
    pub rotary: Rotary,
    /// where the job is placed when it runs
    pub start_from: StartFrom,
    /// motorised Z (head or bed): layers may set a focus offset / step per pass
    pub z_axis: bool,
    /// deeper focus is +Z on this machine (bed moves up) rather than −Z (head moves down)
    pub z_reverse: bool,
    /// the maker's own G-code around the job (e.g. from a LightBurn "Custom GCode" device)
    pub gcode: GcodeBlocks,
}

/// G-code a laser needs around every job, as LightBurn's Custom GCode devices
/// supply it. Empty means PiLight's usual output.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct GcodeBlocks {
    /// the very top of the file (some firmware reads a comment header here)
    pub header: String,
    /// machine setup before the job
    pub start: String,
    /// after the job; replaces PiLight's park and M2
    pub end: String,
    /// switch the laser with M3/M4 … M5 (false: power is only the S on each move)
    pub fire_codes: bool,
    /// air assist on / off (empty: M8 / M9)
    pub air_on: String,
    pub air_off: String,
}

impl Default for GcodeBlocks {
    fn default() -> Self {
        Self { header: String::new(), start: String::new(), end: String::new(), fire_codes: true, air_on: String::new(), air_off: String::new() }
    }
}

impl GcodeBlocks {
    /// a block's lines, without blank ones
    pub fn lines(block: &str) -> Vec<String> {
        block.lines().map(|l| l.trim_end().to_string()).filter(|l| !l.trim().is_empty()).collect()
    }
}

/// LightBurn-style "Start From": run the job where it sits on the bed, or move
/// it so one of its nine anchor points lands on the head / a saved origin.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartMode {
    #[default]
    Absolute,
    Current,
    User,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StartFrom {
    pub mode: StartMode,
    /// 0..8, row by row from the design's top-left; 4 = centre
    pub anchor: u8,
    /// saved user origin, design mm
    pub user_x: f64,
    pub user_y: f64,
    /// head position when the job was generated, design mm (Current mode)
    pub head_x: f64,
    pub head_y: f64,
}

impl Default for StartFrom {
    fn default() -> Self {
        Self { mode: StartMode::Absolute, anchor: 6, user_x: 0.0, user_y: 0.0, head_x: 0.0, head_y: 0.0 }
    }
}

impl StartFrom {
    /// Where the anchor should land, or None to leave the job where it is.
    pub fn target(&self) -> Option<(f64, f64)> {
        match self.mode {
            StartMode::Absolute => None,
            StartMode::Current => Some((self.head_x, self.head_y)),
            StartMode::User => Some((self.user_x, self.user_y)),
        }
    }
    /// The anchor point of a box (design coords: y grows toward the front).
    pub fn anchor_of(&self, min_x: f64, min_y: f64, max_x: f64, max_y: f64) -> (f64, f64) {
        let a = self.anchor.min(8);
        let fx = [0.0, 0.5, 1.0][(a % 3) as usize];
        let fy = [0.0, 0.5, 1.0][(a / 3) as usize];
        (min_x + (max_x - min_x) * fx, min_y + (max_y - min_y) * fy)
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RotaryKind {
    /// object rests on driven rollers — only the roller size matters
    Roller,
    /// object is gripped and turned directly — the object size matters
    Chuck,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RotaryAxis {
    /// rotary motor plugged into the Y port (most diode / CO2 lasers)
    Y,
    /// a real 4th axis on the controller (grblHAL, FluidNC), in degrees
    A,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Rotary {
    pub enabled: bool,
    pub kind: RotaryKind,
    pub axis: RotaryAxis,
    /// mm
    pub object_diameter: f64,
    /// mm (roller type)
    pub roller_diameter: f64,
    /// motor steps for one full turn of the roller / chuck (incl. microstepping and gearing)
    pub steps_per_rotation: f64,
    /// the controller's Y steps per mm ($101 on GRBL) — Y-port rotaries move in "Y millimetres"
    pub y_steps_per_mm: f64,
    /// turn the other way
    pub reverse: bool,
}

impl Default for Rotary {
    fn default() -> Self {
        Rotary {
            enabled: false,
            kind: RotaryKind::Roller,
            axis: RotaryAxis::Y,
            object_diameter: 70.0,
            roller_diameter: 20.0,
            steps_per_rotation: 3200.0,
            y_steps_per_mm: 80.0,
            reverse: false,
        }
    }
}

impl Rotary {
    /// Surface distance travelled for one turn of the driven part.
    pub fn surface_per_rotation(&self) -> f64 {
        std::f64::consts::PI * match self.kind {
            RotaryKind::Roller => self.roller_diameter,
            RotaryKind::Chuck => self.object_diameter,
        }
    }
    /// Machine units (Y mm, or A degrees) per mm along the object's surface.
    pub fn units_per_surface_mm(&self) -> f64 {
        let per_rot = match self.axis {
            RotaryAxis::Y => self.steps_per_rotation / self.y_steps_per_mm.max(1e-9),
            RotaryAxis::A => 360.0,
        };
        per_rot / self.surface_per_rotation().max(1e-9)
    }
    /// The object's circumference: the tallest design that fits once round.
    pub fn circumference(&self) -> f64 {
        std::f64::consts::PI * self.object_diameter
    }
}

impl Default for Machine {
    fn default() -> Self {
        presets().remove(0)
    }
}

pub fn presets() -> Vec<Machine> {
    vec![
        Machine {
            id: "diode-10w".into(),
            name: "Diode 10 W · 400×400 · GRBL".into(),
            kind: LaserKind::Diode,
            motion: Motion::Gantry,
            controller: Controller::Grbl,
            bed_w: 400.0,
            bed_h: 400.0,
            origin: Origin::FrontLeft,
            s_max: 1000.0,
            max_rate: 6000.0,
            accel: 1000.0,
            spot: 0.08,
            watts: 10.0,
            dynamic_power: true,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
        },
        Machine {
            id: "co2-60w".into(),
            name: "CO2 60 W · 600×400 · GRBL".into(),
            kind: LaserKind::Co2,
            motion: Motion::Gantry,
            controller: Controller::Grbl,
            bed_w: 600.0,
            bed_h: 400.0,
            origin: Origin::RearLeft,
            s_max: 1000.0,
            max_rate: 24000.0,
            accel: 3000.0,
            spot: 0.15,
            watts: 60.0,
            dynamic_power: true,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
        },
        xtool("xtool-d1pro", "xTool D1 Pro / D1 Pro 2.0 · 430×400", "xtool-d", LaserKind::Diode, Motion::Gantry, 430.0, 400.0, 20.0, 230400),
        xtool("xtool-s1", "xTool S1 · 498×319 (USB)", "xtool-s1", LaserKind::Diode, Motion::Gantry, 498.0, 319.0, 20.0, 115200),
        xtool("xtool-f1", "xTool F1 / F1 Ultra · galvo (planned)", "xtool-v2", LaserKind::Fiber, Motion::Galvo, 115.0, 115.0, 20.0, 115200),
        xtool("xtool-p2", "xTool P2 / P2S · CO2 600×305 (planned)", "xtool-v2", LaserKind::Co2, Motion::Gantry, 600.0, 305.0, 55.0, 115200),
        xtool("xtool-m1", "xTool M1 / M1 Ultra · 385×300 (planned)", "xtool-v2", LaserKind::Diode, Motion::Gantry, 385.0, 300.0, 10.0, 115200),
        xtool("xtool-m2", "xTool M2 · diode 426×320 (planned)", "xtool-v2", LaserKind::Diode, Motion::Gantry, 426.0, 320.0, 10.0, 115200),
        xtool("xtool-x1", "xTool X1 · CO2 615×320", "xtool-v2", LaserKind::Co2, Motion::Gantry, 615.0, 320.0, 55.0, 115200),
        xtool("xtool-f2", "xTool F2 · diode + IR galvo 115×115 (planned)", "xtool-v2", LaserKind::Diode, Motion::Galvo, 115.0, 115.0, 15.0, 115200),
        xtool("xtool-f2ultra", "xTool F2 Ultra · MOPA + diode galvo 220×220 (planned)", "xtool-v2", LaserKind::Mopa, Motion::Galvo, 220.0, 220.0, 60.0, 115200),
        xtool("xtool-f2ultra-uv", "xTool F2 Ultra UV · UV galvo 200×200 (planned)", "xtool-v2", LaserKind::Uv, Motion::Galvo, 200.0, 200.0, 5.0, 115200),
        Machine {
            id: "fiber-30w".into(),
            name: "Fiber Galvo 30 W · 110×110 lens".into(),
            kind: LaserKind::Fiber,
            motion: Motion::Galvo,
            controller: Controller::Bjjcz,
            bed_w: 110.0,
            bed_h: 110.0,
            origin: Origin::Center,
            s_max: 1000.0,
            max_rate: 300000.0,
            accel: 100000.0,
            spot: 0.03,
            watts: 30.0,
            dynamic_power: false,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
        },
        Machine {
            id: "mopa-60w".into(),
            name: "MOPA Galvo 60 W · 150×150 lens".into(),
            kind: LaserKind::Mopa,
            motion: Motion::Galvo,
            controller: Controller::Bjjcz,
            bed_w: 150.0,
            bed_h: 150.0,
            origin: Origin::Center,
            s_max: 1000.0,
            max_rate: 300000.0,
            accel: 100000.0,
            spot: 0.03,
            watts: 60.0,
            dynamic_power: false,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
        },
        Machine {
            id: "uv-5w".into(),
            name: "UV Galvo 5 W · 110×110 lens".into(),
            kind: LaserKind::Uv,
            motion: Motion::Galvo,
            controller: Controller::Bjjcz,
            bed_w: 110.0,
            bed_h: 110.0,
            origin: Origin::Center,
            s_max: 1000.0,
            max_rate: 200000.0,
            accel: 100000.0,
            spot: 0.02,
            watts: 5.0,
            dynamic_power: false,
            baud: 115200,
            arc_fitting: true,
            family: String::new(),
            maker: String::new(),
            model: String::new(),
            home_first: false,
            rotary: Rotary::default(),
            start_from: StartFrom::default(),
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
        },
    ]
}

#[allow(clippy::too_many_arguments)]
fn xtool(id: &str, name: &str, family: &str, kind: LaserKind, motion: Motion, w: f64, h: f64, watts: f64, baud: u32) -> Machine {
    Machine {
        id: id.into(),
        name: name.into(),
        kind,
        motion,
        controller: Controller::Xtool,
        bed_w: w,
        bed_h: h,
        // xTool gantry machines work from the rear-left corner, Y down
        origin: if motion == Motion::Galvo { Origin::Center } else { Origin::RearLeft },
        s_max: 1000.0,
        max_rate: if motion == Motion::Galvo { 300000.0 } else { 24000.0 },
        accel: if motion == Motion::Galvo { 100000.0 } else { 3000.0 },
        spot: 0.08,
        watts,
        dynamic_power: true,
        baud,
        // G2/G3 support on xTool firmware is not documented — send lines
        arc_fitting: false,
        family: family.into(),
        maker: String::new(),
        model: String::new(),
        home_first: false,
        rotary: Rotary::default(),
            start_from: StartFrom::default(),
            z_axis: false,
            z_reverse: false,
            gcode: GcodeBlocks::default(),
    }
}

impl Machine {
    /// Design (top-left, Y down) → machine coordinates.
    pub fn to_machine(&self, x: f64, y: f64) -> (f64, f64) {
        match self.origin {
            Origin::FrontLeft => (x, self.bed_h - y),
            Origin::RearLeft => (x, y),
            Origin::Center => (x - self.bed_w / 2.0, self.bed_h / 2.0 - y),
        }
    }
    /// Machine → design coordinates.
    pub fn to_design(&self, x: f64, y: f64) -> (f64, f64) {
        match self.origin {
            Origin::FrontLeft => (x, self.bed_h - y),
            Origin::RearLeft => (x, y),
            Origin::Center => (x + self.bed_w / 2.0, self.bed_h / 2.0 - y),
        }
    }
}
