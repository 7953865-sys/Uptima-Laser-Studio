//! Optional traffic trace: PiLight's connection log hooks in here to see what the xTool clients send
//! and receive. Nothing is recorded unless a hook is set.

use std::sync::RwLock;

type Hook = Box<dyn Fn(&str, &str) + Send + Sync>;
static HOOK: RwLock<Option<Hook>> = RwLock::new(None);

/// Send every traced line to `f(direction, text)`; direction is "→" (to the laser), "←" (from it) or "·".
pub fn set(f: impl Fn(&str, &str) + Send + Sync + 'static) {
    *HOOK.write().unwrap() = Some(Box::new(f));
}

pub fn on() -> bool {
    HOOK.read().map(|h| h.is_some()).unwrap_or(false)
}

pub fn emit(dir: &str, text: &str) {
    if let Ok(h) = HOOK.read() {
        if let Some(f) = h.as_ref() {
            f(dir, text);
        }
    }
}

/// A message body for the log: text if it reads as text (cut at 4000 characters), else its size.
pub fn body(b: &[u8]) -> String {
    match std::str::from_utf8(b) {
        Ok(s) if !s.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) => {
            if s.chars().count() > 4000 {
                format!("{}… ({} bytes)", s.chars().take(4000).collect::<String>(), b.len())
            } else {
                s.to_string()
            }
        }
        // short ones are the file socket's requests and keep-alives: what they say matters when a transfer fails
        _ if b.len() <= 16 => format!("<{}>", b.iter().map(|x| format!("{x:02x}")).collect::<Vec<_>>().join(" ")),
        _ => format!("<{} bytes of data>", b.len()),
    }
}
