//! Test link (Add Laser wizard): check PiLight can reach a laser over the chosen connection,
//! without connecting to it. Read-only: nothing is moved or fired.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use pilight_core::{machine::Controller, Machine};

/// What answered, in words for the user; Err says what went wrong.
pub fn test(kind: &str, address: &str, machine: &Machine) -> Result<String, String> {
    let address = address.trim();
    match kind {
        "serial" => serial(address, machine),
        "tcp" => grbl_network(address),
        "xtool-wifi" => {
            if address.is_empty() {
                return Err("Enter the laser's IP address first.".into());
            }
            let client = xtool::XtoolD::new(address);
            client.ping().map_err(|e| format!("No xTool answered at {address}: {e}"))?;
            let model = client.machine_type().unwrap_or_else(|_| "xTool".into());
            Ok(format!("{model} answered at {address}."))
        }
        "xtool-v2" => {
            if is_usb(address) {
                let host = find_xtool_usb()?;
                return Ok(format!("Found an xTool on the USB cable ({host}). Connecting will check it fully."));
            }
            let sock = reach(address, xtool::v2::PORT)?;
            drop(sock);
            Ok(format!("An xTool is listening at {address}. Connecting will check it fully."))
        }
        _ => Err("This connection has nothing to test.".into()),
    }
}

/// The address "usb": an xTool network model on its USB cable (it shows up as a network adapter).
pub fn is_usb(address: &str) -> bool {
    address.trim().eq_ignore_ascii_case("usb")
}

/// xTool's galvo lasers (F2 Ultra …) on USB appear as a network adapter: the computer gets an address
/// 172.25.N.x from the laser, which is 172.25.N.1. N changes between plug-ins (3 one day, 4 the next),
/// so look at this computer's adapters each time and ask .1 on each 172.25 network.
pub fn find_xtool_usb() -> Result<String, String> {
    let ifs = if_addrs::get_if_addrs().map_err(|e| format!("Couldn't list this computer's network adapters: {e}"))?;
    let mut tried = Vec::new();
    for i in ifs {
        let std::net::IpAddr::V4(v4) = i.ip() else { continue };
        let o = v4.octets();
        if o[0] != 172 || o[1] != 25 || o[3] == 1 {
            continue;
        }
        let host = format!("172.25.{}.1", o[2]);
        if tried.contains(&host) {
            continue;
        }
        if reach(&host, xtool::v2::PORT).is_ok() {
            return Ok(host);
        }
        tried.push(host);
    }
    Err(if tried.is_empty() {
        "No xTool found on USB. Plug the laser into this computer with its USB cable and switch it on; after a few seconds it shows up as a network adapter.".into()
    } else {
        format!("The laser's USB network is there ({}), but it didn't answer. Switch the laser off and on, and try again.", tried.join(", "))
    })
}

fn serial(port: &str, machine: &Machine) -> Result<String, String> {
    if port.is_empty() {
        return Err("Choose the laser's USB port first.".into());
    }
    if let Some(lines) = crate::probe::ask(port, machine.baud) {
        let fw = lines
            .iter()
            .find(|l| l.to_lowercase().starts_with("grbl") || l.starts_with("[VER:"))
            .cloned()
            .unwrap_or_else(|| "a GRBL controller".into());
        return Ok(format!("The laser answered on {port}: {fw}."));
    }
    // nothing laser-like answered: does the port at least open?
    match serialport::new(port, machine.baud).timeout(Duration::from_millis(50)).open() {
        Ok(_) if machine.controller == Controller::Xtool => {
            Ok(format!("{port} opens. xTool lasers don't answer the GRBL check, so connect to be sure."))
        }
        Ok(_) => Err(format!(
            "{port} opens, but nothing answered as a laser at {} baud. Is the laser switched on? \
             If it is, try another baud rate in Device Settings.",
            machine.baud
        )),
        Err(e) => Err(format!("Couldn't open {port}: {e}. Is another program (LightBurn, the maker's app) using it?")),
    }
}

fn grbl_network(address: &str) -> Result<String, String> {
    let (host, port) = match address.rsplit_once(':') {
        Some((h, p)) => (h, p.parse::<u16>().map_err(|_| format!("Bad port number in {address}"))?),
        None => (address, 23),
    };
    let mut sock = reach(host, port)?;
    // ask what it is; GRBL boards over the network (grblHAL, FluidNC) answer $I
    sock.set_read_timeout(Some(Duration::from_millis(100))).ok();
    let _ = sock.write_all(b"\r\n$I\r\n");
    let mut text = Vec::new();
    let mut buf = [0u8; 512];
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(1500) {
        if let Ok(n) = sock.read(&mut buf) {
            if n == 0 {
                break;
            }
            text.extend_from_slice(&buf[..n]);
        }
    }
    let s = String::from_utf8_lossy(&text);
    let fw = s.lines().map(str::trim).find(|l| {
        let low = l.to_lowercase();
        low.starts_with("grbl") || low.starts_with("[ver:") || low.contains("fluidnc") || low.contains("grblhal")
    });
    Ok(match fw {
        Some(fw) => format!("The laser answered at {host}:{port}: {fw}."),
        None => format!("Reached {host}:{port}, but it didn't say what it is. Connect to check it's the laser."),
    })
}

/// A TCP connection to host:port within 4 seconds.
fn reach(host: &str, port: u16) -> Result<TcpStream, String> {
    if host.is_empty() {
        return Err("Enter the laser's IP address first.".into());
    }
    let sa = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("Bad address {host}: {e}"))?
        .next()
        .ok_or_else(|| format!("Bad address {host}"))?;
    TcpStream::connect_timeout(&sa, Duration::from_secs(4)).map_err(|e| {
        if e.kind() == std::io::ErrorKind::TimedOut {
            format!("Nothing answered at {host}:{port}. Check the IP address and that the laser is on and on this network.")
        } else {
            format!("Couldn't reach {host}:{port}: {e}")
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn network_grbl_answers() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut buf = [0u8; 64];
            let _ = s.read(&mut buf);
            s.write_all(b"[VER:1.1f.20170801:]\r\nok\r\n").unwrap();
        });
        let r = grbl_network(&format!("127.0.0.1:{port}")).unwrap();
        assert!(r.contains("[VER:1.1f"), "{r}");
    }

    #[test]
    fn network_silent_device_is_reached() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || { let _keep = l.accept(); std::thread::sleep(Duration::from_secs(3)); });
        let r = grbl_network(&format!("127.0.0.1:{port}")).unwrap();
        assert!(r.starts_with("Reached"), "{r}");
    }

    #[test]
    fn empty_addresses_say_what_to_do() {
        let m = Machine::default();
        assert!(test("serial", "", &m).unwrap_err().contains("USB port"));
        assert!(test("tcp", " ", &m).unwrap_err().contains("IP address"));
        assert!(test("xtool-v2", "", &m).unwrap_err().contains("IP address"));
    }
}
