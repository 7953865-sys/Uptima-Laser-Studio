//! Bulk transfers through Cypress's (now Infineon's) CyUSB3 driver on Windows: the driver LightBurn and the
//! manufacturers' apps put on BSL galvo cards. nusb only speaks WinUSB there, so without this a card would have to be
//! switched to WinUSB (Zadig), which breaks those apps.
//!
//! What the driver expects, from Cypress's published EZ-USB FX3 SDK (`cyioctl.h`, `CyUSB3.inf`, the CyAPI
//! Programmer's Reference); no code taken from it:
//! - The INF's GUID (default `{AE18AA60-7F6A-11d4-97DD-00010229B959}`, `CYUSB3.GUID`) is written as `DriverGUID` into
//!   the device's hardware key (an AddReg of its `.HW` section), and CyAPI finds the device by that interface class.
//!   Manufacturers' own INFs do change it, so it's read from the device first (the software key too, to be safe).
//! - Bulk / interrupt transfers are `DeviceIoControl(IOCTL_ADAPT_SEND_NON_EP0_TRANSFER)`: CTL_CODE(FILE_DEVICE_UNKNOWN,
//!   IOCTL_ADAPT_INDEX + 9, METHOD_BUFFERED, FILE_ANY_ACCESS). In and out buffer are one: a `SINGLE_TRANSFER` header
//!   (packed, 38 bytes) followed by the data; `BufferOffset` = 38, `BufferLength` = the data's length; the endpoint
//!   address (with its direction bit) is at byte 13; `ulTimeOut` (bytes 8–11) is in seconds. The bytes returned are
//!   the header plus the data moved; the header's NtStatus (14) and UsbdStatus (18) are 0 on success.
//! - `IOCTL_ADAPT_ABORT_PIPE` (index + 17, the endpoint address as its one input byte) ends a pending transfer; CyAPI
//!   uses it when a transfer times out.
//!
//! Every transfer is overlapped and waited for at most its timeout, then cancelled.

// the format helpers are tested everywhere but used only on Windows
#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

use std::time::Duration;

/// The driver's own interface GUID, when the driver key doesn't name another.
pub(crate) const DEFAULT_GUID: &str = "{AE18AA60-7F6A-11d4-97DD-00010229B959}";

/// `sizeof(SINGLE_TRANSFER)` (packed): setup packet / ISO params 12, reserved 1, endpoint 1, NtStatus 4,
/// UsbdStatus 4, IsoPacketOffset 4, IsoPacketLength 4, BufferOffset 4, BufferLength 4.
pub(crate) const HEADER: usize = 38;

const fn ctl_code(index: u32) -> u32 {
    // FILE_DEVICE_UNKNOWN (0x22), METHOD_BUFFERED (0), FILE_ANY_ACCESS (0)
    (0x22 << 16) | (index << 2)
}
pub(crate) const IOCTL_SEND_NON_EP0_TRANSFER: u32 = ctl_code(9);
pub(crate) const IOCTL_ABORT_PIPE: u32 = ctl_code(17);

/// The buffer for one transfer on endpoint `ep`: the header, then `data` (out) or `len` zero bytes to fill (in).
/// `timeout_s` goes in the setup packet's `ulTimeOut` (seconds), a second guard besides PiLight's own wait.
pub(crate) fn transfer_buffer(ep: u8, data: &[u8], len: usize, timeout_s: u32) -> Vec<u8> {
    let n = data.len().max(len);
    let mut b = vec![0u8; HEADER + n];
    b[8..12].copy_from_slice(&timeout_s.to_le_bytes());
    b[13] = ep;
    b[30..34].copy_from_slice(&(HEADER as u32).to_le_bytes());
    b[34..38].copy_from_slice(&(n as u32).to_le_bytes());
    b[HEADER..HEADER + data.len()].copy_from_slice(data);
    b
}

/// The data moved, from the bytes the driver returned (header included).
pub(crate) fn moved(buf: &[u8], returned: usize) -> Result<&[u8], String> {
    if returned < HEADER || returned > buf.len() {
        return Err(format!("the driver returned {returned} bytes"));
    }
    let nt = u32::from_le_bytes(buf[14..18].try_into().unwrap());
    let usbd = u32::from_le_bytes(buf[18..22].try_into().unwrap());
    if nt != 0 || usbd != 0 {
        return Err(format!("USB status {nt:#010x} / {usbd:#010x}"));
    }
    Ok(&buf[HEADER..returned])
}

/// A registry GUID string ("{AE18AA60-7F6A-11d4-97DD-00010229B959}") as (data1, data2, data3, data4).
pub(crate) fn parse_guid(s: &str) -> Option<(u32, u16, u16, [u8; 8])> {
    let s = s.trim().trim_start_matches('{').trim_end_matches('}');
    let p: Vec<&str> = s.split('-').collect();
    if p.len() != 5 || p[0].len() != 8 || p[1].len() != 4 || p[2].len() != 4 || p[3].len() != 4 || p[4].len() != 12 {
        return None;
    }
    let tail = format!("{}{}", p[3], p[4]);
    let mut d4 = [0u8; 8];
    for (i, b) in d4.iter_mut().enumerate() {
        *b = u8::from_str_radix(tail.get(2 * i..2 * i + 2)?, 16).ok()?;
    }
    Some((u32::from_str_radix(p[0], 16).ok()?, u16::from_str_radix(p[1], 16).ok()?, u16::from_str_radix(p[2], 16).ok()?, d4))
}

/// Whole seconds for the driver's own timeout, at least 1.
pub(crate) fn timeout_secs(d: Duration) -> u32 {
    d.as_millis().div_ceil(1000).clamp(1, u32::MAX as u128) as u32
}

#[cfg(target_os = "windows")]
pub(crate) use os::CyUsb3Pipe;

#[cfg(target_os = "windows")]
mod os {
    use super::*;
    use crate::bsl_link::{Pipe, PipeErr};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::core::GUID;
    use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
        CM_Get_Device_Interface_ListW, CM_Get_Device_Interface_List_SizeW, CM_Locate_DevNodeW, CM_Open_DevNode_Key,
        RegDisposition_OpenExisting, CM_GET_DEVICE_INTERFACE_LIST_PRESENT, CM_LOCATE_DEVNODE_NORMAL, CM_REGISTRY_HARDWARE,
        CM_REGISTRY_SOFTWARE, CR_SUCCESS,
    };
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_IO_PENDING, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_OVERLAPPED, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Registry::{RegCloseKey, RegQueryValueExW, HKEY, KEY_READ, REG_SZ};
    use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
    use windows_sys::Win32::System::IO::{CancelIoEx, DeviceIoControl, GetOverlappedResult, OVERLAPPED};

    fn wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn guid(s: &str) -> Option<GUID> {
        parse_guid(s).map(|(data1, data2, data3, data4)| GUID { data1, data2, data3, data4 })
    }

    /// The interface GUID the device's registry names (`DriverGUID`), if any: hardware key, then software key.
    fn driver_guid(devinst: u32) -> Option<String> {
        driver_guid_in(devinst, CM_REGISTRY_HARDWARE).or_else(|| driver_guid_in(devinst, CM_REGISTRY_SOFTWARE))
    }

    fn driver_guid_in(devinst: u32, which: u32) -> Option<String> {
        unsafe {
            let mut key: HKEY = std::ptr::null_mut();
            if CM_Open_DevNode_Key(devinst, KEY_READ, 0, RegDisposition_OpenExisting, &mut key, which) != CR_SUCCESS {
                return None;
            }
            let name = wide(OsStr::new("DriverGUID"));
            let mut buf = [0u16; 128];
            let mut size = (buf.len() * 2) as u32;
            let mut kind = 0u32;
            let r = RegQueryValueExW(key, name.as_ptr(), std::ptr::null(), &mut kind, buf.as_mut_ptr().cast(), &mut size);
            RegCloseKey(key);
            if r != 0 || kind != REG_SZ {
                return None;
            }
            let n = (size as usize / 2).min(buf.len());
            Some(String::from_utf16_lossy(&buf[..n]).trim_end_matches('\0').to_string())
        }
    }

    /// The first present interface path of class `g` on the device `id` (its instance id, NUL-ended).
    fn interface_path(g: &GUID, id: &[u16]) -> Option<Vec<u16>> {
        unsafe {
            let mut len = 0u32;
            if CM_Get_Device_Interface_List_SizeW(&mut len, g, id.as_ptr(), CM_GET_DEVICE_INTERFACE_LIST_PRESENT) != CR_SUCCESS || len <= 1 {
                return None;
            }
            let mut buf = vec![0u16; len as usize];
            if CM_Get_Device_Interface_ListW(g, id.as_ptr(), buf.as_mut_ptr(), len, CM_GET_DEVICE_INTERFACE_LIST_PRESENT) != CR_SUCCESS {
                return None;
            }
            // a list of NUL-ended strings, ended by an empty one
            let end = buf.iter().position(|&c| c == 0)?;
            (end > 0).then(|| buf[..=end].to_vec())
        }
    }

    pub struct CyUsb3Pipe {
        h: HANDLE,
    }

    // the handle is only a kernel handle; transfers are one at a time (&self, waited for before returning)
    unsafe impl Send for CyUsb3Pipe {}

    impl CyUsb3Pipe {
        /// Open the device with this instance id (nusb's `DeviceInfo::instance_id`).
        pub fn open(instance_id: &OsStr) -> Result<CyUsb3Pipe, String> {
            let id = wide(instance_id);
            let mut devinst = 0u32;
            if unsafe { CM_Locate_DevNodeW(&mut devinst, id.as_ptr(), CM_LOCATE_DEVNODE_NORMAL) } != CR_SUCCESS {
                return Err("Windows couldn't find the card".into());
            }
            let mut tried = vec![];
            if let Some(g) = driver_guid(devinst) {
                tried.push(g);
            }
            if !tried.iter().any(|g| g.eq_ignore_ascii_case(DEFAULT_GUID)) {
                tried.push(DEFAULT_GUID.to_string());
            }
            let path = tried
                .iter()
                .filter_map(|s| guid(s))
                .find_map(|g| interface_path(&g, &id))
                .ok_or_else(|| format!("the driver offers no way in (tried {})", tried.join(", ")))?;
            let h = unsafe {
                CreateFileW(
                    path.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OVERLAPPED,
                    std::ptr::null_mut(),
                )
            };
            if h == INVALID_HANDLE_VALUE {
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok(CyUsb3Pipe { h })
        }

        /// One DeviceIoControl with `buf` as in and out buffer, waited for at most `timeout`. On a timeout the transfer
        /// is ended (for `abort_ep`, by aborting its pipe, as CyAPI does; then by cancelling it); if the driver still holds
        /// the buffer after that, it's leaked rather than freed under it.
        fn call(&self, code: u32, mut buf: Vec<u8>, timeout: Duration, abort_ep: Option<u8>) -> Result<(Vec<u8>, usize), PipeErr> {
            let failed = |what: &str| PipeErr::Failed(format!("{what}: {}", std::io::Error::last_os_error()));
            unsafe {
                let event = CreateEventW(std::ptr::null(), 1, 0, std::ptr::null());
                if event.is_null() {
                    return Err(failed("CreateEvent"));
                }
                let mut ov: Box<OVERLAPPED> = Box::new(std::mem::zeroed());
                ov.hEvent = event;
                let len = buf.len() as u32;
                let mut n = 0u32;
                let p = buf.as_mut_ptr();
                // an abort has no out buffer
                let (out, out_len) = if code == IOCTL_ABORT_PIPE { (std::ptr::null_mut(), 0) } else { (p, len) };
                if DeviceIoControl(self.h, code, p.cast(), len, out.cast(), out_len, &mut n, &mut *ov) != 0 {
                    CloseHandle(event);
                    return Ok((buf, n as usize));
                }
                if GetLastError() != ERROR_IO_PENDING {
                    let e = failed("DeviceIoControl");
                    CloseHandle(event);
                    return Err(e);
                }
                let ms = timeout.as_millis().min(u32::MAX as u128 - 1) as u32;
                if WaitForSingleObject(event, ms) != WAIT_OBJECT_0 {
                    if let Some(ep) = abort_ep {
                        let _ = self.call(IOCTL_ABORT_PIPE, vec![ep], Duration::from_millis(1000), None);
                    }
                    if WaitForSingleObject(event, 500) != WAIT_OBJECT_0 {
                        CancelIoEx(self.h, &*ov);
                        if WaitForSingleObject(event, 1000) != WAIT_OBJECT_0 {
                            // the driver still has them: never free them under it
                            std::mem::forget(buf);
                            std::mem::forget(ov);
                            return Err(PipeErr::Timeout);
                        }
                    }
                    // it may have finished just as it was cancelled
                    let ok = GetOverlappedResult(self.h, &*ov, &mut n, 0) != 0;
                    CloseHandle(event);
                    return if ok { Ok((buf, n as usize)) } else { Err(PipeErr::Timeout) };
                }
                let ok = GetOverlappedResult(self.h, &*ov, &mut n, 0) != 0;
                let e = (!ok).then(|| failed("transfer"));
                CloseHandle(event);
                match e {
                    Some(e) => Err(e),
                    None => Ok((buf, n as usize)),
                }
            }
        }
    }

    impl Pipe for CyUsb3Pipe {
        fn bulk_out(&self, ep: u8, data: &[u8], timeout: Duration) -> Result<(), PipeErr> {
            let buf = transfer_buffer(ep, data, 0, timeout_secs(timeout));
            let (buf, n) = self.call(IOCTL_SEND_NON_EP0_TRANSFER, buf, timeout, Some(ep))?;
            let sent = moved(&buf, n).map_err(PipeErr::Failed)?.len();
            if sent < data.len() {
                return Err(PipeErr::Failed(format!("only {sent} of {} bytes went", data.len())));
            }
            Ok(())
        }

        fn bulk_in(&self, ep: u8, max: usize, timeout: Duration) -> Result<Vec<u8>, PipeErr> {
            let buf = transfer_buffer(ep, &[], max, timeout_secs(timeout));
            let (buf, n) = self.call(IOCTL_SEND_NON_EP0_TRANSFER, buf, timeout, Some(ep))?;
            moved(&buf, n).map(|d| d.to_vec()).map_err(PipeErr::Failed)
        }
    }

    impl Drop for CyUsb3Pipe {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.h) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ioctl_codes() {
        assert_eq!(IOCTL_SEND_NON_EP0_TRANSFER, 0x0022_0024);
        assert_eq!(IOCTL_ABORT_PIPE, 0x0022_0044);
    }

    #[test]
    fn header_then_data() {
        let b = transfer_buffer(0x02, &[0xaa, 0xbb, 0xcc], 0, 2);
        assert_eq!(b.len(), HEADER + 3);
        assert_eq!(&b[8..12], &2u32.to_le_bytes());
        assert_eq!(b[13], 0x02);
        assert_eq!(&b[30..34], &38u32.to_le_bytes());
        assert_eq!(&b[34..38], &3u32.to_le_bytes());
        assert_eq!(&b[HEADER..], &[0xaa, 0xbb, 0xcc]);
        // an in transfer: room for `len` bytes
        let b = transfer_buffer(0x84, &[], 512, 2);
        assert_eq!(b.len(), HEADER + 512);
        assert_eq!(b[13], 0x84);
        assert_eq!(&b[34..38], &512u32.to_le_bytes());
    }

    #[test]
    fn data_moved_is_after_the_header() {
        let mut b = transfer_buffer(0x84, &[], 16, 2);
        b[HEADER..HEADER + 4].copy_from_slice(&[1, 2, 3, 4]);
        assert_eq!(moved(&b, HEADER + 4).unwrap(), &[1, 2, 3, 4]);
        assert_eq!(moved(&b, HEADER).unwrap(), &[] as &[u8]);
        assert!(moved(&b, 10).is_err());
        assert!(moved(&b, b.len() + 1).is_err());
        // a USBD error status (0xC0000004, stall)
        b[18..22].copy_from_slice(&0xC000_0004u32.to_le_bytes());
        assert!(moved(&b, HEADER + 4).is_err());
    }

    #[test]
    fn reads_registry_guids() {
        let (d1, d2, d3, d4) = parse_guid(DEFAULT_GUID).unwrap();
        assert_eq!((d1, d2, d3), (0xAE18AA60, 0x7F6A, 0x11d4));
        assert_eq!(d4, [0x97, 0xDD, 0x00, 0x01, 0x02, 0x29, 0xB9, 0x59]);
        assert!(parse_guid("ae18aa60-7f6a-11d4-97dd-00010229b959").is_some());
        assert!(parse_guid("{nope}").is_none());
        assert!(parse_guid("{AE18AA60-7F6A-11d4-97DD-00010229B95}").is_none());
    }

    #[test]
    fn driver_timeout_in_whole_seconds() {
        assert_eq!(timeout_secs(Duration::from_secs(2)), 2);
        assert_eq!(timeout_secs(Duration::from_millis(2100)), 3);
        assert_eq!(timeout_secs(Duration::from_millis(0)), 1);
    }
}
