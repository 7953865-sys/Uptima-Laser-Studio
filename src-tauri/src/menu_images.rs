//! macOS 27 and later hide menu item pictures unless the app asks for each one with
//! `NSMenuItem.preferredImageVisibility = .visible`. Tauri's menu library doesn't, so PiLight's
//! menu icons (the toolbar shapes, see icons.rs) vanished on the Mac. This asks for them back:
//! every menu item in PiLight, menu bar and right-click menus alike, reports "visible", and the
//! menu bar's items are also set to it directly. Older macOS has no such setting: nothing happens.

#[cfg(target_os = "macos")]
mod mac {
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{msg_send, sel};

    /// NSMenuItemImageVisibilityVisible
    const VISIBLE: isize = 1;

    extern "C-unwind" fn always_visible(_this: *mut AnyObject, _cmd: Sel) -> isize {
        VISIBLE
    }

    /// Make every NSMenuItem in this app answer "visible" (covers menus built later, such as
    /// right-click menus). Call once, early.
    pub fn force_visible() {
        let Some(cls) = AnyClass::get(c"NSMenuItem") else { return };
        let getter = sel!(preferredImageVisibility);
        if cls.instance_method(getter).is_none() {
            return; // before macOS 27: pictures always show
        }
        unsafe {
            let imp: Imp = std::mem::transmute(always_visible as extern "C-unwind" fn(*mut AnyObject, Sel) -> isize);
            objc2::ffi::class_replaceMethod(cls as *const AnyClass as *mut AnyClass, getter, imp, c"q@:".as_ptr());
        }
    }

    unsafe fn walk(menu: *mut AnyObject) {
        if menu.is_null() {
            return;
        }
        let n: isize = msg_send![menu, numberOfItems];
        for i in 0..n {
            let item: *mut AnyObject = msg_send![menu, itemAtIndex: i];
            let img: *mut AnyObject = msg_send![item, image];
            if !img.is_null() {
                let _: () = msg_send![item, setPreferredImageVisibility: VISIBLE];
            }
            let sub: *mut AnyObject = msg_send![item, submenu];
            walk(sub);
        }
    }

    /// Set the menu bar's items to show their pictures. Main thread only.
    pub fn show_in_menu_bar() {
        let Some(cls) = AnyClass::get(c"NSMenuItem") else { return };
        if cls.instance_method(sel!(setPreferredImageVisibility:)).is_none() {
            return;
        }
        let Some(app_cls) = AnyClass::get(c"NSApplication") else { return };
        unsafe {
            let app: *mut AnyObject = msg_send![app_cls, sharedApplication];
            let menu: *mut AnyObject = msg_send![app, mainMenu];
            walk(menu);
        }
    }
}

/// macOS adds "Start Dictation…", "Emoji & Symbols" and (14+) AutoFill to any menu called Edit. PiLight doesn't
/// want them (the user, 2026-12-04): the first two have documented app settings to turn them off; AutoFill's
/// helper is switched off too, and `tidy_edit_menu` removes whatever still gets in. Call before the menu is built.
#[cfg(target_os = "macos")]
pub fn hide_dictation_and_emoji() {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    let (Some(defaults_cls), Some(string_cls)) = (AnyClass::get(c"NSUserDefaults"), AnyClass::get(c"NSString")) else { return };
    unsafe {
        let defaults: *mut AnyObject = msg_send![defaults_cls, standardUserDefaults];
        if defaults.is_null() {
            return;
        }
        for key in [c"NSDisabledDictationMenuItem", c"NSDisabledCharacterPaletteMenuItem"] {
            let k: *mut AnyObject = msg_send![string_cls, stringWithUTF8String: key.as_ptr()];
            if !k.is_null() {
                let _: () = msg_send![defaults, setBool: Bool::YES, forKey: k];
            }
        }
        // AutoFill's helper (macOS 14+), which also puts AutoFill in the Edit menu
        let k: *mut AnyObject = msg_send![string_cls, stringWithUTF8String: c"NSAutoFillHeuristicControllerEnabled".as_ptr()];
        if !k.is_null() {
            let _: () = msg_send![defaults, setBool: Bool::NO, forKey: k];
        }
    }
}
#[cfg(not(target_os = "macos"))]
pub fn hide_dictation_and_emoji() {}

/// The items macOS puts into PiLight's Edit menu by itself: AutoFill (macOS 14+, no setting turns it off), Writing
/// Tools (macOS 15+) and,
/// should the settings above be ignored, Start Dictation / Emoji & Symbols. Removed after the menu is built,
/// with any separator they leave behind. Main thread only.
#[cfg(target_os = "macos")]
pub fn tidy_edit_menu() {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool, Sel};
    unsafe fn text(o: *mut AnyObject) -> String {
        if o.is_null() {
            return String::new();
        }
        let p: *const std::ffi::c_char = msg_send![o, UTF8String];
        if p.is_null() { String::new() } else { std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned() }
    }
    unsafe fn action(item: *mut AnyObject) -> String {
        let a: Option<Sel> = msg_send![item, action];
        a.map(|s| s.name().to_string_lossy().into_owned()).unwrap_or_default()
    }
    /// macOS's own: by what it does (any language), or by its English name
    unsafe fn unwanted(item: *mut AnyObject) -> bool {
        let act = action(item);
        if act == "startDictation:" || act == "orderFrontCharacterPalette:" || act.contains("AutoFill") || act.contains("Contacts") || act.contains("PasswordManager") || act.contains("WritingTools") {
            return true;
        }
        let title = text(msg_send![item, title]);
        if title == "AutoFill" || title == "Writing Tools" {
            return true;
        }
        let sub: *mut AnyObject = msg_send![item, submenu];
        if !sub.is_null() {
            let n: isize = msg_send![sub, numberOfItems];
            for i in 0..n {
                let it: *mut AnyObject = msg_send![sub, itemAtIndex: i];
                let a = action(it);
                if a.contains("AutoFill") || a.contains("Contacts") || a.contains("PasswordManager") || a.contains("WritingTools") {
                    return true;
                }
            }
        }
        false
    }
    let Some(app_cls) = AnyClass::get(c"NSApplication") else { return };
    unsafe {
        let app: *mut AnyObject = msg_send![app_cls, sharedApplication];
        let bar: *mut AnyObject = msg_send![app, mainMenu];
        if bar.is_null() {
            return;
        }
        // macOS 13+ renames the app menu's ⌘, item "Settings…"; PiLight calls it Preferences… (the user, 2026-12-07)
        let first: *mut AnyObject = msg_send![bar, itemAtIndex: 0isize];
        let app_menu: *mut AnyObject = if first.is_null() { std::ptr::null_mut() } else { msg_send![first, submenu] };
        if !app_menu.is_null() {
            let want = crate::menu::tr("Preferences…");
            let m: isize = msg_send![app_menu, numberOfItems];
            for j in 0..m {
                let it: *mut AnyObject = msg_send![app_menu, itemAtIndex: j];
                let key = text(msg_send![it, keyEquivalent]);
                let mods: usize = msg_send![it, keyEquivalentModifierMask];
                const CMD: usize = 1 << 20;
                if key == "," && mods == CMD && text(msg_send![it, title]) != want {
                    if let (Some(string_cls), Ok(c)) = (AnyClass::get(c"NSString"), std::ffi::CString::new(want.as_str())) {
                        let t: *mut AnyObject = msg_send![string_cls, stringWithUTF8String: c.as_ptr()];
                        if !t.is_null() {
                            let _: () = msg_send![it, setTitle: t];
                        }
                    }
                }
            }
        }
        let n: isize = msg_send![bar, numberOfItems];
        for i in 0..n {
            let top: *mut AnyObject = msg_send![bar, itemAtIndex: i];
            let menu: *mut AnyObject = msg_send![top, submenu];
            if menu.is_null() || text(msg_send![menu, title]) != crate::menu::tr("Edit") {
                continue;
            }
            let mut j: isize = msg_send![menu, numberOfItems];
            while j > 0 {
                j -= 1;
                let it: *mut AnyObject = msg_send![menu, itemAtIndex: j];
                if unwanted(it) {
                    let _: () = msg_send![menu, removeItemAtIndex: j];
                }
            }
            // separators: none at the end, none twice in a row
            let mut j: isize = msg_send![menu, numberOfItems];
            let mut after_sep = true; // from the bottom: a separator at the end goes
            while j > 0 {
                j -= 1;
                let it: *mut AnyObject = msg_send![menu, itemAtIndex: j];
                let sep: Bool = msg_send![it, isSeparatorItem];
                if sep.as_bool() {
                    if after_sep {
                        let _: () = msg_send![menu, removeItemAtIndex: j];
                    }
                    after_sep = true;
                } else {
                    after_sep = false;
                }
            }
        }
    }
}
#[cfg(not(target_os = "macos"))]
pub fn tidy_edit_menu() {}

#[cfg(target_os = "macos")]
pub use mac::{force_visible, show_in_menu_bar};

#[cfg(not(target_os = "macos"))]
pub fn force_visible() {}
#[cfg(not(target_os = "macos"))]
pub fn show_in_menu_bar() {}
