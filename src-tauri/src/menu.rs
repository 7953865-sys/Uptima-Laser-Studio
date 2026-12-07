//! Native application menus. On macOS the first submenu becomes the app
//! menu in the system menu bar; on Windows and Linux the menu bar sits in the
//! window. Custom items are forwarded to the UI as a `menu` event carrying the
//! item id; predefined items (Cut/Copy/Paste, Hide, Quit…) are handled by the OS.

use tauri::image::Image;
use tauri::menu::{CheckMenuItemBuilder, IconMenuItemBuilder, Menu, MenuItemBuilder, MenuItemKind, Submenu, SubmenuBuilder};
use tauri::{AppHandle, Runtime};

/// Every menu item that has a keyboard shortcut, as (id, label, shortcut) —
/// recorded while the menus are built, so the Keyboard Shortcuts window
/// always matches the real menus.
pub static SHORTCUTS: std::sync::Mutex<Vec<(String, String, String)>> = std::sync::Mutex::new(Vec::new());

/// LightBurn shortcuts (Preferences ▸ Editor ▸ Keyboard shortcuts): some menu items take LightBurn's keys instead
/// (`LIGHTBURN_KEYS`). The UI sets it with `set_shortcut_style`, which rebuilds the menu.
pub static LIGHTBURN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The menu keys that differ with LightBurn shortcuts (from LightBurn's hotkey list, 1.x docs); `None` = no key.
/// PiLight's own keys they'd clash with move off: Trace (⌘T is the Text tool there), Export (⌘E is Ellipse).
const LIGHTBURN_KEYS: &[(&str, Option<&str>)] = &[
    ("arrange.ungroup", Some("CmdOrCtrl+U")),
    ("arrange.breakApart", Some("Alt+B")),
    ("arrange.toPath", Some("CmdOrCtrl+Shift+C")),
    ("arrange.flipH", Some("CmdOrCtrl+Shift+H")),
    ("arrange.flipV", Some("CmdOrCtrl+Shift+V")),
    ("tools.union", Some("CmdOrCtrl+W")),
    ("tools.offset", Some("Alt+O")),
    ("tools.join", Some("Alt+J")),
    ("tools.dedupe", Some("Alt+D")),
    ("tools.trace", Some("Alt+T")),
    ("file.export", Some("Alt+X")),
    // LightBurn's Frame Selection; the Art Library's ⇧⌘A gives way
    ("view.zoomSel", Some("CmdOrCtrl+Shift+A")),
    ("tools.artLibrary", None),
];

pub fn lightburn() -> bool {
    LIGHTBURN.load(std::sync::atomic::Ordering::Relaxed)
}

/// Dock panes currently open, by id (the UI pushes this via `set_open_panels`).
/// Used to check/uncheck the View ▸ panel items, and to seed their state when
/// the menu is rebuilt (e.g. on a light/dark change).
pub static OPEN_PANES: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// A View ▸ panel toggle: a checkmark item, checked when that pane is open.
fn panel_item<R: Runtime>(app: &AppHandle<R>, id: &str, text: &str) -> tauri::Result<MenuItemKind<R>> {
    let pane = id.strip_prefix("view.panel.").unwrap_or(id);
    let checked = OPEN_PANES.lock().unwrap().iter().any(|p| p == pane);
    Ok(MenuItemKind::Check(CheckMenuItemBuilder::with_id(id, text).checked(checked).build(app)?))
}

/// Remember which panes are open and tick the matching menu items to match.
pub fn set_open_panes<R: Runtime>(app: &AppHandle<R>, panes: Vec<String>) {
    *OPEN_PANES.lock().unwrap() = panes.clone();
    if let Some(menu) = app.menu() {
        if let Ok(items) = menu.items() {
            apply_panel_checks(&items, &panes);
        }
    }
}

fn apply_panel_checks<R: Runtime>(items: &[MenuItemKind<R>], panes: &[String]) {
    for it in items {
        match it {
            MenuItemKind::Submenu(s) => {
                if let Ok(children) = s.items() {
                    apply_panel_checks(&children, panes);
                }
            }
            MenuItemKind::Check(c) => {
                if let Some(pane) = c.id().0.strip_prefix("view.panel.") {
                    let _ = c.set_checked(panes.iter().any(|p| p == pane));
                }
            }
            _ => {}
        }
    }
}

/// A menu item; commands that have a toolbar icon show it in the menu too.
fn item<R: Runtime>(app: &AppHandle<R>, id: &str, text: &str, accel: Option<&str>) -> tauri::Result<MenuItemKind<R>> {
    let accel = match LIGHTBURN_KEYS.iter().find(|(i, _)| *i == id) {
        Some((_, a)) if lightburn() => *a,
        _ => accel,
    };
    if let Some(a) = accel {
        let mut list = SHORTCUTS.lock().unwrap();
        if !list.iter().any(|(i, _, _)| i == id) {
            list.push((id.to_string(), text.trim_end_matches('…').to_string(), a.to_string()));
        }
    }
    if let Some((rgba, w, h)) = crate::icons::rgba(id, crate::icons::dark(), 36) {
        let mut b = IconMenuItemBuilder::with_id(id, text).icon(Image::new_owned(rgba, w, h));
        if let Some(a) = accel {
            b = b.accelerator(a);
        }
        return Ok(MenuItemKind::Icon(b.build(app)?));
    }
    let mut b = MenuItemBuilder::with_id(id, text);
    if let Some(a) = accel {
        b = b.accelerator(a);
    }
    Ok(MenuItemKind::MenuItem(b.build(app)?))
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let mac = cfg!(target_os = "macos");
    // the list is made again with the menu (the shortcut style may have changed)
    SHORTCUTS.lock().unwrap().clear();
    // About opens PiLight's own About box (the same one the toolbar logo opens)

    let mut file = SubmenuBuilder::new(app, "File")
        .item(&item(app, "file.new", "New Project", Some("CmdOrCtrl+N"))?)
        .item(&item(app, "file.open", "Open Project…", Some("CmdOrCtrl+O"))?)
        .separator()
        .item(&item(app, "file.save", "Save Project", Some("CmdOrCtrl+S"))?)
        .item(&item(app, "file.saveAs", "Save Project As…", Some("CmdOrCtrl+Shift+S"))?)
        .separator()
        .item(&item(app, "file.import", "Import Artwork…", Some("CmdOrCtrl+I"))?)
        .item(&item(app, "file.newDevice", "New Laser Device…", None)?)
        .item(&item(app, "file.importDevice", "Import Laser Device…", None)?)
        .item(&item(app, "file.devices", "Laser Devices…", None)?)
        .item(&item(app, "file.export", "Export Machine File…", Some("CmdOrCtrl+E"))?)
        .item(&item(app, "file.exportSvg", "Export Artwork as SVG…", None)?);
    if !mac {
        file = file
            .separator()
            .item(&item(app, "app.prefs", "Preferences…", Some("Ctrl+,"))?)
            .item(&item(app, "app.settings", "Laser Settings…", Some("Ctrl+Shift+,"))?)
            .item(&item(app, "laser.add", "Add Laser…", None)?)
            .separator()
            // goes through the UI so unsaved changes can be saved first
            .item(&item(app, "app.quit", "Exit", None)?);
    }
    let file = file.build()?;

    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&item(app, "edit.undo", "Undo", Some("CmdOrCtrl+Z"))?)
        .item(&item(app, "edit.redo", "Redo", Some(if mac { "Cmd+Shift+Z" } else { "Ctrl+Y" }))?)
        .separator()
        .cut()
        .copy()
        .paste()
        .item(&item(app, "edit.duplicate", "Duplicate", Some("CmdOrCtrl+D"))?)
        .item(&item(app, "edit.delete", "Delete", None)?)
        .separator()
        .item(&item(app, "edit.selectAll", "Select All", Some("CmdOrCtrl+A"))?)
        .build()?;

    let arrange = SubmenuBuilder::new(app, "Arrange")
        .item(&item(app, "arrange.group", "Group", Some("CmdOrCtrl+G"))?)
        .item(&item(app, "arrange.ungroup", "Ungroup", Some("CmdOrCtrl+Shift+G"))?)
        .separator()
        .item(&item(app, "arrange.breakApart", "Break Apart", Some("CmdOrCtrl+Alt+B"))?)
        .item(&item(app, "arrange.combine", "Combine", Some("CmdOrCtrl+Alt+C"))?)
        .item(&item(app, "arrange.toPath", "Convert to Path", Some("CmdOrCtrl+Shift+P"))?)
        .separator()
        .item(&item(app, "arrange.alignLeft", "Align Left", None)?)
        .item(&item(app, "arrange.alignHCenter", "Align Centers Horizontally", None)?)
        .item(&item(app, "arrange.alignRight", "Align Right", None)?)
        .separator()
        .item(&item(app, "arrange.alignTop", "Align Top", None)?)
        .item(&item(app, "arrange.alignVCenter", "Align Centers Vertically", None)?)
        .item(&item(app, "arrange.alignBottom", "Align Bottom", None)?)
        .item(&item(app, "arrange.alignCenter", "Center on Each Other", None)?)
        .separator()
        .item(&item(app, "arrange.distH", "Distribute Horizontally", None)?)
        .item(&item(app, "arrange.distV", "Distribute Vertically", None)?)
        .separator()
        .item(&item(app, "arrange.centerBed", "Center on Work Area", None)?)
        .item(&item(app, "arrange.flipH", "Flip Horizontal", None)?)
        .item(&item(app, "arrange.flipV", "Flip Vertical", None)?)
        .item(&item(app, "arrange.rotate90", "Rotate 90°", None)?)
        .separator()
        .item(&item(app, "arrange.nest", "Nest Parts", Some("CmdOrCtrl+Alt+N"))?)
        .build()?;

    let tools = SubmenuBuilder::new(app, "Tools")
        .item(&item(app, "tools.union", "Weld / Union", None)?)
        .item(&item(app, "tools.subtract", "Subtract", None)?)
        .item(&item(app, "tools.intersect", "Intersect", None)?)
        .item(&item(app, "tools.exclude", "Exclude", None)?)
        .separator()
        .item(&item(app, "tools.offset", "Offset Shapes…", Some("CmdOrCtrl+Shift+O"))?)
        .item(&item(app, "tools.join", "Auto-join Shapes", None)?)
        .item(&item(app, "tools.dedupe", "Delete Duplicates", None)?)
        .item(&item(app, "tools.array", "Grid / Circular Array…", None)?)
        .separator()
        .item(&item(app, "tools.trace", "Trace Image Simple", Some("CmdOrCtrl+T"))?)
        .item(&item(app, "tools.mask", "Mask Image to Shape", None)?)
        .item(&item(app, "tools.materialTest", "Material Test…", None)?)
        .item(&item(app, "tools.library", "Material Library…", Some("CmdOrCtrl+Shift+L"))?)
        .separator()
        .item(&item(app, "tools.boxMaker", "Box Maker (finger joints)…", Some("CmdOrCtrl+Shift+B"))?)
        .item(&item(app, "tools.barcode", "QR Code / Barcode…", None)?)
        .item(&item(app, "tools.artLibrary", "Art Library…", Some("CmdOrCtrl+Shift+A"))?)
        .build()?;

    // One toggle per dock pane (show if hidden, close if shown).
    // Keep the ids and titles in step with PANES in src/lib/dock.ts.
    let view = SubmenuBuilder::new(app, "View")
        .item(&item(app, "view.design", "Design", Some("CmdOrCtrl+1"))?)
        .item(&item(app, "view.sim", "Virtual Laser", Some("CmdOrCtrl+2"))?)
        .item(&item(app, "view.gcode", "Preview & Machine Code", Some("CmdOrCtrl+3"))?)
        .separator()
        .item(&item(app, "view.zoomSel", "Zoom to Selection", Some("CmdOrCtrl+Shift+0"))?)
        .separator()
        .item(&panel_item(app, "view.panel.layers", "Layers")?)
        .item(&panel_item(app, "view.panel.laser", "Laser")?)
        .item(&panel_item(app, "view.panel.job", "Job")?)
        .item(&panel_item(app, "view.panel.console", "Console")?)
        .item(&panel_item(app, "view.panel.move", "Move")?)
        .item(&panel_item(app, "view.panel.history", "History")?)
        .item(&panel_item(app, "view.panel.printcut", "Print & Cut")?)
        .item(&panel_item(app, "view.panel.camera", "Camera")?)
        .item(&panel_item(app, "view.panel.rotary", "Rotary")?)
        .separator()
        .fullscreen()
        .build()?;

    let mut help = SubmenuBuilder::new(app, "Help")
        .item(&item(app, "help.start", "Getting Started", None)?)
        .item(&item(app, "help.shortcuts", "Keyboard Shortcuts", Some("CmdOrCtrl+/"))?)
        .item(&item(app, "help.virtualLaser", "Testing with the Virtual Laser", None)?)
        .item(&item(app, "help.assistant", "Using an AI Assistant", None)?)
        .separator()
        .item(&item(app, "help.connection", "Test My Laser…", None)?)
        .item(&item(app, "help.setup", "Set Up My Laser…", None)?)
        .item(&item(app, "help.report", "Report a Problem…", None)?)
        .item(&item(app, "help.suggest", "Suggest a Feature…", None)?)
        .item(&item(app, "help.feedback", "Send Feedback…", None)?);
    if !mac {
        help = help
            .separator()
            .item(&item(app, "app.updates", "Check for Updates…", None)?)
            .item(&item(app, "app.about", "About PiLight", None)?);
    }
    let help = help.build()?;

    let mut menus: Vec<Submenu<R>> = Vec::new();
    if mac {
        menus.push(
            SubmenuBuilder::new(app, "PiLight")
                .item(&item(app, "app.about", "About PiLight", None)?)
                .item(&item(app, "app.updates", "Check for Updates…", None)?)
                .separator()
                .item(&item(app, "app.prefs", "Preferences…", Some("Cmd+,"))?)
                .item(&item(app, "app.settings", "Laser Settings…", Some("Cmd+Shift+,"))?)
            .item(&item(app, "laser.add", "Add Laser…", None)?)
                .separator()
                .services()
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator()
                .item(&item(app, "app.quit", "Quit PiLight", Some("Cmd+Q"))?)
                .build()?,
        );
    }
    menus.extend([file, edit, arrange, tools, view]);
    if mac {
        // with LightBurn shortcuts ⌘W is Weld, so Close Window (⌘W too) is left out; the red button closes it
        let w = SubmenuBuilder::new(app, "Window").minimize().maximize();
        let w = if lightburn() { w } else { w.separator().close_window() };
        menus.push(w.build()?);
    }
    menus.push(help);

    let refs: Vec<&dyn tauri::menu::IsMenuItem<R>> = menus.iter().map(|m| m as &dyn tauri::menu::IsMenuItem<R>).collect();
    Menu::with_items(app, &refs)
}
