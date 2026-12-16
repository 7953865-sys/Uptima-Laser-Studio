//! A recording as text: what the app and the laser said, step by step, so it can be read without Wireshark.

use base64::Engine;
use serde_json::Value;

/// Steps in a recording start with this (an "info" line's message).
pub const STEP: &str = "STEP ";

/// Lines shown of one step, from its start and its end; the rest is counted (all of it is in recording.jsonl).
const HEAD: usize = 150;
const TAIL: usize = 60;

#[derive(Default)]
struct Step {
    title: String,
    lines: Vec<String>,
    to: usize,
    from: usize,
}

/// `jsonl`: a finished recording, with its private values already blanked.
pub fn readable(jsonl: &str) -> String {
    let b64 = base64::engine::general_purpose::STANDARD;
    let mut steps = vec![Step { title: "Before the first step".into(), ..Default::default() }];
    // text still waiting for the end of its line, for each connection and direction
    let mut open: std::collections::BTreeMap<(u64, bool), (f64, String)> = Default::default();
    let mut state = String::new();
    let mut last = (String::new(), 0usize);
    // newer xTools: WebSocket connections, and the keep-alives whose answers aren't worth a line
    let mut sockets: std::collections::BTreeSet<u64> = Default::default();
    let mut beats: std::collections::BTreeSet<(u64, bool)> = Default::default();
    let mut pings: std::collections::BTreeSet<(u64, u64)> = Default::default();
    for v in jsonl.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
        let (t, conn) = (v["t"].as_f64().unwrap_or(0.0), v["conn"].as_u64().unwrap_or(0));
        if let Some(m) = v["msg"].as_str() {
            for ((c, to), (t, s)) in std::mem::take(&mut open) {
                push(steps.last_mut().unwrap(), &mut last, t, c, if to { "→" } else { "←" }, &s);
            }
            match m.strip_prefix(STEP) {
                Some(title) => {
                    flush(steps.last_mut().unwrap(), &mut last);
                    steps.push(Step { title: title.into(), ..Default::default() });
                }
                None => push(steps.last_mut().unwrap(), &mut last, t, conn, "·", m),
            }
            continue;
        }
        let to = v["dir"] == "c2m";
        let Some(data) = v["b64"].as_str().and_then(|d| b64.decode(d).ok()) else { continue };
        let step = steps.last_mut().unwrap();
        *(if to { &mut step.to } else { &mut step.from }) += data.len();
        let arrow = if to { "→" } else { "←" };
        let text = data.iter().all(|&b| (32..127).contains(&b) || matches!(b, b'\r' | b'\n' | b'\t'));
        if to && data.starts_with(b"GET /websocket") {
            sockets.insert(conn);
        }
        if text && sockets.contains(&conn) {
            // the rest of a web request or its answer says nothing about the laser
            let first = String::from_utf8_lossy(&data);
            push(step, &mut last, t, conn, arrow, first.lines().next().unwrap_or(""));
            continue;
        }
        if !text && sockets.contains(&conn) {
            let found = messages(&data);
            for m in &found {
                if let Some(s) = message(m, conn, &mut pings) {
                    push(step, &mut last, t, conn, arrow, &s);
                }
            }
            if !found.is_empty() {
                continue;
            }
            // the file connection's keep-alive: the first is enough
            if data.ends_with(&[0x01, 0x21, 0xc1, 0x81, 0x06, 0x15, 0x02]) || (data.len() < 16 && data.windows(3).any(|w| w == [0, 1, 0xa1])) {
                if beats.insert((conn, to)) {
                    push(step, &mut last, t, conn, arrow, "keep-alive (later ones left out)");
                }
                continue;
            }
            if data.len() > 64 {
                push(step, &mut last, t, conn, arrow, "a piece of a file or picture");
                continue;
            }
        }
        if !text {
            // GRBL's one-byte commands sit among its text: named, so a Stop or an override is easy to see
            if to && data.len() <= 3 {
                for b in &data {
                    if *b != b'?' {
                        push(step, &mut last, t, conn, arrow, &real_time(*b));
                    }
                }
                continue;
            }
            let hex: Vec<String> = data.iter().take(48).map(|b| format!("{b:02x}")).collect();
            let show: String = data.iter().take(48).map(|&b| if (32..127).contains(&b) { b as char } else { '.' }).collect();
            push(step, &mut last, t, conn, arrow, &format!("{} bytes: {}{}  {show}", data.len(), hex.join(" "), if data.len() > 48 { " …" } else { "" }));
            continue;
        }
        let entry = open.entry((conn, to)).or_insert((t, String::new()));
        for c in String::from_utf8_lossy(&data).chars() {
            match c {
                // asking how it's going, many times a second: only a changed answer is worth a line
                '?' if to && entry.1.is_empty() => {}
                '!' | '~' if to && entry.1.is_empty() => push(step, &mut last, t, conn, arrow, &real_time(c as u8)),
                '\r' | '\n' => {
                    let s = std::mem::take(&mut entry.1);
                    if let Some(st) = s.strip_prefix('<').filter(|_| !to) {
                        let now = st.split(['|', ',', '>']).next().unwrap_or("").to_string();
                        if now != state {
                            push(step, &mut last, entry.0, conn, arrow, &s);
                            state = now;
                        }
                    } else if !s.trim().is_empty() {
                        push(step, &mut last, entry.0, conn, arrow, &s);
                    }
                }
                c => {
                    if entry.1.is_empty() {
                        entry.0 = t;
                    }
                    entry.1.push(c);
                }
            }
        }
    }
    for ((c, to), (t, s)) in open {
        push(steps.last_mut().unwrap(), &mut last, t, c, if to { "→" } else { "←" }, &s);
    }
    flush(steps.last_mut().unwrap(), &mut last);
    let mut out = String::from(
        "What the app and the laser said to each other, step by step.\n→ to the laser   ← from the laser   · a note from the recorder\n\
         Status questions, and answers that only say the same state again, are left out. Everything is in recording.jsonl.\n",
    );
    for s in steps.iter().filter(|s| s.title != "Before the first step" || !s.lines.is_empty()) {
        out.push_str(&format!("\n=== {} ===\n{} bytes to the laser, {} back\n", s.title, s.to, s.from));
        let n = s.lines.len();
        for (i, l) in s.lines.iter().enumerate() {
            if n > HEAD + TAIL && i == HEAD {
                out.push_str(&format!("          … {} more lines …\n", n - HEAD - TAIL));
            }
            if n <= HEAD + TAIL || i < HEAD || i >= n - TAIL {
                out.push_str(l);
                out.push('\n');
            }
        }
    }
    out
}

fn push(step: &mut Step, last: &mut (String, usize), t: f64, conn: u64, dir: &str, text: &str) {
    let text = text.trim_end();
    if text.is_empty() {
        return;
    }
    let cut: String = text.chars().take(400).collect();
    let what = format!("#{conn} {dir} {cut}{}", if cut.len() < text.len() { " …" } else { "" });
    if what == last.0 {
        last.1 += 1;
        return;
    }
    flush(step, last);
    step.lines.push(format!("{t:9.3} {what}"));
    last.0 = what;
}

fn flush(step: &mut Step, last: &mut (String, usize)) {
    if last.1 > 0 {
        step.lines.push(format!("          (again, {} more time{})", last.1, if last.1 == 1 { "" } else { "s" }));
    }
    *last = Default::default();
}

/// The JSON messages inside xTool's binary packets.
fn messages(data: &[u8]) -> Vec<Value> {
    let (mut out, mut i) = (Vec::new(), 0);
    while let Some(p) = data[i..].iter().position(|&b| b == b'{') {
        i += p;
        let mut s = serde_json::Deserializer::from_slice(&data[i..]).into_iter::<Value>();
        match s.next() {
            Some(Ok(v)) if v.as_object().is_some_and(|o| !o.is_empty()) => {
                i += s.byte_offset().max(1);
                out.push(v);
            }
            _ => i += 1,
        }
    }
    out
}

/// One xTool message as a line: what's asked and its values. None for a keep-alive and its answer.
fn message(v: &Value, conn: u64, pings: &mut std::collections::BTreeSet<(u64, u64)>) -> Option<String> {
    let id = v["transactionId"].as_u64().unwrap_or(0);
    let part = |k: &str| match &v[k] {
        Value::Null => String::new(),
        Value::Object(o) if o.is_empty() => String::new(),
        x => format!("  {k} {x}"),
    };
    let Some(url) = v["url"].as_str() else {
        if pings.remove(&(conn, id)) {
            return None;
        }
        return Some(format!("answer {id}: code {}{}{}", v["code"], part("data"), part("params")));
    };
    if url == "/v1/user/ping" {
        pings.insert((conn, id));
        return None;
    }
    let n = if v["method"] == "NOTIFY" { String::new() } else { format!(" ({id})") };
    Some(format!("{} {url}{n}{}{}", v["method"].as_str().unwrap_or(""), part("params"), part("data")))
}

/// GRBL's one-byte commands, by name.
fn real_time(b: u8) -> String {
    match b {
        b'!' => "! (pause)".into(),
        b'~' => "~ (resume)".into(),
        0x18 => "0x18 (reset: stops the job)".into(),
        0x84 => "0x84 (door)".into(),
        0x85 => "0x85 (stop jogging)".into(),
        _ => format!("0x{b:02x}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(t: f64, dir: &str, data: &[u8]) -> String {
        serde_json::json!({ "t": t, "conn": 1, "port": 23, "dir": dir, "b64": base64::engine::general_purpose::STANDARD.encode(data) }).to_string()
    }
    fn step(t: f64, s: &str) -> String {
        serde_json::json!({ "t": t, "conn": 0, "dir": "info", "msg": format!("{STEP}{s}") }).to_string()
    }

    #[test]
    fn steps_read_like_a_conversation() {
        let text = readable(&[
            step(0.0, "Connect"),
            said(0.1, "c2m", b"$"),
            said(0.2, "c2m", b"I\n?"),
            said(0.3, "m2c", b"[VER:1.1h:]\r\nok\r\n<Idle|MPos:0,0>\r\n"),
            step(1.0, "Pause"),
            said(1.1, "m2c", b"<Run|MPos:1,0>\r\n<Run|MPos:2,0>\r\n"),
            said(1.2, "c2m", b"!"),
            said(1.3, "m2c", b"<Hold:0|MPos:2,0>\r\nok\r\nok\r\nok\r\n"),
            said(1.4, "c2m", &[0x18]),
            said(1.5, "c2m", &[0xd9, 0x00, 1, 2, 3]),
        ].join("\n"));
        let (connect, pause) = text.split_once("=== Pause ===").unwrap();
        assert!(connect.contains("→ $I\n") && connect.contains("← [VER:1.1h:]") && connect.contains("<Idle"), "{text}");
        assert!(pause.contains("! (pause)") && pause.contains("reset") && pause.contains("5 bytes: d9 00 01 02 03"), "{text}");
        assert_eq!(pause.matches("<Run").count(), 1, "{text}");
        assert!(pause.contains("← ok\n          (again, 2 more times)"), "{text}");
    }

    #[test]
    fn an_xtools_messages_are_read_and_its_pings_left_out() {
        let packet = |json: &str| [&[0x82, 0x7e, 0, 0xd2, 0xba, 0xbe][..], json.as_bytes()].concat();
        let text = readable(&[
            step(0.0, "Run"),
            said(0.1, "c2m", b"GET /websocket?id=1&function=instruction HTTP/1.1\r\n\r\n"),
            said(0.2, "c2m", &packet(r#"{"method":"GET","url":"/v1/user/ping","transactionId":7}"#)),
            said(0.3, "m2c", &packet(r#"{"code":0,"data":{},"transactionId":7}"#)),
            // two in one go
            said(0.4, "c2m", &[packet(r#"{"method":"PUT","url":"/v1/a","params":{"x":1},"data":{},"transactionId":8}"#), packet(r#"{"method":"GET","url":"/v1/b","transactionId":9}"#)].concat()),
            said(0.5, "m2c", &packet(r#"{"method":"NOTIFY","url":"/work/status","data":{"type":"WORK_STARTED"}}"#)),
            said(0.6, "m2c", &[0xffu8; 500]),
        ].join("\n"));
        assert!(!text.contains("ping") && !text.contains("answer 7") && !text.contains("ba be"), "{text}");
        assert!(text.contains("→ PUT /v1/a (8)  params {\"x\":1}\n") && text.contains("→ GET /v1/b (9)"), "{text}");
        assert!(text.contains("← NOTIFY /work/status  data {\"type\":\"WORK_STARTED\"}") && text.contains("a piece of a file"), "{text}");
    }

    #[test]
    fn a_long_job_is_shortened() {
        let mut v = vec![step(0.0, "Run")];
        v.extend((0..1000).map(|i| said(i as f64, "c2m", format!("G1X{i}\n").as_bytes())));
        let text = readable(&v.join("\n"));
        assert!(text.contains("… 790 more lines …") && text.contains("G1X0\n") && text.contains("G1X999"), "{text}");
    }
}
