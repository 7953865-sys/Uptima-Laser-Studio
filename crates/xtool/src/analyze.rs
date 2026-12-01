//! Turn a capture log into a readable report: HTTP requests/responses,
//! WebSocket frames (unmasked), and any JSON found inside binary payloads.
//! Generic — it assumes nothing about xTool's message format.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use base64::Engine;
use serde_json::Value;

struct Stream {
    bytes: Vec<u8>,
    /// (offset, time) where each captured chunk began
    marks: Vec<(usize, f64)>,
}

impl Stream {
    fn time_at(&self, off: usize) -> f64 {
        self.marks.iter().take_while(|(o, _)| *o <= off).last().map(|m| m.1).unwrap_or(0.0)
    }
}

pub struct Event {
    pub t: f64,
    pub conn: u64,
    pub port: u16,
    pub dir: String,
    pub text: String,
}

fn printable(b: &[u8], max: usize) -> String {
    let s: String = b.iter().take(max).map(|&c| if (32..127).contains(&c) || c == b'\n' || c == b'\t' { c as char } else { '·' }).collect();
    if b.len() > max { format!("{s}… ({} bytes)", b.len()) } else { s }
}

fn hex(b: &[u8], max: usize) -> String {
    let s: Vec<String> = b.iter().take(max).map(|x| format!("{x:02x}")).collect();
    if b.len() > max { format!("{} … ({} bytes)", s.join(" "), b.len()) } else { s.join(" ") }
}

/// Find a JSON object embedded in bytes (e.g. after a binary header).
pub fn embedded_json(b: &[u8]) -> Option<(usize, Value)> {
    let start = b.iter().position(|&c| c == b'{' || c == b'[')?;
    for end in (start + 1..=b.len()).rev() {
        if matches!(b[end - 1], b'}' | b']') {
            if let Ok(v) = serde_json::from_slice::<Value>(&b[start..end]) {
                return Some((start, v));
            }
        }
    }
    None
}

fn describe_payload(p: &[u8], text: bool) -> String {
    if text {
        if let Ok(v) = serde_json::from_slice::<Value>(p) {
            return format!("JSON {}", v);
        }
        return format!("text \"{}\"", printable(p, 600));
    }
    match embedded_json(p) {
        Some((off, v)) => format!("binary {} bytes, header [{}] + JSON {}", p.len(), hex(&p[..off], 32), v),
        None => format!("binary {} bytes: {} | {}", p.len(), hex(p, 48), printable(p, 48)),
    }
}

/// Parse HTTP messages then (after an Upgrade) WebSocket frames.
fn parse_stream(s: &Stream, client_side: bool, out: &mut Vec<(f64, String)>) {
    let b = &s.bytes;
    let mut i = 0;
    let mut websocket = false;
    while i < b.len() {
        if !websocket {
            let Some(he) = b[i..].windows(4).position(|w| w == b"\r\n\r\n") else {
                out.push((s.time_at(i), format!("raw {}", describe_payload(&b[i..], false))));
                return;
            };
            let head = String::from_utf8_lossy(&b[i..i + he]).to_string();
            let first = head.lines().next().unwrap_or("").to_string();
            if !(first.starts_with("HTTP/") || first.contains(" HTTP/")) {
                out.push((s.time_at(i), format!("raw {}", describe_payload(&b[i..], false))));
                return;
            }
            let lower = head.to_ascii_lowercase();
            let len: usize = lower
                .lines()
                .find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse().unwrap_or(0)))
                .unwrap_or(0);
            let body_start = i + he + 4;
            let body_end = (body_start + len).min(b.len());
            let body = &b[body_start..body_end];
            let interesting: Vec<&str> = head
                .lines()
                .skip(1)
                .filter(|l| {
                    let l = l.to_ascii_lowercase();
                    ["content-type", "upgrade", "sec-websocket", "authorization", "cookie", "x-"].iter().any(|k| l.starts_with(k))
                })
                .collect();
            let mut msg = format!("HTTP {first}");
            if !interesting.is_empty() {
                msg.push_str(&format!("  [{}]", interesting.join("; ")));
            }
            if !body.is_empty() {
                msg.push_str(&format!("\n      body: {}", describe_payload(body, true)));
            }
            out.push((s.time_at(i), msg));
            if lower.contains("upgrade: websocket") && (first.contains(" 101 ") || client_side) {
                websocket = true;
            }
            i = body_end;
            if lower.contains("transfer-encoding: chunked") {
                // skip chunked bodies
                while i < b.len() {
                    let Some(e) = b[i..].windows(2).position(|w| w == b"\r\n") else { break };
                    let size = usize::from_str_radix(String::from_utf8_lossy(&b[i..i + e]).trim(), 16).unwrap_or(0);
                    i += e + 2 + size + 2;
                    if size == 0 {
                        break;
                    }
                }
            }
        } else {
            if b.len() - i < 2 {
                return;
            }
            let fin = b[i] & 0x80 != 0;
            let op = b[i] & 0x0f;
            let masked = b[i + 1] & 0x80 != 0;
            let mut len = (b[i + 1] & 0x7f) as usize;
            let mut j = i + 2;
            if len == 126 {
                if b.len() < j + 2 { return; }
                len = u16::from_be_bytes([b[j], b[j + 1]]) as usize;
                j += 2;
            } else if len == 127 {
                if b.len() < j + 8 { return; }
                len = u64::from_be_bytes(b[j..j + 8].try_into().unwrap()) as usize;
                j += 8;
            }
            let mask = if masked {
                if b.len() < j + 4 { return; }
                let m = [b[j], b[j + 1], b[j + 2], b[j + 3]];
                j += 4;
                Some(m)
            } else {
                None
            };
            if b.len() < j + len {
                out.push((s.time_at(i), format!("WS truncated frame ({len} bytes expected)")));
                return;
            }
            let mut p = b[j..j + len].to_vec();
            if let Some(m) = mask {
                for (k, x) in p.iter_mut().enumerate() {
                    *x ^= m[k % 4];
                }
            }
            let kind = match op {
                0 => "continuation",
                1 => "text",
                2 => "binary",
                8 => "close",
                9 => "ping",
                10 => "pong",
                _ => "op?",
            };
            let body = if op == 1 || op == 2 || op == 0 { describe_payload(&p, op == 1) } else { hex(&p, 16) };
            out.push((s.time_at(i), format!("WS {kind}{} {body}", if fin { "" } else { " (fragment)" })));
            i = j + len;
        }
    }
}

pub fn analyze(log: &str) -> (Vec<Event>, String) {
    let mut streams: BTreeMap<(u64, String), (u16, Stream)> = BTreeMap::new();
    let mut events = Vec::new();
    for line in log.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let t = v["t"].as_f64().unwrap_or(0.0);
        let conn = v["conn"].as_u64().unwrap_or(0);
        let port = v["port"].as_u64().unwrap_or(0) as u16;
        let dir = v["dir"].as_str().unwrap_or("").to_string();
        if dir == "info" {
            events.push(Event { t, conn, port, dir, text: v["msg"].as_str().unwrap_or("").to_string() });
            continue;
        }
        let data = base64::engine::general_purpose::STANDARD.decode(v["b64"].as_str().unwrap_or("")).unwrap_or_default();
        let e = streams.entry((conn, dir.clone())).or_insert((port, Stream { bytes: vec![], marks: vec![] }));
        e.1.marks.push((e.1.bytes.len(), t));
        e.1.bytes.extend_from_slice(&data);
    }
    for ((conn, dir), (port, s)) in &streams {
        let mut out = Vec::new();
        parse_stream(s, dir == "c2m", &mut out);
        for (t, text) in out {
            events.push(Event { t, conn: *conn, port: *port, dir: dir.clone(), text });
        }
    }
    events.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap());

    let mut report = String::new();
    let _ = writeln!(report, "# xTool capture report\n");
    for e in &events {
        let arrow = match e.dir.as_str() {
            "c2m" => "app → machine",
            "m2c" => "machine → app",
            _ => "·",
        };
        let _ = writeln!(report, "[{:8.3}s] :{:<5} #{:<3} {:<14} {}", e.t, e.port, e.conn, arrow, e.text);
    }
    (events, report)
}
