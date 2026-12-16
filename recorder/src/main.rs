//! PiLight Recorder: a small app of its own that records what a laser app (LightBurn, xTool Studio…) and a laser say
//! to each other while the user follows a short checklist, then saves it or sends it to PiLight's developer. For
//! people whose laser doesn't work right with PiLight yet; they don't need PiLight, Wireshark or a driver.
//!
//! The recording itself is `laserlink::recorder`, the same one PiLight's laser test uses. It never moves or fires the
//! laser: the user does that, in their own app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;

use laserlink::recorder::{self, Way};
use laserlink::{net, probe, usbscan};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

type R<T> = Result<T, String>;

const RELAY_URL: &str = "https://pilight-reports.pilight-report-relay.workers.dev/report";

/// How a laser can be recorded. `kind`: "serial", "grbl", "ruida", "xtool", "network" (anything else on the network)
/// or "usb" (a galvo card on raw USB: not yet). On Windows only the bridge ("serial", "grbl", "ruida") works so far.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct Laser {
    kind: String,
    /// what it says it is
    name: String,
    /// USB port, or IP address (with :port when it isn't the usual one)
    address: String,
    #[serde(default)]
    baud: u32,
}

fn folder(app: &AppHandle) -> R<PathBuf> {
    let d = app.path().app_data_dir().map_err(|e| e.to_string())?.join("recordings");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

async fn apart<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> R<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// Ruidas among these addresses: each is asked "are you there?". Nothing moves.
fn ruidas(hosts: &[std::net::Ipv4Addr]) -> Vec<(String, String)> {
    use pilight_core::ruida;
    let Ok(sock) = std::net::UdpSocket::bind(("0.0.0.0", ruida::UDP_FROM_LASER)) else { return Vec::new() };
    let _ = sock.set_read_timeout(Some(std::time::Duration::from_millis(100)));
    let p = ruida::udp_packet(&[ruida::ENQ], ruida::MAGICS[0]);
    for h in hosts {
        let _ = sock.send_to(&p, (*h, ruida::UDP_TO_LASER));
    }
    let (began, mut seen, mut b) = (std::time::Instant::now(), Vec::new(), [0u8; 64]);
    while began.elapsed().as_millis() < 1500 {
        if let Ok((1, from)) = sock.recv_from(&mut b) {
            let ip = from.ip().to_string();
            if ruida::key_from_ack(b[0]).is_some() && !seen.contains(&ip) {
                seen.push(ip);
            }
        }
    }
    seen.into_iter().map(|ip| (ip, "Ruida controller".to_string())).collect()
}

/// The lasers plugged in or on the network.
#[tauri::command]
async fn find() -> R<Vec<Laser>> {
    if recorder::status().recording {
        return Err("A recording is running.".into());
    }
    apart(|| {
        let nets = std::thread::spawn(|| net::scan(&|_| Some("Aliencell".into()), &ruidas));
        let mut out: Vec<Laser> = probe::find()
            .into_iter()
            .map(|f| {
                let name = if f.firmware.is_empty() { f.desc.clone() } else { format!("{} {}", f.desc, f.firmware).trim().to_string() };
                Laser { kind: "serial".into(), name, address: f.port, baud: f.baud }
            })
            .collect();
        out.extend(nets.join().unwrap_or_default().into_iter().map(|n| {
            let kind = match n.conn_kind.as_str() {
                "tcp" => "grbl",
                "ruida" => "ruida",
                k if k.starts_with("xtool") => "xtool",
                _ => "network",
            };
            let name = match (kind, n.model.as_str()) {
                ("xtool", "") => "xTool".to_string(),
                ("xtool", m) if !m.to_lowercase().contains("xtool") => format!("xTool {m}"),
                (_, m) => m.to_string(),
            };
            // an xTool on its USB cable is a network adapter of its own
            let address = if n.usb { net::usb_xtool().unwrap_or(n.address) } else { n.address };
            Laser { kind: kind.into(), name, address, baud: 0 }
        }));
        out.extend(usbscan::find().into_iter().map(|u| Laser { kind: "usb".into(), name: u.name.into(), address: String::new(), baud: 0 }));
        out
    })
    .await
}

/// Start recording. `listen`: leave the app alone and listen to the network instead (asks for the password).
#[tauri::command]
async fn start(app: AppHandle, laser: Laser, listen: bool) -> R<recorder::Status> {
    let dir = folder(&app)?;
    apart(move || {
        recorder::clear();
        let (host, port) = match laser.address.rsplit_once(':') {
            Some((h, p)) => (h.to_string(), Some(p.parse::<u16>().map_err(|_| format!("{p} isn't a port number."))?)),
            None => (laser.address.clone(), None),
        };
        let (host, ports, way) = match laser.kind.as_str() {
            "serial" => (laser.address.clone(), vec![], Way::Serial),
            // the screens don't offer these on Windows (`cant` in ui/app.js)
            "xtool" | "network" if cfg!(windows) => return Err("This laser can't be recorded on Windows yet. Use PiLight Recorder on a Mac.".into()),
            "grbl" | "ruida" if cfg!(windows) && listen => return Err("Recording this way only works on a Mac.".into()),
            "xtool" => (host, vec![], Way::Redirect),
            "grbl" if !listen => (host, vec![port.unwrap_or(23)], Way::Point),
            "ruida" if !listen => (host, vec![], Way::Ruida),
            "usb" => return Err("PiLight Recorder can't record this kind of laser on USB yet.".into()),
            _ => (host, vec![], Way::Listen),
        };
        recorder::start(&dir, &host, &ports, way, if laser.baud == 0 { 115200 } else { laser.baud })?;
        Ok(recorder::status())
    })
    .await?
}

#[tauri::command]
fn status() -> recorder::Status {
    recorder::status()
}

#[tauri::command]
fn mark(step: String) {
    recorder::mark(&step);
}

/// Stop; what was recorded, as text.
#[tauri::command]
async fn stop() -> R<String> {
    apart(|| recorder::stop().map(|_| recorder::last_text())).await?
}

/// Stop and forget it.
#[tauri::command]
async fn cancel() -> R<()> {
    apart(|| {
        let _ = recorder::stop();
        recorder::clear();
    })
    .await
}

fn full(app: &AppHandle, report: Value) -> Value {
    let mut r = report;
    r["kind"] = json!("laser-test");
    r["recorded"] = json!(true);
    r["pilight"] = json!(format!("Recorder {}", app.package_info().version));
    r["computer"] = json!(laserlink::os_version());
    r
}

/// Save the recording where the user chooses; false if they changed their mind.
#[tauri::command]
async fn save(app: AppHandle, report: Value) -> R<bool> {
    use tauri_plugin_dialog::DialogExt;
    apart(move || {
        let rec = recorder::last().ok_or("There's no recording yet.")?;
        let Some(to) = app.dialog().file().set_file_name("PiLight recording.zip").add_filter("Recording", &["zip"]).blocking_save_file() else { return Ok(false) };
        let to = to.into_path().map_err(|e| e.to_string())?;
        let about = serde_json::to_vec_pretty(&full(&app, report)).unwrap_or_default();
        let text = recorder::last_text();
        let zip = pilight_core::xtool_v2::zip_of(&[("report.json", &about), ("recording.txt", text.as_bytes()), ("recording.zip", &rec)], true);
        std::fs::write(&to, zip).map_err(|e| format!("Couldn't save it: {e}"))?;
        Ok(true)
    })
    .await?
}

/// Send it to PiLight's report service; the number and address of the public issue it opened.
#[tauri::command]
async fn send(app: AppHandle, report: Value) -> R<Value> {
    apart(move || {
        use base64::Engine;
        let rec = recorder::to_send().ok_or("There's no recording yet.")?;
        if rec.len() > recorder::MOST_SENT {
            return Err(format!("This recording is too big to send ({} MB). Save it as a file instead, and attach it to an issue.", rec.len() / 1_048_576));
        }
        // the log goes along as text; a long one is in the recording in full
        let mut log = recorder::last_text();
        if log.len() > 500_000 {
            let cut = (0..=500_000).rev().find(|&i| log.is_char_boundary(i)).unwrap_or(0);
            log.truncate(cut);
            log.push_str("\n(cut short: the rest is in the recording)\n");
        }
        let body = json!({ "report": full(&app, report), "log": log, "recording": base64::engine::general_purpose::STANDARD.encode(rec) });
        let url = std::env::var("PILIGHT_RELAY").ok().filter(|u| !u.is_empty()).unwrap_or_else(|| RELAY_URL.into());
        match ureq::post(&url).set("x-pilight", &app.package_info().version.to_string()).timeout(std::time::Duration::from_secs(120)).send_json(body) {
            Ok(r) => r.into_json::<Value>().map_err(|e| format!("The answer wasn't readable: {e}")),
            Err(ureq::Error::Status(code, r)) => {
                let why = r.into_json::<Value>().ok().and_then(|v| v["error"].as_str().map(str::to_string));
                Err(why.unwrap_or_else(|| format!("It wasn't accepted (error {code}).")))
            }
            Err(_) => Err("Couldn't reach PiLight's report service. Check the internet connection, or save it as a file instead.".into()),
        }
    })
    .await?
}

/// Show the issue in the browser.
#[tauri::command]
fn show(url: String) -> R<()> {
    if !url.starts_with("https://github.com/stevemakeseverything/") {
        return Err("That isn't PiLight's page.".into());
    }
    let (cmd, args): (&str, Vec<&str>) = if cfg!(target_os = "macos") {
        ("open", vec![&url])
    } else if cfg!(windows) {
        ("explorer", vec![&url])
    } else {
        ("xdg-open", vec![&url])
    };
    std::process::Command::new(cmd).args(args).spawn().map(|_| ()).map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // what a crash left behind isn't blanked: gone
            if let Ok(files) = folder(app.handle()).and_then(|d| std::fs::read_dir(d).map_err(|e| e.to_string())) {
                for f in files.flatten() {
                    let _ = std::fs::remove_file(f.path());
                }
            }
            Ok(())
        })
        .on_window_event(|_, e| {
            if let tauri::WindowEvent::Destroyed = e {
                let _ = recorder::stop();
                recorder::clear();
            }
        })
        .invoke_handler(tauri::generate_handler![find, start, status, mark, stop, cancel, save, send, show])
        .run(tauri::generate_context!())
        .expect("couldn't start PiLight Recorder");
}
