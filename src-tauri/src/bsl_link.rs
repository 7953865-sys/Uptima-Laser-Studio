//! The USB connection to a BSL galvo card (ComMarker COX): bulk endpoints 0x02 → 0x84 for commands
//! and job data, 0x06 → 0x88 for status (our recording, `captures/COX-PROTOCOL-NOTES.md`). Packets
//! are built in `pilight_core::bsl`. Every transfer has a timeout, so a card that stops answering
//! can't hang PiLight.
//!
//! macOS needs no driver for the card's vendor interface. On Windows, nusb needs the WinUSB
//! driver; ComMarker's Cypress driver is a different one (not yet tried there).

use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};

use nusb::transfer::RequestBuffer;

const EP_CMD_OUT: u8 = 0x02;
const EP_CMD_IN: u8 = 0x84;
const EP_STATUS_OUT: u8 = 0x06;
const EP_STATUS_IN: u8 = 0x88;

pub struct BslLink {
    iface: nusb::Interface,
    /// every packet sent and received, for the connection log
    pub trace: bool,
}

/// Wait for a transfer, at most `d`; dropping it on timeout cancels it.
fn wait<F: Future + Unpin>(mut f: F, d: Duration) -> Option<F::Output> {
    let mut cx = Context::from_waker(Waker::noop());
    let end = Instant::now() + d;
    loop {
        if let Poll::Ready(v) = Pin::new(&mut f).poll(&mut cx) {
            return Some(v);
        }
        if Instant::now() > end {
            return None;
        }
        std::thread::sleep(Duration::from_micros(200));
    }
}

impl BslLink {
    /// Open the first BSL card plugged in.
    pub fn open() -> Result<BslLink, String> {
        let info = nusb::list_devices()
            .map_err(|e| format!("Couldn't list USB devices: {e}"))?
            .find(|d| crate::usbscan::identify(d.vendor_id(), d.product_id(), d.product_string().unwrap_or("")).map(|c| c.0) == Some("bsl"))
            .ok_or("PiLight can't see the BSL galvo card on USB. Is the laser switched on and plugged in to this computer?")?;
        let dev = info.open().map_err(|e| format!("Couldn't open the laser's USB card: {e}. Is ComMarker Studio or LightBurn still connected to it?"))?;
        let iface = dev
            .detach_and_claim_interface(0)
            .or_else(|_| dev.claim_interface(0))
            .map_err(|e| format!("Couldn't use the laser's USB card: {e}. Close ComMarker Studio or LightBurn and try again."))?;
        Ok(BslLink { iface, trace: true })
    }

    fn out(&self, ep: u8, p: &[u8]) -> Result<(), String> {
        if self.trace {
            crate::connlog::line("→", &format!("[{}] {}", if ep == EP_CMD_OUT { "cmd" } else { "status" }, short_hex(p)));
        }
        wait(self.iface.bulk_out(ep, p.to_vec()), Duration::from_secs(2))
            .ok_or("the laser didn't take the data (timed out)")?
            .into_result()
            .map(|_| ())
            .map_err(|e| format!("USB send failed: {e}"))
    }

    fn input(&self, ep: u8) -> Result<Vec<u8>, String> {
        let r = wait(self.iface.bulk_in(ep, RequestBuffer::new(512)), Duration::from_secs(2))
            .ok_or("the laser didn't answer (timed out)")?
            .into_result()
            .map_err(|e| format!("USB read failed: {e}"))?;
        if self.trace {
            crate::connlog::line("←", &format!("[{}] {}", if ep == EP_CMD_IN { "cmd" } else { "status" }, short_hex(&r)));
        }
        Ok(r)
    }

    /// Send a command / job packet and read the card's answer (`fa 01` = taken).
    pub fn command(&self, p: &[u8]) -> Result<Vec<u8>, String> {
        self.out(EP_CMD_OUT, p)?;
        let r = self.input(EP_CMD_IN)?;
        if r.len() >= 8 && r[4] == p[4] && r[6..8] != [0xfa, 0x01] {
            return Err(format!("the laser refused a packet ({})", short_hex(&r)));
        }
        Ok(r)
    }

    /// Send a status-channel packet and read the reply.
    pub fn status(&self, p: &[u8]) -> Result<Vec<u8>, String> {
        self.out(EP_STATUS_OUT, p)?;
        self.input(EP_STATUS_IN)
    }

    /// Poll the status without filling the log (it's asked ~10×/s).
    pub fn poll(&mut self) -> Result<Option<pilight_core::bsl::Status>, String> {
        let t = std::mem::replace(&mut self.trace, false);
        let r = self.status(&pilight_core::bsl::status_poll());
        self.trace = t;
        Ok(pilight_core::bsl::parse_status(&r?))
    }
}

fn short_hex(p: &[u8]) -> String {
    let n = p.len().min(48);
    let mut s: String = p[..n].iter().map(|b| format!("{b:02x} ")).collect();
    if p.len() > n {
        s.push_str(&format!("… ({} bytes)", p.len()));
    }
    s.trim_end().to_string()
}
