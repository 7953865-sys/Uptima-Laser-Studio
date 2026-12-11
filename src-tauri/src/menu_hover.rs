//! Which item of an open native menu the pointer is on, so the page can preview what it would do (the right-click
//! menu's Weld / Subtract / Intersect / Exclude show their result on the canvas). Tauri's menu library doesn't say,
//! so on the Mac this teaches its menu delegate class `menu:willHighlightItem:` and `menuDidClose:` and sends the item's title to the
//! page as a "menu-highlight" event (null when nothing is highlighted or the menu closes). Other systems: nothing is sent.

#[cfg(target_os = "macos")]
mod mac {
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{msg_send, sel};
    use std::ffi::CStr;
    use std::sync::OnceLock;
    use tauri::{AppHandle, Emitter};

    static APP: OnceLock<AppHandle> = OnceLock::new();

    extern "C-unwind" fn will_highlight(_this: *mut AnyObject, _cmd: Sel, _menu: *mut AnyObject, item: *mut AnyObject) {
        let title = unsafe {
            if item.is_null() {
                None
            } else {
                let s: *mut AnyObject = msg_send![item, title];
                let p: *const std::ffi::c_char = if s.is_null() { std::ptr::null() } else { msg_send![s, UTF8String] };
                (!p.is_null()).then(|| CStr::from_ptr(p).to_string_lossy().into_owned())
            }
        };
        if let Some(app) = APP.get() {
            let _ = app.emit("menu-highlight", title);
        }
    }

    extern "C-unwind" fn did_close(_this: *mut AnyObject, _cmd: Sel, _menu: *mut AnyObject) {
        if let Some(app) = APP.get() {
            let _ = app.emit("menu-highlight", None::<String>);
        }
    }

    /// Add the highlight method to the menu delegate class (once; the class exists once any menu has been made).
    pub fn install(app: &AppHandle) -> bool {
        if APP.get().is_some() {
            return true;
        }
        let Some(cls) = AnyClass::get(c"MudaMenuDelegate") else { return false };
        let _ = APP.set(app.clone());
        unsafe {
            let imp: Imp = std::mem::transmute(
                will_highlight as extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject),
            );
            let cls = cls as *const AnyClass as *mut AnyClass;
            objc2::ffi::class_addMethod(cls, sel!(menu:willHighlightItem:), imp, c"v@:@@".as_ptr());
            let close: Imp = std::mem::transmute(did_close as extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject));
            objc2::ffi::class_addMethod(cls, sel!(menuDidClose:), close, c"v@:@".as_ptr());
        }
        true
    }
}

/// Start reporting the highlighted menu item (safe to call before every menu).
#[tauri::command]
pub fn watch_menu_highlight(app: tauri::AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    return mac::install(&app);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        false
    }
}
