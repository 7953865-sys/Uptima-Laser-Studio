//! PiLight's plug-in ABI, version 1 (crates/plugin-host/src/lib.rs): what the host offers, and the exports it
//! needs from every plug-in. Copy this file into your own plug-in.

#[link(wasm_import_module = "pilight")]
extern "C" {
    fn link_write(ptr: *const u8, len: usize) -> i32;
    fn link_read(ptr: *mut u8, cap: usize) -> i32;
    fn console(kind: i32, ptr: *const u8, len: usize);
    fn status(ptr: *const u8, len: usize);
    fn progress(ptr: *const u8, len: usize);
    fn job_done();
}

#[no_mangle]
pub extern "C" fn pilight_api() -> i32 {
    1
}

/// Room for text PiLight passes in; `take` turns it back into a String.
#[no_mangle]
pub extern "C" fn pilight_alloc(len: usize) -> *mut u8 {
    let b: Box<[u8]> = vec![0u8; len].into_boxed_slice();
    Box::into_raw(b) as *mut u8
}

/// The text PiLight passed in at `ptr` (from `pilight_alloc`).
pub fn take(ptr: *mut u8, len: usize) -> String {
    let b = unsafe { Box::from_raw(core::ptr::slice_from_raw_parts_mut(ptr, len)) };
    String::from_utf8_lossy(&b).into_owned()
}

/// Why a write didn't go out.
#[derive(Debug, PartialEq)]
pub enum WriteError {
    /// the link failed
    Link,
    /// PiLight refused it: no job or command is running
    Refused,
}

pub fn write(b: &[u8]) -> Result<(), WriteError> {
    match unsafe { link_write(b.as_ptr(), b.len()) } {
        0 => Ok(()),
        -2 => Err(WriteError::Refused),
        _ => Err(WriteError::Link),
    }
}

/// Bytes from the laser (empty when none arrived during a short wait); `None` when the link failed.
pub fn read(buf: &mut [u8]) -> Option<usize> {
    match unsafe { link_read(buf.as_mut_ptr(), buf.len()) } {
        n if n < 0 => None,
        n => Some(n as usize),
    }
}

pub enum Kind {
    Info = 0,
    Error = 1,
    Sent = 2,
    Received = 3,
}

pub fn say(kind: Kind, text: &str) {
    unsafe { console(kind as i32, text.as_ptr(), text.len()) }
}

/// The laser's state ("Idle", "Run", "Alarm" …) and, if known, the head's machine position.
pub fn report_status(state: &str, pos: Option<[f64; 3]>) {
    let p = match pos {
        Some([x, y, z]) => format!(",\"pos\":[{x},{y},{z}]"),
        None => String::new(),
    };
    let j = format!("{{\"state\":\"{state}\"{p}}}");
    unsafe { status(j.as_ptr(), j.len()) }
}

pub fn report_progress(running: bool, sent: usize, acked: usize, total: usize, errors: usize) {
    let j = format!("{{\"running\":{running},\"sent\":{sent},\"acked\":{acked},\"total\":{total},\"errors\":{errors}}}");
    unsafe { progress(j.as_ptr(), j.len()) }
}

/// The job is over: PiLight stops letting `poll` write to the laser.
pub fn done() {
    unsafe { job_done() }
}
