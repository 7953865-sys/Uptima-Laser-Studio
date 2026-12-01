//! The capture proxy must record readable traffic for plain HTTP and for TLS
//! WebSockets, and the analyser must decode it.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use rustls::pki_types::ServerName;
use rustls::{ClientConnection, ServerConnection, StreamOwned};
use xtool::capture::{insecure_client_config, proxy_listener, self_signed_server_config, Log, Tls};

fn tmp(name: &str) -> String {
    let d = std::env::temp_dir().join(format!("pilight-capture-{}-{name}", std::process::id()));
    d.to_string_lossy().into_owned()
}

fn start_proxy(upstream_port: u16, log_path: &str) -> (String, Arc<Log>) {
    let log = Log::create(log_path).unwrap();
    let tls = Arc::new(Tls::new().unwrap());
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = l.local_addr().unwrap().to_string();
    let lg = log.clone();
    thread::spawn(move || proxy_listener(l, 28900, "127.0.0.1".into(), upstream_port, tls, lg));
    (addr, log)
}

#[test]
fn plain_http_is_recorded() {
    // virtual D1 as the "machine"
    let m = TcpListener::bind("127.0.0.1:0").unwrap();
    let mport = m.local_addr().unwrap().port();
    thread::spawn(move || xtool::virtual_d1::serve(m, xtool::virtual_d1::new_state(430.0, 400.0), 100.0));
    let path = tmp("plain.jsonl");
    let (proxy, _log) = start_proxy(mport, &path);
    let c = xtool::XtoolD::new(&proxy);
    c.ping().unwrap();
    c.start_job("G90\nM5\nG0 X1 Y1\n").unwrap();
    thread::sleep(Duration::from_millis(200));
    let (_, report) = xtool::analyze::analyze(&std::fs::read_to_string(&path).unwrap());
    assert!(report.contains("HTTP GET /ping"), "{report}");
    assert!(report.contains("HTTP POST /cnc/data?filetype=1"), "{report}");
    assert!(report.contains("HTTP GET /read?file="), "{report}");
    assert!(report.contains(r#"JSON {"result":"ok"}"#), "{report}");
}

fn ws_frame(payload: &[u8], mask: Option<[u8; 4]>) -> Vec<u8> {
    let mut f = vec![0x82];
    let m = if mask.is_some() { 0x80 } else { 0 };
    if payload.len() < 126 {
        f.push(m | payload.len() as u8);
    } else {
        f.push(m | 126);
        f.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    }
    match mask {
        Some(k) => {
            f.extend_from_slice(&k);
            f.extend(payload.iter().enumerate().map(|(i, b)| b ^ k[i % 4]));
        }
        None => f.extend_from_slice(payload),
    }
    f
}

#[test]
fn tls_websocket_is_decrypted_and_decoded() {
    // a TLS WebSocket "machine" that upgrades, then echoes a reply frame
    let m = TcpListener::bind("127.0.0.1:0").unwrap();
    let mport = m.local_addr().unwrap().port();
    let server_cfg = self_signed_server_config();
    thread::spawn(move || {
        let (sock, _) = m.accept().unwrap();
        let mut s = StreamOwned::new(ServerConnection::new(server_cfg).unwrap(), sock);
        let mut buf = vec![0u8; 4096];
        let mut req = Vec::new();
        while !req.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = s.read(&mut buf).unwrap();
            req.extend_from_slice(&buf[..n]);
        }
        s.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n").unwrap();
        let n = s.read(&mut buf).unwrap();
        assert!(n > 0);
        let reply = [&[0xBAu8, 0xBE, 0, 0, 30, 4, 0x12, 0x34, 0x56, 0x78][..], br#"{"type":"response","code":200}"#].concat();
        s.write_all(&ws_frame(&reply, None)).unwrap();
        s.flush().unwrap();
        thread::sleep(Duration::from_millis(300));
    });
    let path = tmp("tls.jsonl");
    let (proxy, _log) = start_proxy(mport, &path);
    // the "app": a TLS client talking to the proxy
    let sock = TcpStream::connect(&proxy).unwrap();
    let mut c = StreamOwned::new(ClientConnection::new(insecure_client_config(), ServerName::try_from("127.0.0.1").unwrap()).unwrap(), sock);
    c.write_all(b"GET /websocket HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n").unwrap();
    c.flush().unwrap();
    // wait for the 101 before sending frames, like a real WebSocket client
    let mut got = Vec::new();
    let mut buf = [0u8; 4096];
    c.sock.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
    while !got.windows(4).any(|w| w == b"\r\n\r\n") {
        match c.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => got.extend_from_slice(&buf[..n]),
        }
    }
    assert!(got.starts_with(b"HTTP/1.1 101"), "no upgrade reply through the proxy: {:?}", String::from_utf8_lossy(&got));
    let req = [&[0xBAu8, 0xBE, 0, 0, 40, 4, 0xAA, 0xBB, 0xCC, 0xDD][..], br#"{"type":"request","url":"/v1/user/ping"}"#].concat();
    let req2 = [&[0xBAu8, 0xBE, 0, 0, 44, 4, 0x01, 0x02, 0x03, 0x04][..], br#"{"type":"request","url":"/v1/device/info"}"#].concat();
    // two frames back-to-back: the proxy must forward and record both
    c.write_all(&[ws_frame(&req, Some([1, 2, 3, 4])), ws_frame(&req2, Some([9, 8, 7, 6]))].concat()).unwrap();
    c.flush().unwrap();
    got.clear();
    while !got.windows(8).any(|w| w == b"response") {
        match c.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => got.extend_from_slice(&buf[..n]),
        }
    }
    assert!(got.windows(8).any(|w| w == b"response"), "client never got the reply through the proxy");
    thread::sleep(Duration::from_millis(100));
    let (_, report) = xtool::analyze::analyze(&std::fs::read_to_string(&path).unwrap());
    assert!(report.contains("(TLS)"), "{report}");
    assert!(report.contains("HTTP GET /websocket"), "{report}");
    assert!(report.contains("HTTP HTTP/1.1 101 Switching Protocols"), "{report}");
    assert!(report.contains(r#"header [ba be 00 00 28 04 aa bb cc dd] + JSON {"type":"request","url":"/v1/user/ping"}"#), "{report}");
    assert!(report.contains(r#"JSON {"code":200,"type":"response"}"#), "{report}");
    assert!(report.contains(r#"JSON {"type":"request","url":"/v1/device/info"}"#), "{report}");
}
