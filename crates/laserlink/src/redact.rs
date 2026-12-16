//! What must never leave a user's computer: tokens, serial numbers and Wi-Fi details, blanked in logs and recordings.

use serde_json::Value;

/// A UTC time stamp for file names, as `2026-12-02_14-05-09Z` (sorts by time; no extra crate).
pub fn stamp() -> String {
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
pub fn private_key(k: &str) -> bool {
    let k = k.to_ascii_lowercase();
    ["token", "secret", "password", "passwd", "pwd", "ssid", "serial", "signature", "cookie", "digest"].iter().any(|w| k.contains(w))
        || k.ends_with("_sn")
        || ["sn", "mac", "macaddr", "deviceid", "device_id", "uuid", "key", "userkey", "wifiname", "bssid", "authorization"].contains(&k.as_str())
}

pub fn redact_json(v: &mut Value) {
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
