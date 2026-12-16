//! The F2 Ultra / P-series request set: turning its events into PiLight's status and progress.

/// F2 Ultra camera photos are straightened onto the 220 mm field at this many pixels per mm.
pub(crate) const GS_FIELD_PPM: f64 = 8.0;
/// P2 / P2S overview camera: its grid points are 10 mm apart (Studio straightens it to 4 px a
/// millimeter: 2440 × 1220 px for the 62 × 32 grid), shown on the 600 × 305 mm bed
pub(crate) const P2S_PITCH: f64 = 10.0;
pub(crate) const P2S_FIELD: (f64, f64) = (600.0, 305.0);
pub(crate) const P2S_FIELD_PPM: f64 = 4.0;

pub(crate) fn gs_translate(raw: &serde_json::Value, prev: &mut String, stop_sent: &mut bool) -> Vec<serde_json::Value> {
    use serde_json::json;
    // the P3 reports its job on /work/status (2026-12-02): WORK_PREPARED (armed), WORK_STARTED
    // (button), WORK_FINISHED, WORK_STOPED; its mode reports ("work/mode_change") stay "Work /
    // workReady" while it runs, so they aren't used
    if raw.get("url").and_then(|u| u.as_str()) == Some("/work/status") {
        let t = raw.pointer("/data/type").and_then(|t| t.as_str()).unwrap_or("");
        let (mode, state, action) = match t {
            "WORK_PREPARED" => ("P_WORK", "WorkReady", Some("ready")),
            "WORK_STARTED" if prev != "P_PAUSE" => ("P_WORKING", "WorkPlay", Some("start")),
            "WORK_STARTED" | "WORK_RESUMED" | "WORK_CONTINUED" => ("P_WORKING", "WorkPlay", Some("resume")),
            "WORK_PAUSED" => ("P_PAUSE", "WorkPause", Some("pause")),
            "WORK_FINISHED" => ("P_WORK_DONE", "Idle", Some(if std::mem::take(stop_sent) { "cancel" } else { "finish" })),
            "WORK_STOPED" | "WORK_STOPPED" | "WORK_CANCELED" => {
                *stop_sent = false; // this is its answer: the next job's end is its own
                ("P_IDLE", "Idle", Some("cancel"))
            }
            _ => return vec![],
        };
        if *prev == mode {
            return vec![];
        }
        *prev = mode.to_string();
        let mut out = vec![json!({"data": {"/v1/platform/device/state": {"mode": state}}})];
        if let Some(a) = action {
            out.push(json!({"data": [{"name": "/v1/platform/device/process", "content": {"action": a}}]}));
        }
        return out;
    }
    if raw.get("url").and_then(|u| u.as_str()) != Some("/work/mode") {
        return vec![];
    }
    let Some(m) = raw.pointer("/data/info/mode").and_then(|m| m.as_str()) else { return vec![] };
    let state = match m {
        "P_WORK" => "WorkReady",
        "P_WORKING" => "WorkPlay",
        "P_PAUSE" => "WorkPause",
        _ => "Idle",
    };
    let mut out = vec![json!({"data": {"/v1/platform/device/state": {"mode": state}}})];
    let action = match (prev.as_str(), m) {
        (p, "P_WORK") if p != "P_WORK" => Some("ready"),
        ("P_PAUSE", "P_WORKING") => Some("resume"),
        (p, "P_WORKING") if p != "P_WORKING" => Some("start"),
        (p, "P_PAUSE") if p != "P_PAUSE" => Some("pause"),
        ("P_WORK" | "P_WORKING" | "P_PAUSE", "P_IDLE") => Some(if std::mem::take(stop_sent) { "cancel" } else { "finish" }),
        // a finished job: the F2 Ultra shows "finished" and stays in P_WORK_DONE (2026-12-01)
        (p, "P_WORK_DONE") if p != "P_WORK_DONE" => Some(if std::mem::take(stop_sent) { "cancel" } else { "finish" }),
        _ => None,
    };
    *prev = m.to_string();
    if let Some(a) = action {
        out.push(json!({"data": [{"name": "/v1/platform/device/process", "content": {"action": a}}]}));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Studio's frame on the P3, as its reports came (2026-12-16): ready again after each trace, until Stop.
    #[test]
    fn a_p3_frame_gets_ready_again_after_each_trace() {
        let (mut prev, mut stop) = (String::new(), false);
        let mut seen = vec![];
        for t in ["WORK_PREPARED", "WORK_STARTED", "WORK_PREPARED", "WORK_STARTED", "WORK_PREPARED", "WORK_STOPED"] {
            let v = serde_json::json!({"url": "/work/status", "data": {"type": t}});
            for e in gs_translate(&v, &mut prev, &mut stop) {
                if let Some(a) = e.pointer("/data/0/content/action").and_then(|a| a.as_str()) {
                    seen.push(a.to_string());
                }
            }
        }
        assert_eq!(seen, ["ready", "start", "ready", "start", "ready", "cancel"]);
    }

    /// Review finding 29: a stopped job's Stop was still remembered when the next job finished.
    #[test]
    fn a_job_after_a_stopped_one_finishes() {
        let (mut prev, mut stop) = (String::new(), false);
        let mut say = |t: &str, stop: &mut bool| {
            let v = serde_json::json!({"url": "/work/status", "data": {"type": t}});
            gs_translate(&v, &mut prev, stop).iter().find_map(|e| e.pointer("/data/0/content/action").and_then(|a| a.as_str()).map(String::from))
        };
        say("WORK_PREPARED", &mut stop);
        say("WORK_STARTED", &mut stop);
        stop = true;
        assert_eq!(say("WORK_STOPED", &mut stop).as_deref(), Some("cancel"));
        say("WORK_PREPARED", &mut stop);
        say("WORK_STARTED", &mut stop);
        assert_eq!(say("WORK_FINISHED", &mut stop).as_deref(), Some("finish"));
        // a laser that answers a Stop with "finished": still stopped
        say("WORK_PREPARED", &mut stop);
        say("WORK_STARTED", &mut stop);
        stop = true;
        assert_eq!(say("WORK_FINISHED", &mut stop).as_deref(), Some("cancel"));
    }
}
