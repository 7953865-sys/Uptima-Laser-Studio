//! Menu icons: the same shapes the toolbars use (src/lib/icons.json, keyed by
//! menu command id), drawn into small bitmaps for the native menus. Menus
//! can't recolour an image, so icons are drawn light or dark to match the
//! system appearance and the menus are rebuilt when it changes.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

#[derive(serde::Deserialize)]
struct Spec {
    d: String,
    fill: Option<String>,
    dash: Option<String>,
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
    let s = specs().get(id)?;
    let col = if dark { "#e6e6e6" } else { "#2a2a2a" };
    let stroke = |d: &str, extra: &str| {
        format!(r#"<path d="{d}" fill="none" stroke="{col}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" {extra}/>"#)
    };
    let mut body = stroke(&s.d, "");
    if let Some(d) = &s.dash {
        body += &stroke(d, r#"stroke-dasharray="2 2.5""#);
    }
    if let Some(f) = &s.fill {
        body += &format!(r#"<path d="{f}" fill="{col}"/>"#);
    }
    let svg = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="{px}" height="{px}">{body}</svg>"#);
    let tree = resvg::usvg::Tree::from_str(&svg, &resvg::usvg::Options::default()).ok()?;
    let mut pm = resvg::tiny_skia::Pixmap::new(px, px)?;
    resvg::render(&tree, resvg::tiny_skia::Transform::default(), &mut pm.as_mut());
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
        assert!(super::specs().len() > 40);
    }
}
