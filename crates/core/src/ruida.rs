//! Ruida controllers (CO2 lasers): the byte scrambling every Ruida link uses.
//!
//! Every byte sent to a Ruida is scrambled: bits 7 and 0 swapped, XOR with a per-model "magic" byte, plus 1.
//! Most controllers use magic 0x88; some older ones 0x11 or 0x38. Over the network (UDP: app → laser port 50200,
//! laser → app port 40200) each packet the app sends starts with a 16-bit checksum (big-endian sum of the scrambled
//! bytes that follow); the laser answers each packet with one byte, scrambled too (0xCC got it, 0xCF send it again,
//! 0xCD an error: 0xC6, 0xC5 and 0x46 on the wire with magic 0x88), and sends scrambled data back when asked for it.
//!
//! Unscrambled, a command byte has its top bit set and the bytes that follow it don't, which is how the magic is
//! guessed from a recording.

/// The laser listens here (UDP).
pub const UDP_TO_LASER: u16 = 50200;
/// The laser answers to this port on the app's computer (UDP).
pub const UDP_FROM_LASER: u16 = 40200;
/// The packet acknowledgements as they are on the wire with the usual magic, 0x88 (`reply` reads any).
pub const ACK: u8 = 0xC6;
pub const NAK: u8 = 0x46;
/// "Are you there?": answered with an acknowledgement, does nothing else.
pub const ENQ: u8 = 0xCE;
/// The longest packet's commands: Ruida takes 1472 bytes with the checksum, its own apps send about 1000.
pub const MAX_PACKET: usize = 1000;
/// The magic bytes seen in Ruida controllers, most common first.
pub const MAGICS: [u8; 3] = [0x88, 0x11, 0x38];

/// Every key seen, by the model its controller reports (the high half of `MEM_CARD`; from the public lists). More
/// than one model shares most of them.
pub const KEYS: [(u16, u8); 33] = [
    (0x6320, 0x11), (0x6302, 0x83), (0x6301, 0x88), (0x6300, 0x33), (0x2210, 0x16), (0x630B, 0x33), (0x6425, 0x88),
    (0x6501, 0x34), (0x6510, 0x88), (0x6511, 0x77), (0x6531, 0x77), (0x6512, 0x75), (0x6513, 0x99), (0x6514, 0x13), (0x651E, 0x60),
    (0x6533, 0x60), (0x651F, 0x76), (0x6530, 0x10), (0x6532, 0x10), (0x6920, 0xA1), (0x6811, 0x77), (0x690F, 0xA1),
    (0x6910, 0xA1), (0x6911, 0xA1), (0x6912, 0x88), (0x6930, 0x1A), (0x693F, 0x1A), (0x7230, 0x10), (0x7235, 0x10),
    (0x7236, 0x10), (0x7430, 0x10), (0x7930, 0x10), (0x9635, 0x38),
];

/// Values a Ruida gives when asked (`DA 00` + address).
pub const MEM_STATUS: u16 = 0x0400;
pub const MEM_X: u16 = 0x0421;
pub const MEM_Y: u16 = 0x0431;
pub const MEM_BED_X: u16 = 0x0026;
pub const MEM_BED_Y: u16 = 0x0036;
pub const MEM_CARD: u16 = 0x057E;
/// Bits of `MEM_STATUS`.
pub const STATUS_MOVING: i64 = 0x0100_0000;
pub const STATUS_JOB: i64 = 0x1;

/// The key this laser's settings give (`magic` option: two hex digits), or none: PiLight works it out on connecting.
pub fn key_of(m: &crate::Machine) -> Option<u8> {
    u8::from_str_radix(m.option("magic"), 16).ok()
}

/// What a laser's one-byte answer to a packet says.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Reply {
    Got,
    Again,
    Error,
    Alive,
}

pub fn reply(b: u8, magic: u8) -> Option<Reply> {
    match unscramble(b, magic) {
        0xCC => Some(Reply::Got),
        0xCF => Some(Reply::Again),
        0xCD => Some(Reply::Error),
        0xCE => Some(Reply::Alive),
        _ => None,
    }
}

/// The key a controller uses, from how it scrambled its "got it" byte. Only a key some Ruida is known to have.
pub fn key_from_ack(b: u8) -> Option<u8> {
    let k = b.wrapping_sub(1) ^ swap_bits_7_0(0xCC);
    KEYS.iter().any(|x| x.1 == k).then_some(k)
}

/// The command that asks for a value.
pub fn ask(mem: u16) -> [u8; 4] {
    [0xDA, 0x00, (mem >> 8) as u8, mem as u8]
}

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
    fn the_key_shows_in_the_acknowledgement() {
        for (_, k) in KEYS {
            assert_eq!(key_from_ack(scramble(0xCC, k)), Some(k));
            assert_eq!(reply(scramble(0xCC, k), k), Some(Reply::Got));
            // "send it again" and "error" are never taken for another laser's "got it"
            for c in [0xCFu8, 0xCD] {
                assert_eq!(key_from_ack(scramble(c, k)), None, "{k:#x} {c:#x}");
            }
        }
        assert_eq!(scramble(0xCC, 0x88), ACK);
        assert_eq!(scramble(0xCD, 0x88), NAK);
    }

    /// Looking for the key sends one byte scrambled with the usual one. Whatever key the controller has, that byte must
    /// not be a command that moves it, fires, starts or stops anything, or touches its files or settings. (With some
    /// keys it reads as "end of file", with no file open, or as a lone byte that is no command.)
    #[test]
    fn looking_for_the_key_does_nothing_on_any_controller() {
        let acts = [0x80, 0x88, 0x89, 0x8A, 0x8B, 0xA0, 0xA5, 0xA8, 0xA9, 0xAA, 0xAB, 0xC6, 0xC7, 0xC9, 0xCA, 0xD8, 0xD9, 0xDA, 0xE5, 0xE6, 0xE7, 0xE8, 0xEA, 0xEB, 0xF0, 0xF1, 0xF2];
        for (_, k) in KEYS {
            let seen = unscramble(scramble(ENQ, MAGICS[0]), k);
            assert!(!acts.contains(&seen), "key {k:#x} reads it as {seen:#x}");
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
