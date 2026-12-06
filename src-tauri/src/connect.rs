//! How each laser plug-in connects (docs/PLUGINS.md §4.2): for a connection kind, what it opens and which session
//! runs it. Chosen by the laser's plug-in (`pilight_core::plugin::plugin_for`), not by its controller or family.
//! The sessions themselves (`session/`, `bsl_session.rs`, `jcz_session.rs`) are unchanged by this.

use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

use pilight_core::Machine;
use tauri::{AppHandle, Emitter, State};

use crate::link::{self, Link, SerialLink, TcpLink, VirtualLink};
use crate::{bsl_link, bsl_session, jcz_link, jcz_session, linktest, session, start_session, AppState, R};

pub fn connect(app: AppHandle, state: &State<AppState>, kind: &str, address: &str, machine: Machine) -> R<()> {
    let plugin = pilight_core::plugin::plugin_for(&machine);
    match (plugin.id(), kind) {
        // the virtual laser plays any laser as a GRBL machine
        (_, "virtual") => stream(app, state, kind, address, machine),
        ("bsl", "usb-galvo") => {
            let link = bsl_link::BslLink::open()?;
            let (tx, rx) = channel();
            start_session(state, tx, move || bsl_session::run_bsl(app, link, rx));
            Ok(())
        }
        ("jcz", "usb-galvo") => {
            let link = jcz_link::JczLink::open()?;
            let (tx, rx) = channel();
            start_session(state, tx, move || jcz_session::run_jcz(app, link, rx));
            Ok(())
        }
        (_, "usb-galvo") => Err(format!("A USB galvo connection is for lasers on a BSL or JCZ (EZCAD) card, not {} lasers.", plugin.name())),
        ("xtool-d", "xtool-wifi") if machine.family == "xtool-d" => {
            let client = xtool::XtoolD::new(address.trim());
            client.ping().map_err(|e| format!("No xTool answered at {}: {e}", client.addr))?;
            let (tx, rx) = channel();
            start_session(state, tx, move || session::run_xtool_http(app, client, rx));
            Ok(())
        }
        (_, "xtool-wifi") => Err("Wi-Fi control is supported for the xTool D1 / D1 Pro / D1 Pro 2.0. Connect the S1 with USB.".into()),
        ("xtool-v2", "xtool-v2") => {
            let host = if linktest::is_usb(address) { linktest::find_xtool_usb()? } else { address.trim().to_string() };
            let client = xtool::v2::XtoolV2::connect(&host).map_err(|e| format!("Could not reach the xTool at {host}: {e}"))?;
            let key = if machine.id.is_empty() { host.clone() } else { machine.id.clone() };
            let options = machine.options.clone();
            let (tx, rx) = channel();
            start_session(state, tx, move || session::run_xtool_v2(app, client, host, key, options, rx));
            Ok(())
        }
        (_, "xtool-v2") => Err("This connection is for xTool's newer network models (X1, M2, F2, P2, M1 …).".into()),
        (_, "serial" | "tcp") => match plugin.id() {
            "grbl" | "xtool-s1" => stream(app, state, kind, address, machine),
            "xtool-d" if machine.family == "xtool-d" => stream(app, state, kind, address, machine),
            "xtool-d" | "xtool-v2" => {
                Err("This xTool model uses xTool's newer encrypted protocol, which PiLight can't drive yet. Use the virtual laser to test jobs.".into())
            }
            _ => Err(format!("{} machines need their own driver, which is not written yet. Use the virtual laser to test jobs.", plugin.name())),
        },
        (_, other) => Err(format!("unknown connection type {other}")),
    }
}

/// Lasers that take G-code line by line (GRBL, the xTool D-series and S1 over USB or the network), and the virtual
/// laser.
fn stream(app: AppHandle, state: &State<AppState>, kind: &str, address: &str, machine: Machine) -> R<()> {
    let link: Box<dyn Link> = match kind {
        "virtual" => {
            let app2 = app.clone();
            let m = machine.clone();
            // x0, y0, x1, y1 (design mm), power, feed, z0, z1 (Z / A axis)
            let mut batch: Vec<[f32; 8]> = Vec::new();
            let mut last = Instant::now();
            Box::new(VirtualLink::new(
                machine.bed_w,
                machine.bed_h,
                machine.max_rate,
                state.sim_speed.clone(),
                Box::new(move |burns| {
                    for b in burns {
                        let (x0, y0) = m.to_design(b.x0 as f64, b.y0 as f64);
                        let (x1, y1) = m.to_design(b.x1 as f64, b.y1 as f64);
                        batch.push([x0 as f32, y0 as f32, x1 as f32, y1 as f32, b.power, b.feed, b.z0, b.z1]);
                    }
                    if last.elapsed() > Duration::from_millis(30) || batch.len() > 20000 {
                        let _ = app2.emit("laser-burns", std::mem::take(&mut batch));
                        last = Instant::now();
                    }
                }),
            ))
        }
        "serial" => Box::new(SerialLink::open(address, machine.baud)?),
        "tcp" => Box::new(TcpLink::open(address)?),
        other => return Err(format!("unknown connection type {other}")),
    };
    // everything over USB and the network goes in the connection log (not the virtual laser)
    let link: Box<dyn Link> = if kind == "virtual" { link } else { Box::new(link::Logged::new(link)) };
    let (tx, rx) = channel();
    // xTool over USB: one line at a time and stop if the machine goes quiet
    let xtool = machine.controller == pilight_core::machine::Controller::Xtool;
    let flow = if kind == "serial" && xtool { session::Flow::careful() } else { session::Flow::grbl() };
    start_session(state, tx, move || session::run_grbl(app, link, machine, rx, flow));
    Ok(())
}
