//! Reading a network recording made by the system's own `tcpdump` (a .pcap file): what an app and the laser at one
//! address said to each other, put back in order, in the same form the recorder's proxies write.

use std::collections::{BTreeMap, HashMap};
use std::net::Ipv4Addr;

/// One piece of a conversation, in the order it was said.
#[derive(Debug, PartialEq)]
pub struct Piece {
    /// seconds since 1970
    pub at: f64,
    /// 1, 2, 3…: each connection the app made (UDP: each port it used)
    pub conn: u64,
    /// the laser's port
    pub port: u16,
    pub to_laser: bool,
    pub data: Vec<u8>,
    /// bytes the recording missed just before this piece
    pub missed: usize,
}

/// One direction of a TCP connection: what's been said, and pieces that came early.
#[derive(Default)]
struct Half {
    next: Option<u32>,
    early: BTreeMap<u32, (f64, Vec<u8>)>,
}

impl Half {
    /// The bytes that now follow on, with any that came early. `force`: don't wait any longer for what's missing.
    fn take(&mut self, at: f64, seq: u32, data: &[u8], force: bool, out: &mut Vec<(f64, Vec<u8>, usize)>) {
        let next = *self.next.get_or_insert(seq);
        if !data.is_empty() {
            self.early.entry(seq).and_modify(|e| if e.1.len() < data.len() { *e = (at, data.to_vec()) }).or_insert((at, data.to_vec()));
        }
        let mut next = next;
        loop {
            // the earliest piece still waiting, by how far it is from where we are (numbers wrap round)
            let Some(&s) = self.early.keys().min_by_key(|&&s| s.wrapping_sub(next) as i32) else { break };
            let ahead = s.wrapping_sub(next) as i32;
            if ahead > 0 && !force && self.early.len() < 64 {
                break;
            }
            let (t, d) = self.early.remove(&s).unwrap();
            // sent again: only what's new
            let skip = if ahead < 0 { ahead.unsigned_abs() as usize } else { 0 };
            if skip >= d.len() {
                continue;
            }
            next = s.wrapping_add(d.len() as u32);
            out.push((t, d[skip..].to_vec(), ahead.max(0) as usize));
        }
        self.next = Some(next);
    }
}

struct Flow {
    conn: u64,
    laser_port: u16,
    /// to the laser, from the laser
    halves: [Half; 2],
}

/// Everything in the recording between this computer and the laser at `laser`.
pub fn read(b: &[u8], laser: Ipv4Addr) -> Result<Vec<Piece>, String> {
    let bad = || "The network recording isn't readable.".to_string();
    let magic = b.get(..4).ok_or_else(bad)?;
    let (little, nanos) = match magic {
        [0xd4, 0xc3, 0xb2, 0xa1] => (true, false),
        [0x4d, 0x3c, 0xb2, 0xa1] => (true, true),
        [0xa1, 0xb2, 0xc3, 0xd4] => (false, false),
        [0xa1, 0xb2, 0x3c, 0x4d] => (false, true),
        _ => return Err(bad()),
    };
    let u32at = |i: usize| -> Option<u32> {
        let x: [u8; 4] = b.get(i..i + 4)?.try_into().ok()?;
        Some(if little { u32::from_le_bytes(x) } else { u32::from_be_bytes(x) })
    };
    let link = u32at(20).ok_or_else(bad)? & 0xffff;
    let mut out: Vec<Piece> = Vec::new();
    let mut flows: HashMap<(bool, u16, u16), Flow> = HashMap::new();
    let mut conns = 0u64;
    let mut i = 24;
    // the last packet may be cut short (the recording stopped while it was written)
    while let (Some(sec), Some(frac), Some(len)) = (u32at(i), u32at(i + 4), u32at(i + 8)) {
        let Some(p) = b.get(i + 16..i + 16 + len as usize) else { break };
        i += 16 + len as usize;
        let at = sec as f64 + frac as f64 / if nanos { 1e9 } else { 1e6 };
        let Some((from, to, proto, body)) = ipv4(p, link) else { continue };
        let to_laser = to == laser;
        if !to_laser && from != laser {
            continue;
        }
        let Some(ports) = body.get(..4) else { continue };
        let (sp, dp) = (u16::from_be_bytes([ports[0], ports[1]]), u16::from_be_bytes([ports[2], ports[3]]));
        let (app_port, laser_port) = if to_laser { (sp, dp) } else { (dp, sp) };
        let tcp = match proto {
            6 => true,
            17 => false,
            _ => continue,
        };
        let key = (tcp, app_port, laser_port);
        let side = usize::from(!to_laser);
        if tcp {
            let (Some(head), Some(&flags)) = (body.get(12).map(|x| (x >> 4) as usize * 4), body.get(13)) else { continue };
            let seq = u32::from_be_bytes(body[4..8].try_into().unwrap());
            let data = body.get(head..).unwrap_or(&[]);
            let syn = flags & 2 != 0;
            // the app opening a connection again from the same port: a new one
            let again = syn && to_laser && flows.get(&key).is_some_and(|f| f.halves[0].next != Some(seq.wrapping_add(1)));
            if again || !flows.contains_key(&key) {
                if let Some(mut f) = flows.remove(&key) {
                    finish(&mut f, &mut out);
                }
                conns += 1;
                flows.insert(key, Flow { conn: conns, laser_port, halves: Default::default() });
            }
            let f = flows.get_mut(&key).unwrap();
            if syn {
                f.halves[side].next = Some(seq.wrapping_add(1));
                continue;
            }
            let mut got = Vec::new();
            f.halves[side].take(at, seq, data, false, &mut got);
            out.extend(got.into_iter().map(|(at, data, missed)| Piece { at, conn: f.conn, port: laser_port, to_laser, data, missed }));
        } else {
            let Some(data) = body.get(8..).filter(|d| !d.is_empty()) else { continue };
            let f = flows.entry(key).or_insert_with(|| {
                conns += 1;
                Flow { conn: conns, laser_port, halves: Default::default() }
            });
            out.push(Piece { at, conn: f.conn, port: laser_port, to_laser, data: data.to_vec(), missed: 0 });
        }
    }
    let mut left: Vec<Flow> = flows.into_values().collect();
    left.iter_mut().for_each(|f| finish(f, &mut out));
    out.sort_by(|a, b| a.at.total_cmp(&b.at));
    Ok(out)
}

/// What was still waiting for a piece the recording never got.
fn finish(f: &mut Flow, out: &mut Vec<Piece>) {
    for (side, h) in f.halves.iter_mut().enumerate() {
        let Some(next) = h.next else { continue };
        let mut got = Vec::new();
        h.take(0.0, next, &[], true, &mut got);
        out.extend(got.into_iter().map(|(at, data, missed)| Piece { at, conn: f.conn, port: f.laser_port, to_laser: side == 0, data, missed }));
    }
}

/// The IPv4 packet in a recorded frame: from, to, protocol and what it carries.
fn ipv4(p: &[u8], link: u32) -> Option<(Ipv4Addr, Ipv4Addr, u8, &[u8])> {
    let ip = match link {
        // Ethernet and Wi-Fi (with or without a VLAN tag)
        1 => match p.get(12..14)? {
            [8, 0] => p.get(14..)?,
            [0x81, 0] if p.get(16..18)? == [8, 0] => p.get(18..)?,
            _ => return None,
        },
        // this computer itself, and VPNs
        0 | 108 => p.get(4..)?,
        12 | 101 => p,
        _ => return None,
    };
    if ip.first()? >> 4 != 4 {
        return None;
    }
    let head = (ip[0] & 15) as usize * 4;
    let total = u16::from_be_bytes([*ip.get(2)?, *ip.get(3)?]) as usize;
    // 0: the network card splits it up later
    let end = if total == 0 { ip.len() } else { total.min(ip.len()) };
    // a later part of a split packet has no port numbers of its own
    if u16::from_be_bytes([*ip.get(6)?, *ip.get(7)?]) & 0x1fff != 0 {
        return None;
    }
    let a = |i: usize| Some(Ipv4Addr::new(*ip.get(i)?, *ip.get(i + 1)?, *ip.get(i + 2)?, *ip.get(i + 3)?));
    Some((a(12)?, a(16)?, *ip.get(9)?, ip.get(head..end)?))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    const APP: [u8; 4] = [192, 168, 1, 5];
    pub const LASER: [u8; 4] = [192, 168, 1, 50];

    fn ip(from: [u8; 4], to: [u8; 4], proto: u8, body: &[u8]) -> Vec<u8> {
        let mut p = vec![0u8; 12];
        p.extend([8, 0, 0x45, 0]);
        p.extend((20 + body.len() as u16).to_be_bytes());
        p.extend([0, 0, 0, 0, 64, proto, 0, 0]);
        p.extend(from);
        p.extend(to);
        p.extend(body);
        // short Ethernet frames are padded: the padding isn't data
        while p.len() < 60 {
            p.push(0xEE);
        }
        p
    }

    /// A TCP packet between the app's port 50001 and the laser's `port`.
    pub fn tcp(to_laser: bool, port: u16, seq: u32, flags: u8, data: &[u8]) -> Vec<u8> {
        let (s, d) = if to_laser { (50001, port) } else { (port, 50001) };
        let mut b = [s.to_be_bytes(), d.to_be_bytes()].concat();
        b.extend(seq.to_be_bytes());
        b.extend([0, 0, 0, 0, 0x50, flags, 0, 0, 0, 0, 0, 0]);
        b.extend(data);
        if to_laser { ip(APP, LASER, 6, &b) } else { ip(LASER, APP, 6, &b) }
    }

    pub fn file(packets: &[Vec<u8>]) -> Vec<u8> {
        let mut f = vec![0xd4, 0xc3, 0xb2, 0xa1, 2, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0, 1, 0, 0, 0];
        for (i, p) in packets.iter().enumerate() {
            for v in [1000 + i as u32, 500_000, p.len() as u32, p.len() as u32] {
                f.extend(v.to_le_bytes());
            }
            f.extend(p);
        }
        f
    }

    fn said(f: &[u8]) -> Vec<(bool, String, usize)> {
        read(f, LASER.into()).unwrap().into_iter().map(|p| (p.to_laser, String::from_utf8(p.data).unwrap(), p.missed)).collect()
    }

    #[test]
    fn a_conversation_is_put_back_in_order() {
        let start = u32::MAX - 3; // the numbering wraps round in the middle
        let f = file(&[
            tcp(true, 23, start, 2, b""),
            tcp(false, 23, 7, 0x12, b""),
            tcp(true, 23, start.wrapping_add(1), 0x18, b"G0X1\n"),
            tcp(true, 23, start.wrapping_add(11), 0x18, b"G0X3\n"), // early
            tcp(true, 23, start.wrapping_add(6), 0x18, b"G0X2\n"),
            tcp(true, 23, start.wrapping_add(1), 0x18, b"G0X1\n"), // sent again
            tcp(false, 23, 8, 0x18, b"ok\r\n"),
        ]);
        let mut s = said(&f);
        s.sort_by_key(|x| !x.0);
        assert_eq!(s.iter().filter(|x| x.0).map(|x| x.1.as_str()).collect::<String>().len(), 15);
        assert!(s.iter().all(|x| x.2 == 0));
        assert_eq!(s.last().unwrap().1, "ok\r\n");
    }

    #[test]
    fn a_hole_is_said_and_other_machines_are_left_out() {
        let mut other = tcp(true, 23, 1, 0x18, b"secret");
        other[33] = 99; // to 192.168.1.99
        let f = file(&[other, tcp(true, 23, 100, 0x18, b"one"), tcp(true, 23, 110, 0x18, b"two")]);
        assert_eq!(said(&f), [(true, "one".into(), 0), (true, "two".into(), 7)]);
    }

    #[test]
    fn udp_and_a_cut_off_end() {
        let mut b = [40200u16.to_be_bytes(), 50200u16.to_be_bytes(), 12u16.to_be_bytes(), [0, 0]].concat();
        b.extend(b"ping");
        let mut f = file(&[ip(APP, LASER, 17, &b), tcp(true, 23, 1, 0x18, b"lost")]);
        f.truncate(f.len() - 5);
        let p = read(&f, LASER.into()).unwrap();
        assert_eq!((p.len(), p[0].port, p[0].data.as_slice()), (1, 50200, &b"ping"[..]));
        assert!(read(b"nonsense", LASER.into()).is_err());
    }
}
