//! Newer xTool lasers: pairing with the button press on the laser, tokens saved by laser.

use super::*;

/// Pairing tokens per laser address, so the machine's button only has to be
/// pressed once (app data folder, `xtool-pairing.json`).
pub(crate) fn pairing_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("xtool-pairing.json"))
}

/// Saved by laser (its id), so the same token serves Wi-Fi and USB; tokens saved before that
/// were kept by IP address and are still found that way.
pub(crate) fn load_pairing(app: &AppHandle, key: &str, host: &str) -> String {
    let all = pairing_file(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .unwrap_or_default();
    [key, host].iter().find_map(|k| all.get(*k).and_then(|t| t.as_str()).filter(|t| !t.is_empty()).map(str::to_string)).unwrap_or_default()
}

pub(crate) fn save_pairing(app: &AppHandle, host: &str, token: &str) {
    let Some(path) = pairing_file(app) else { return };
    let mut all = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}));
    all[host] = serde_json::json!(token);
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&path, serde_json::to_string_pretty(&all).unwrap_or_default());
}

pub(crate) enum Paired {
    Yes,
    No,
    /// the user disconnected while we were waiting for the button
    Quit,
}

/// Pair with the machine: instant with a saved token, otherwise one button press.
pub(crate) fn v2_pair(app: &AppHandle, client: &mut xtool::v2::XtoolV2, host: &str, key: &str, rx: &Receiver<Cmd>, stop: &mut bool) -> Paired {
    let console = |dir: &'static str, text: String| {
        crate::session::emit(&app, "laser-console", ConsoleMsg { dir, text });
    };
    // the UI shows a prompt while the laser waits for the user (people don't watch the Console)
    let pairing = |state: &'static str, text: String| {
        crate::session::emit(&app, "laser-pairing", serde_json::json!({ "state": state, "text": text, "seconds": 120 }));
    };
    let saved = load_pairing(app, key, host);
    let quit = std::cell::Cell::new(false);
    let stop_heard = std::cell::Cell::new(false);
    let result = client.pair(
        &saved,
        Duration::from_secs(120),
        |m| {
            console("info", format!("{m} (waiting up to 2 minutes)"));
            pairing("waiting", m.to_string());
        },
        || loop {
            match rx.try_recv() {
                Ok(Cmd::Disconnect) | Err(TryRecvError::Disconnected) => {
                    quit.set(true);
                    return true;
                }
                Ok(Cmd::Stop) => stop_heard.set(true), // sent once we're paired, if the caller was connected before
                Ok(_) => continue, // other commands wait until we're paired
                Err(TryRecvError::Empty) => return false,
            }
        },
    );
    *stop |= stop_heard.get();
    match result {
        Ok(token) => {
            if !token.is_empty() {
                save_pairing(app, key, &token);
            }
            console("info", "Paired ✓".into());
            pairing("done", String::new());
            Paired::Yes
        }
        Err(_) if quit.get() => {
            pairing("done", String::new());
            Paired::Quit
        }
        Err(e) => {
            pairing("failed", e.clone());
            console("error", format!("Pairing failed: {e}"));
            Paired::No
        }
    }
}
