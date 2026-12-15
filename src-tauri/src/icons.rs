//! Menu icons: the same shapes the toolbars use (src/lib/icons.json, keyed by
//! menu command id), drawn into small bitmaps for the native menus. Menus
//! can't recolor an image, so icons are drawn light or dark to match the
//! system appearance and the menus are rebuilt when it changes.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

#[derive(serde::Deserialize)]
struct Spec {
    d: Option<String>,
    fill: Option<String>,
    dash: Option<String>,
    /// drawn markup (several shapes, own fills) in place of d / fill / dash
    svg: Option<String>,
    /// the view box's size (default 24)
    #[serde(rename = "box")]
    size: Option<f32>,
    /// line width (default 1.6)
    w: Option<f32>,
}

/// Icons from the icon set in use (Preferences ▸ Icons): id → a whole SVG file, `currentColor` for the text color.
static CUSTOM: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
/// PiLight's own icons' line weight: 1 = as drawn (Thin, Regular, Bold in Preferences).
static WEIGHT: Mutex<f32> = Mutex::new(1.0);

/// The icon set and line weight in use; true if they changed (the menus then need building again).
pub fn set_custom(icons: HashMap<String, String>, weight: f32) -> bool {
    let weight = weight.clamp(0.3, 3.0);
    let mut c = CUSTOM.lock().unwrap();
    let mut w = WEIGHT.lock().unwrap();
    let changed = c.as_ref() != Some(&icons) || *w != weight;
    *c = Some(icons);
    *w = weight;
    changed
}

/// Line widths in drawn markup, times `k`.
fn scale_widths(svg: &str, k: f32) -> String {
    if k == 1.0 {
        return svg.to_string();
    }
    let mut out = String::new();
    let mut rest = svg;
    while let Some(i) = rest.find("stroke-width=\"") {
        let (a, b) = rest.split_at(i + 14);
        out += a;
        let end = b.find('"').unwrap_or(0);
        match b[..end].parse::<f32>() {
            Ok(v) => out += &format!("{}", v * k),
            Err(_) => out += &b[..end],
        }
        rest = &b[end..];
    }
    out + rest
}

fn specs() -> &'static HashMap<String, Spec> {
    static S: OnceLock<HashMap<String, Spec>> = OnceLock::new();
    S.get_or_init(|| serde_json::from_str(include_str!("../../src/lib/icons.json")).unwrap_or_default())
}

/// Dark menus (light icons); updated from the window's theme.
pub static DARK: AtomicBool = AtomicBool::new(true);
pub fn dark() -> bool {
    DARK.load(Ordering::Relaxed)
}

/// Straight (not premultiplied) RGBA, `px` × `px`, or None if `id` has no icon.
pub fn rgba(id: &str, dark: bool, px: u32) -> Option<(Vec<u8>, u32, u32)> {
    let col = if dark { "#e6e6e6" } else { "#2a2a2a" };
    let custom = CUSTOM.lock().unwrap().as_ref().and_then(|m| m.get(id).cloned());
    let svg = match custom {
        Some(file) => file.replace("currentColor", col),
        None => {
            let s = specs().get(id)?;
            let size = s.size.unwrap_or(24.0);
            let w = s.w.unwrap_or(1.6) * *WEIGHT.lock().unwrap();
            let stroke = |d: &str, extra: &str| {
                format!(r#"<path d="{d}" fill="none" stroke="{col}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round" {extra}/>"#)
            };
            let mut body = String::new();
            if let Some(d) = &s.d {
                body += &stroke(d, "");
            }
            if let Some(d) = &s.dash {
                body += &stroke(d, r#"stroke-dasharray="2 2.5""#);
            }
            if let Some(f) = &s.fill {
                body += &format!(r#"<path d="{f}" fill="{col}"/>"#);
            }
            if let Some(m) = &s.svg {
                // the panel color a few icons fill with means nothing in a menu
                body += &scale_widths(m, *WEIGHT.lock().unwrap()).replace("currentColor", col).replace("var(--panel)", "none");
            }
            format!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" fill="none" stroke="{col}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round">{body}</svg>"#
            )
        }
    };
    let tree = resvg::usvg::Tree::from_str(&svg, &resvg::usvg::Options::default()).ok()?;
    // fitted into the square, kept in proportion and centered
    let sz = tree.size();
    let k = (px as f32 / sz.width()).min(px as f32 / sz.height());
    let ts = resvg::tiny_skia::Transform::from_row(k, 0.0, 0.0, k, (px as f32 - sz.width() * k) / 2.0, (px as f32 - sz.height() * k) / 2.0);
    let mut pm = resvg::tiny_skia::Pixmap::new(px, px)?;
    resvg::render(&tree, ts, &mut pm.as_mut());
    let mut data = pm.take();
    for p in data.chunks_mut(4) {
        let a = p[3] as u32;
        if a > 0 && a < 255 {
            for c in &mut p[..3] {
                *c = ((*c as u32 * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    Some((data, px, px))
}

/// For the right-click menus built in the UI.
#[tauri::command]
pub fn menu_icon(id: String, dark: bool) -> Option<(Vec<u8>, u32, u32)> {
    rgba(&id, dark, 36)
}

#[cfg(test)]
mod tests {
    #[test]
    fn every_icon_draws() {
        for id in super::specs().keys() {
            let (px, w, h) = super::rgba(id, true, 36).expect(id);
            assert_eq!((w, h, px.len()), (36, 36, 36 * 36 * 4));
            assert!(px.chunks(4).any(|p| p[3] > 0), "{id} drew nothing");
        }
        assert!(super::specs().len() > 80);
    }

    #[test]
    fn line_widths_scale() {
        assert_eq!(super::scale_widths(r#"<path stroke-width="2"/><g stroke-width="1.5">"#, 1.5), r#"<path stroke-width="3"/><g stroke-width="2.25">"#);
    }
}
