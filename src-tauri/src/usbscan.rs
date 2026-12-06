//! Galvo lasers on raw USB (not serial ports): BSL and EZCAD (BJJCZ) cards. Found by the USB vendor and product
//! numbers their plug-ins list (`LaserPlugin::usb_ids`, crates/core/src/plugin.rs): nothing is opened, sent or moved.

use serde::Serialize;

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UsbLaser {
    /// PiLight controller: "bsl" or "bjjcz"
    pub controller: &'static str,
    /// what PiLight calls it ("BSL galvo card")
    pub name: &'static str,
    /// what the card says about itself (e.g. "SEATHINKING", "SEA-LASER")
    pub maker: String,
    pub product: String,
    pub vid: u16,
    pub pid: u16,
}

/// Which galvo card a USB device is, if a plug-in drives it: (controller, name).
pub fn identify(vid: u16, pid: u16, product: &str) -> Option<(&'static str, &'static str)> {
    use pilight_core::machine::Controller;
    let (plugin, id) = pilight_core::plugin::usb_device(vid, pid, product)?;
    let controller = match plugin.controller() {
        Controller::Bsl => "bsl",
        Controller::Bjjcz => "bjjcz",
        // the app only knows galvo cards on raw USB (UsbLaser's controller)
        _ => return None,
    };
    Some((controller, id.name))
}

/// The galvo cards plugged in now.
pub fn find() -> Vec<UsbLaser> {
    let Ok(list) = nusb::list_devices() else { return vec![] };
    list.filter_map(|d| {
        let product = d.product_string().unwrap_or("").to_string();
        let (controller, name) = identify(d.vendor_id(), d.product_id(), &product)?;
        Some(UsbLaser {
            controller,
            name,
            maker: d.manufacturer_string().unwrap_or("").to_string(),
            product,
            vid: d.vendor_id(),
            pid: d.product_id(),
        })
    })
    .collect()
}

/// The first card for a controller ("bsl"…), if plugged in.
pub fn find_for(controller: &str) -> Option<UsbLaser> {
    find().into_iter().find(|u| u.controller == controller)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_cox_card_but_not_every_cypress_chip() {
        assert_eq!(identify(0x04B4, 0x1004, "SEA-LASER"), Some(("bsl", "BSL galvo card")));
        assert_eq!(identify(0x04B4, 0x1004, "FX2 dev kit"), None);
        assert_eq!(identify(0x9588, 0x9899, "anything"), Some(("bjjcz", "EZCAD (BJJCZ) galvo card")));
        assert_eq!(identify(0x1234, 0x5678, "SEA-LASER"), None);
    }

    /// `cargo test -p pilight list_usb_lasers -- --ignored --nocapture`: what's plugged in now.
    #[test]
    #[ignore]
    fn list_usb_lasers() {
        println!("{:#?}", find());
    }
}
