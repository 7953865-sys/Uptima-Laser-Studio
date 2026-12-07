//! Connection log: everything PiLight says to a laser and hears back, written to a file in the app data
//! folder (`logs/`), so someone testing a laser can send it in (Help → Test My Laser…, `LaserTestWizard.tsx`).
//! Pairing tokens, serial numbers and Wi-Fi details are blanked out before anything is written.
//! A new log starts with each Connect or Test link, one per laser connection, named with the laser (two lasers at once
//! keep separate logs); a laser test keeps one log throughout; the last `KEEP` are kept.

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

use pilight_core::Machine;
use serde_json::Value;
use tauri::{AppHandle, Manager};

const KEEP: usize = 10;
/// A log stops growing here (a long job over USB would otherwise fill it with G-code).
const MAX_BYTES: u64 = 8 * 1024 * 1024;

struct Log {
    file: File,
    path: PathBuf,
    /// a laser test session: Connect and Test link add to this log instead of starting new ones (until it ends)
    session: bool,
    started: Instant,
    bytes: u64,
    last: String,
    repeats: u32,
    full: bool,
}

/// One log per laser connection (laser tabs: two lasers at once each get their own), by connection number;
/// 0 is what isn't a connection (Test link). A laser test's log gets everything while it runs.
struct Logs {
    test: Option<Log>,
    by: HashMap<u64, Log>,
    /// the connection whose log began last (where lines from no connection go)
    latest: u64,
}

static LOGS: LazyLock<Mutex<Logs>> = LazyLock::new(|| Mutex::new(Logs { test: None, by: HashMap::new(), latest: 0 }));

pub fn logs_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("logs"))
}

/// Begin a new log for connection `id` (a Connect, or a Test link as 0), headed with PiLight's version, the
/// computer and the laser. During a laser test session it's a heading in the session's log instead.
pub fn start(app: &AppHandle, id: u64, what: &str, machine: &Machine, kind: &str, address: &str) {
    if LOGS.lock().unwrap().test.as_ref().is_some_and(|l| l.session) {
        line_for(id, "·", &format!("--- {what}: {kind} {address} ---"));
        return;
    }
    if let Some(log) = open(app, what, machine, kind, address, false) {
        let mut g = LOGS.lock().unwrap();
        g.by.insert(id, log);
        g.latest = id;
    }
}

/// Connection `id` has ended: its log is complete.
pub fn finish(id: u64) {
    if id != 0 {
        LOGS.lock().unwrap().by.remove(&id);
    }
}

/// Laser test: one log for the whole session, until `end_session`.
pub fn begin_session(app: &AppHandle, machine: &Machine, kind: &str, address: &str) {
    let log = open(app, "Laser test", machine, kind, address, true);
    LOGS.lock().unwrap().test = log;
}

/// The laser test is over: connections log on their own again (lines of one that has no log yet still go here).
pub fn end_session() {
    if let Some(l) = LOGS.lock().unwrap().test.as_mut() {
        l.session = false;
    }
}

/// The laser test's log (or, with no test, the newest connection's).
pub fn current_path() -> Option<PathBuf> {
    let g = LOGS.lock().unwrap();
    g.test.as_ref().or_else(|| g.by.get(&g.latest)).map(|l| l.path.clone())
}

/// A laser's name as part of a file name
fn file_part(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_alphanumeric() { c } else { '-' }).collect();
    let s = s.split('-').filter(|w| !w.is_empty()).collect::<Vec<_>>().join("-");
    s.chars().take(40).collect()
}

fn open(app: &AppHandle, what: &str, machine: &Machine, kind: &str, address: &str, session: bool) -> Option<Log> {
    let dir = logs_dir(app)?;
    let _ = std::fs::create_dir_all(&dir);
    prune(&dir);
    let stamp = chrono_stamp();
    let laser = file_part(&machine.name);
    // two lasers connecting in the same second each get their own file
    let mut path = dir.join(format!("connection-{stamp}-{laser}.log"));
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("connection-{stamp}-{laser}-{n}.log"));
        n += 1;
    }
    let mut file = File::create(&path).ok()?;
    let mut m = serde_json::to_value(machine).unwrap_or(Value::Null);
    redact_json(&mut m);
    let head = format!(
        "PiLight {} connection log\nStarted: {stamp}\nWhat: {what}\nComputer: {}\nConnection: {kind} {}\nLaser: {}\nSettings: {}\n\n",
        app.package_info().version,
        crate::os_version(),
        redact_text(address),
        machine.name,
        serde_json::to_string(&m).unwrap_or_default(),
    );
    let _ = file.write_all(head.as_bytes());
    Some(Log { file, path, session, started: Instant::now(), bytes: head.len() as u64, last: String::new(), repeats: 0, full: false })
}

/// Add one line to the log of the connection this thread works for (`session::THIS_SESSION`): `dir` is "→" (to
/// the laser), "←" (from it), "·" (PiLight's own note) or a console level.
pub fn line(dir: &str, text: &str) {
    line_for(crate::session::THIS_SESSION.with(|g| g.get()), dir, text);
}

/// Add one line to connection `id`'s log.
pub fn line_for(id: u64, dir: &str, text: &str) {
    let mut g = LOGS.lock().unwrap();
    let g = &mut *g;
    // a running laser test takes everything; else the connection's own log; what isn't a connection's goes to the
    // newest one; a connection without a log (connected during a test that has ended) to the test's
    let log = match &mut g.test {
        Some(t) if t.session => Some(t),
        test => {
            let k = if id == 0 { g.latest } else { id };
            match g.by.get_mut(&k) {
                Some(l) => Some(l),
                None => test.as_mut(),
            }
        }
    };
    let Some(log) = log else { return };
    write_line(log, dir, text);
}

fn write_line(log: &mut Log, dir: &str, text: &str) {
    if log.full {
        return;
    }
    let text = redact_text(text);
    let key = format!("{dir} {text}");
    // the same line again (keep-alive pings, status polls) is counted, not repeated
    if key == log.last {
        log.repeats += 1;
        return;
    }
    let mut out = String::new();
    if log.repeats > 0 {
        out.push_str(&format!("           (the line above {} more time{})\n", log.repeats, if log.repeats == 1 { "" } else { "s" }));
    }
    let t = log.started.elapsed().as_secs_f64();
    out.push_str(&format!("{t:9.3}  {key}\n"));
    log.last = key;
    log.repeats = 0;
    log.bytes += out.len() as u64;
    if log.bytes > MAX_BYTES {
        out.push_str("--- log full: later traffic isn't recorded ---\n");
        log.full = true;
    }
    let _ = log.file.write_all(out.as_bytes());
}

/// Laser test report: `report.json` (steps, answers, contact; private details are the sender's own) plus
/// the session's log. Returns the zip's bytes, for saving or sending.
pub fn test_report(app: &AppHandle, report: &Value) -> Result<Vec<u8>, String> {
    line("·", "report saved");
    let (r, body) = report_and_log(app, report)?;
    let json = serde_json::to_vec_pretty(&r).unwrap_or_default();
    let rec = crate::recorder::last();
    let mut files: Vec<(&str, &[u8])> = vec![("report.json", &json), ("laser-test.log", &body)];
    if let Some(r) = &rec {
        files.push(("maker-app-recording.zip", r));
    }
    // the manufacturer's last job, fetched back from the laser (private values already blanked)
    let job = crate::maker_job::last();
    let job_name = job.as_ref().map(|(n, _)| format!("maker-app-job.{}", n.rsplit('.').next().unwrap_or("bin")));
    if let (Some((_, b)), Some(n)) = (&job, &job_name) {
        files.push((n.as_str(), b));
    }
    Ok(pilight_core::xtool_v2::zip_of(&files, true))
}

/// Where Send report posts a laser test: the relay in `relay/` (a Cloudflare Worker that files it on GitHub).
/// Empty until the relay is set up; `PILIGHT_RELAY` overrides it (for trying a test relay).
pub const RELAY_URL: &str = "https://pilight-reports.pilight-report-relay.workers.dev/report";

pub fn relay_url() -> String {
    std::env::var("PILIGHT_RELAY").ok().filter(|u| !u.is_empty()).unwrap_or_else(|| RELAY_URL.to_string())
}

/// The report with PiLight's version and the computer added, and the session's log (already blanked).
fn report_and_log(app: &AppHandle, report: &Value) -> Result<(Value, Vec<u8>), String> {
    let log = current_path().ok_or("There's no test log yet.")?;
    let mut r = report.clone();
    r["pilight"] = Value::String(app.package_info().version.to_string());
    r["computer"] = Value::String(crate::os_version());
    Ok((r, std::fs::read(&log).map_err(|e| e.to_string())?))
}

/// Send the laser test to the relay; returns the public issue's address.
pub fn send_test_report(app: &AppHandle, report: &Value) -> Result<String, String> {
    let url = relay_url();
    if url.is_empty() {
        return Err("Sending isn't set up in this copy of PiLight yet.".into());
    }
    line("·", "sending the report");
    let (r, log) = report_and_log(app, report)?;
    let mut body = serde_json::json!({ "report": r, "log": String::from_utf8_lossy(&log) });
    // the manufacturer's app, recorded with private values blanked (a zip, sent as base64)
    if let Some(rec) = crate::recorder::last() {
        use base64::Engine;
        body["recording"] = Value::String(base64::engine::general_purpose::STANDARD.encode(rec));
    }
    if let Some((_, job)) = crate::maker_job::last() {
        use base64::Engine;
        body["job"] = Value::String(base64::engine::general_purpose::STANDARD.encode(job));
    }
    let resp = ureq::post(&url)
        .set("x-pilight", &app.package_info().version.to_string())
        .timeout(std::time::Duration::from_secs(120))
        .send_json(body);
    let v: Value = match resp {
        Ok(r) => r.into_json().map_err(|e| format!("The relay's answer wasn't readable: {e}"))?,
        // the relay says what went wrong in its JSON
        Err(ureq::Error::Status(code, r)) => {
            let why = r.into_json::<Value>().ok().and_then(|v| v["error"].as_str().map(str::to_string)).unwrap_or_default();
            return Err(if why.is_empty() { format!("The report wasn't accepted (error {code}).") } else { why });
        }
        Err(e) => return Err(format!("Couldn't reach PiLight's report service: {e}. Check the internet connection, or save the report instead.")),
    };
    let issue = v["issue"].as_str().ok_or("The relay didn't say where the report went.")?.to_string();
    line("·", &format!("report sent: {issue}"));
    Ok(issue)
}

/// Share This Laser: send a configured laser's settings to PiLight's report service, which keeps the
/// settings private (PiLight-reports) and opens a public "New laser" issue with only the maker, model
/// and type. The email, if given, stays private. Returns the public issue's address.
pub fn send_laser_share(app: &AppHandle, report: &Value) -> Result<String, String> {
    send_kind(app, report, "laser-profile", "The laser wasn't accepted")
}

/// "This laser works": an unverified catalog laser confirmed by its owner. The maker, model, kind, controller and
/// connection kind are sent (plus PiLight's version and the system); the relay adds it to one public "Works: Maker
/// Model" issue per model. The owner's comments and email, if they gave any, go only into a private issue.
/// Returns the public issue's address.
pub fn send_works_report(app: &AppHandle, report: &Value) -> Result<String, String> {
    let mut r = serde_json::json!({});
    for k in ["maker", "model", "kind", "controller", "connection", "link", "comment", "contact"] {
        if let Some(v) = report.get(k).filter(|v| v.is_string()) {
            r[k] = v.clone();
        }
    }
    send_kind(app, &r, "laser-works", "The report wasn't accepted")
}

/// Help ▸ Send Feedback: a message, an optional email and the laser's name, plus PiLight's version and the system.
/// The relay files it only in the private repo.
pub fn send_feedback(app: &AppHandle, report: &Value) -> Result<String, String> {
    let mut r = serde_json::json!({});
    for k in ["message", "contact", "laser"] {
        if let Some(v) = report.get(k).filter(|v| v.is_string()) {
            r[k] = v.clone();
        }
    }
    send_kind(app, &r, "feedback", "The feedback wasn't accepted")
}

/// Post one report of a kind to PiLight's report service; returns the issue's address.
fn send_kind(app: &AppHandle, report: &Value, kind: &str, refused: &str) -> Result<String, String> {
    let url = relay_url();
    if url.is_empty() {
        return Err("Sending isn't set up in this copy of PiLight yet.".into());
    }
    let mut r = report.clone();
    r["kind"] = Value::String(kind.into());
    r["pilight"] = Value::String(app.package_info().version.to_string());
    r["computer"] = Value::String(crate::os_version());
    let resp = ureq::post(&url)
        .set("x-pilight", &app.package_info().version.to_string())
        .timeout(std::time::Duration::from_secs(60))
        .send_json(serde_json::json!({ "report": r }));
    let v: Value = match resp {
        Ok(r) => r.into_json().map_err(|e| format!("The service's answer wasn't readable: {e}"))?,
        Err(ureq::Error::Status(code, r)) => {
            let why = r.into_json::<Value>().ok().and_then(|v| v["error"].as_str().map(str::to_string)).unwrap_or_default();
            return Err(if why.is_empty() { format!("{refused} (error {code}).") } else { why });
        }
        Err(e) => return Err(format!("Couldn't reach PiLight's report service: {e}. Check the internet connection, or save it as a file instead.")),
    };
    v["issue"].as_str().map(str::to_string).ok_or_else(|| "The service didn't say where it went.".to_string())
}

fn list_logs(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|r| r.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "log")).collect())
        .unwrap_or_default();
    v.sort();
    v.reverse();
    v
}

fn prune(dir: &Path) {
    for old in list_logs(dir).into_iter().skip(KEEP - 1) {
        let _ = std::fs::remove_file(old);
    }
}

/// Local date and time as `2026-12-02_14-05-09` (sorts by time; no extra crate).
/// A UTC time stamp for file names.
pub fn stamp() -> String {
    chrono_stamp()
}

fn chrono_stamp() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    // UTC: good enough to order logs and match them to a report
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    let (y, mo, d) = civil(days);
    format!("{y:04}-{mo:02}-{d:02}_{:02}-{:02}-{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// Days since 1970-01-01 → (year, month, day) (Howard Hinnant's algorithm).
fn civil(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

// ------------------------------------------------------------------ redaction

/// Field names whose values are private: pairing and session tokens, passwords, serial numbers, Wi-Fi.
pub(crate) fn private_key(k: &str) -> bool {
    let k = k.to_ascii_lowercase();
    ["token", "secret", "password", "passwd", "pwd", "ssid", "serial", "signature", "cookie", "digest"].iter().any(|w| k.contains(w))
        || k.ends_with("_sn")
        || ["sn", "mac", "macaddr", "deviceid", "device_id", "uuid", "key", "userkey", "wifiname", "bssid", "authorization"].contains(&k.as_str())
}

fn redact_json(v: &mut Value) {
    match v {
        Value::Object(o) => {
            for (k, x) in o.iter_mut() {
                if private_key(k) && !x.is_null() && !x.is_object() && !x.is_array() {
                    *x = Value::String("(hidden)".into());
                } else {
                    redact_json(x);
                }
            }
        }
        Value::Array(a) => a.iter_mut().for_each(redact_json),
        _ => {}
    }
}

/// Blank private values in a log line: in any JSON it holds, in `name=value` pairs, and any long
/// letters-and-digits run (tokens look like that; G-code and laser replies don't).
pub fn redact_text(s: &str) -> String {
    let mut s = s.to_string();
    // the JSON part, if any: the first { or [ from which the rest parses
    let starts: Vec<usize> = s.match_indices(['{', '[']).map(|(i, _)| i).collect();
    for i in starts {
        if let Ok(mut v) = serde_json::from_str::<Value>(&s[i..]) {
            redact_json(&mut v);
            s = format!("{}{}", &s[..i], serde_json::to_string(&v).unwrap_or_default());
            break;
        }
    }
    // name=value in URLs
    let mut out = String::with_capacity(s.len());
    for (n, part) in s.split('&').enumerate() {
        if n > 0 {
            out.push('&');
        }
        match part.split_once('=') {
            Some((name, _)) if private_key(name.rsplit(['?', ' ', '/']).next().unwrap_or(name)) => {
                out.push_str(name);
                out.push_str("=(hidden)");
            }
            _ => out.push_str(part),
        }
    }
    hide_long_tokens(&out)
}

fn hide_long_tokens(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        let letters = run.chars().any(|c| c.is_ascii_alphabetic());
        let digits = run.chars().any(|c| c.is_ascii_digit());
        if run.len() >= 24 && letters && digits {
            out.push_str("(hidden)");
        } else {
            out.push_str(run);
        }
        run.clear();
    };
    for c in s.chars() {
        // not '/': paths like /v1/processing/upload/config are long but aren't secrets
        if c.is_ascii_alphanumeric() || matches!(c, '+' | '=' | '_' | '-') {
            run.push(c);
        } else {
            flush(&mut run, &mut out);
            out.push(c);
        }
    }
    flush(&mut run, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_names_carry_the_laser() {
        assert_eq!(file_part("Ortur Aufero 2 S2 10 W"), "Ortur-Aufero-2-S2-10-W");
        assert_eq!(file_part("ComMarker B4 (110 mm lens) 20 W"), "ComMarker-B4-110-mm-lens-20-W");
        assert_eq!(file_part("../x/y"), "x-y");
    }

    #[test]
    fn tokens_and_serials_are_hidden() {
        let t = redact_text(r#"[instruction] {"sessionToken":"abc","data":{"token":"x1","sn":"MXF2U123","mode":"P_IDLE"}}"#);
        assert!(!t.contains("abc") && !t.contains("x1\"") && !t.contains("MXF2U123"), "{t}");
        assert!(t.contains("P_IDLE"));
        assert_eq!(redact_text("GET http://1.2.3.4/cmd?token=abc&cmd=M5"), "GET http://1.2.3.4/cmd?token=(hidden)&cmd=M5");
        assert_eq!(redact_text("key 3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c ok"), "key (hidden) ok");
        let u = redact_text(r#"{"url":"/v1/processing/upload/config","authState":"TOKEN_AUTHORIZED"}"#);
        assert!(u.contains("/v1/processing/upload/config") && u.contains("TOKEN_AUTHORIZED"), "{u}");
    }

    #[test]
    fn gcode_and_grbl_replies_are_kept() {
        for s in ["G1X90Y94S10F1200", "<Idle|MPos:0.000,0.000,0.000|FS:0,0>", "ok", "$$", "[VER:1.1h.20190825:]"] {
            assert_eq!(redact_text(s), s);
        }
    }

    #[test]
    fn dates() {
        assert_eq!(civil(0), (1970, 1, 1));
        assert_eq!(civil(20788), (2026, 12, 1));
    }
}
