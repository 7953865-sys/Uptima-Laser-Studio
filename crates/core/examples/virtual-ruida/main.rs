//! A stand-in Ruida on this computer, to try PiLight's Ruida driver without one (docs: CLAUDE.md, Ruida):
//!   cargo run -p pilight-core --example virtual-ruida
//! In PiLight, connect a Ruida laser to 127.0.0.1. Press Return here for the laser's own Start button.

mod sim;

fn main() {
    let s = sim::Sim::start(pilight_core::ruida::UDP_TO_LASER, pilight_core::ruida::UDP_FROM_LASER, 0x88, (900.0, 600.0), true).expect("UDP port 50200 is in use");
    println!("Stand-in Ruida at 127.0.0.1 (900 × 600 mm). Return = Start on its panel, Ctrl-C ends.");
    let mut l = String::new();
    while std::io::stdin().read_line(&mut l).unwrap_or(0) > 0 {
        println!("{}", if s.state.lock().unwrap().press_start(10.0) { "Start: running the last file for 10 s" } else { "No file to run." });
        l.clear();
    }
    // no keyboard (started in the background): keep answering
    loop {
        std::thread::sleep(std::time::Duration::from_secs(60));
    }
}
