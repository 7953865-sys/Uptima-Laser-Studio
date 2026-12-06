//! What a laser plug-in's `emit` returns (docs/PLUGINS.md §4.4; the plug-ins are in `plugin.rs`).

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
