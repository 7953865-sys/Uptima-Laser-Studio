//! Ruida controllers (CO2 lasers): the byte scrambling every Ruida link uses.
//!
//! Every byte sent to a Ruida is scrambled: bits 7 and 0 swapped, XOR with a per-model "magic" byte, plus 1.
//! Most controllers use magic 0x88; some older ones 0x11 or 0x38. Over the network (UDP: app → laser port 50200,
//! laser → app port 40200) each packet the app sends starts with a 16-bit checksum (big-endian sum of the scrambled
//! bytes that follow); the laser answers each packet with one byte, 0xC6 (got it) or 0x46 (checksum wrong), and
//! sends scrambled data back when asked for it.
//!
//! Unscrambled, a command byte has its top bit set and the bytes that follow it don't, which is how the magic is
//! guessed from a recording.

/// The laser listens here (UDP).
pub const UDP_TO_LASER: u16 = 50200;
/// The laser answers to this port on the app's computer (UDP).
pub const UDP_FROM_LASER: u16 = 40200;
/// The packet acknowledgements (not scrambled).
pub const ACK: u8 = 0xC6;
pub const NAK: u8 = 0x46;
/// The magic bytes seen in Ruida controllers, most common first.
pub const MAGICS: [u8; 3] = [0x88, 0x11, 0x38];

fn swap_bits_7_0(b: u8) -> u8 {
    (b & 0x7E) | ((b >> 7) & 1) | ((b & 1) << 7)
}

pub fn scramble(b: u8, magic: u8) -> u8 {
    (swap_bits_7_0(b) ^ magic).wrapping_add(1)
}

pub fn unscramble(b: u8, magic: u8) -> u8 {
    swap_bits_7_0(b.wrapping_sub(1) ^ magic)
}

pub fn unscramble_all(data: &[u8], magic: u8) -> Vec<u8> {
    data.iter().map(|&b| unscramble(b, magic)).collect()
}

/// A UDP packet as the app sends it: checksum, then the scrambled commands.
pub fn udp_packet(commands: &[u8], magic: u8) -> Vec<u8> {
    let body: Vec<u8> = commands.iter().map(|&b| scramble(b, magic)).collect();
    let sum = body.iter().fold(0u16, |s, &b| s.wrapping_add(b as u16));
    let mut out = sum.to_be_bytes().to_vec();
    out.extend(body);
    out
}

/// Whether a UDP packet's checksum matches what follows it.
pub fn udp_checksum_ok(packet: &[u8]) -> bool {
    packet.len() > 2 && u16::from_be_bytes([packet[0], packet[1]]) == packet[2..].iter().fold(0u16, |s, &b| s.wrapping_add(b as u16))
}

/// Command bytes that often start what an app sends a Ruida (read/write a setting, keep-alive, moves, file
/// transfer, job start/stop): a guessed magic that turns packets into these is very likely right.
const COMMON_FIRST: [u8; 16] = [0xDA, 0xCC, 0xD8, 0xD9, 0xE8, 0xA5, 0x88, 0x89, 0xC9, 0xCA, 0xE7, 0xEB, 0xD7, 0xE6, 0xE5, 0xA8];

/// How Ruida-like a stretch of unscrambled bytes looks. Higher is better: a common command byte first, and the
/// many zero bytes of Ruida's 7-bit parameters (coordinates, addresses).
fn score(cmds: &[u8]) -> i64 {
    let Some(&first) = cmds.first() else { return 0 };
    let head = if COMMON_FIRST.contains(&first) { 6 } else if first >= 0x80 { 1 } else { -4 };
    head + cmds.iter().filter(|&&b| b == 0).count() as i64
}

/// The magic that makes the app's packets (bodies, checksum removed) read as Ruida commands: the known ones first,
/// then any other byte if one fits clearly better.
pub fn guess_magic<'a>(bodies: impl IntoIterator<Item = &'a [u8]> + Clone) -> u8 {
    let total = |m: u8| -> i64 { bodies.clone().into_iter().map(|b| score(&unscramble_all(b, m))).sum() };
    let mut best = (MAGICS[0], total(MAGICS[0]));
    for m in MAGICS[1..].iter().copied().chain((0..=255u8).filter(|m| !MAGICS.contains(m))) {
        let t = total(m);
        // an unknown magic has to win clearly
        let margin = if MAGICS.contains(&m) { 0 } else { 4 };
        if t > best.1 + margin {
            best = (m, t);
        }
    }
    best.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unscramble_undoes_scramble_for_every_byte_and_magic() {
        for m in 0..=255u8 {
            for b in 0..=255u8 {
                assert_eq!(unscramble(scramble(b, m), m), b);
            }
        }
    }

    #[test]
    fn checksum_and_magic_from_packets() {
        // a few typical commands: read a setting (DA 00 …), move (88 …), keep-alive (CC)
        let cmds: [&[u8]; 4] = [&[0xDA, 0x00, 0x05, 0x7E], &[0xDA, 0x00, 0x00, 0x04], &[0x88, 0x00, 0x00, 0x01, 0x20, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00], &[0xCC]];
        for magic in MAGICS {
            let packets: Vec<Vec<u8>> = cmds.iter().map(|c| udp_packet(c, magic)).collect();
            assert!(packets.iter().all(|p| udp_checksum_ok(p)));
            let bodies: Vec<&[u8]> = packets.iter().map(|p| &p[2..]).collect();
            assert_eq!(guess_magic(bodies.iter().copied()), magic, "magic {magic:#x}");
            assert_eq!(unscramble_all(&packets[0][2..], magic), cmds[0]);
        }
    }
}
