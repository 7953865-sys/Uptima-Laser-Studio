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

#[cfg(target_os = "macos")]
pub use mac::{force_visible, show_in_menu_bar};

#[cfg(not(target_os = "macos"))]
pub fn force_visible() {}
#[cfg(not(target_os = "macos"))]
pub fn show_in_menu_bar() {}
