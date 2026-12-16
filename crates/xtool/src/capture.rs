//! Logging proxy for learning an xTool machine's network protocol from your
//! own traffic. It listens on the machine's ports, forwards every connection
//! to the real machine, and records what each side sends.
//!
//! Connections that start with a TLS handshake are terminated with a
//! throw-away self-signed certificate and re-encrypted towards the machine
//! (which is not certificate-checked — it's your own device on your LAN), so
//! the log holds the decrypted bytes. Plain connections are forwarded as-is.
//!
//! The log is JSON Lines: {"t","conn","port","tls","dir":"c2m"|"m2c"|"info","b64"|"msg"}

use std::fs::File;
use std::io::{self, ErrorKind, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use base64::Engine;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, ClientConnection, DigitallySignedStruct, ServerConfig, ServerConnection, SignatureScheme};

pub struct Log {
    file: Mutex<File>,
    start: Instant,
    /// bytes recorded so far (both directions), for a progress display
    pub bytes: AtomicU64,
    /// connections the app made through the recorder
    pub conns: AtomicU64,
}

impl Log {
    pub fn create(path: &str) -> io::Result<Arc<Log>> {
        Ok(Arc::new(Log { file: Mutex::new(File::create(path)?), start: Instant::now(), bytes: AtomicU64::new(0), conns: AtomicU64::new(0) }))
    }
    fn write(&self, conn: u64, port: u16, tls: bool, dir: &str, data: &[u8]) {
        self.bytes.fetch_add(data.len() as u64, Ordering::Relaxed);
        let b64 = base64::engine::general_purpose::STANDARD.encode(data);
        let line = format!(
            "{{\"t\":{:.4},\"conn\":{conn},\"port\":{port},\"tls\":{tls},\"dir\":\"{dir}\",\"b64\":\"{b64}\"}}\n",
            self.start.elapsed().as_secs_f64()
        );
        let _ = self.file.lock().unwrap().write_all(line.as_bytes());
    }
    /// Record bytes from a link that isn't one of this module's proxies (PiLight's USB serial bridge).
    pub fn record(&self, conn: u64, port: u16, dir: &str, data: &[u8]) {
        self.write(conn, port, false, dir, data);
    }
    pub fn info(&self, conn: u64, port: u16, msg: &str) {
        let line = format!(
            "{{\"t\":{:.4},\"conn\":{conn},\"port\":{port},\"dir\":\"info\",\"msg\":{}}}\n",
            self.start.elapsed().as_secs_f64(),
            serde_json::Value::String(msg.to_string())
        );
        let _ = self.file.lock().unwrap().write_all(line.as_bytes());
        eprintln!("[{port}#{conn}] {msg}");
    }
}

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// Accepts any certificate: only used towards the user's own machine.
#[derive(Debug)]
struct AnyCert(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyCert {
    fn verify_server_cert(&self, _: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }
    fn verify_tls13_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

pub struct Tls {
    server: Arc<ServerConfig>,
    client: Arc<ClientConfig>,
}

impl Tls {
    pub fn new() -> Result<Self, String> {
        let ck = rcgen::generate_simple_self_signed(vec!["xtool.local".into(), "localhost".into()]).map_err(|e| e.to_string())?;
        let cert = ck.cert.der().clone();
        let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(ck.key_pair.serialize_der()));
        let server = ServerConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()
            .map_err(|e| e.to_string())?
            .with_no_client_auth()
            .with_single_cert(vec![cert], key)
            .map_err(|e| e.to_string())?;
        let client = ClientConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()
            .map_err(|e| e.to_string())?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AnyCert(provider())))
            .with_no_client_auth();
        Ok(Tls { server: Arc::new(server), client: Arc::new(client) })
    }
}

/// Client config that accepts any server certificate — for talking to your
/// own LAN devices (and tests); never use it for internet services.
pub fn insecure_client_config() -> Arc<ClientConfig> {
    Arc::new(
        ClientConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()
            .expect("tls versions")
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AnyCert(provider())))
            .with_no_client_auth(),
    )
}

/// Self-signed server config (tests / virtual lasers).
pub fn self_signed_server_config() -> Arc<ServerConfig> {
    Tls::new().expect("tls").server
}

static CONN: AtomicU64 = AtomicU64::new(1);

/// Listen on `listen:port`, forwarding to `machine:port`. Runs forever.
pub fn proxy_port(listen: &str, port: u16, machine: String, tls: Arc<Tls>, log: Arc<Log>) -> io::Result<()> {
    let l = TcpListener::bind((listen, port))?;
    proxy_listener(l, port, machine, port, tls, log)
}

/// Forward every connection on `l` to `machine:upstream_port`, logging as `port`.
pub fn proxy_listener(l: TcpListener, port: u16, machine: String, upstream_port: u16, tls: Arc<Tls>, log: Arc<Log>) -> io::Result<()> {
    proxy_until(l, port, machine, upstream_port, tls, log, Arc::new(std::sync::atomic::AtomicBool::new(false)), None, false)
}

/// `proxy_listener` that returns once `stop` is set. With `src_ports`, connections to the machine are made from
/// a source port in that range (PiLight's built-in recorder: the redirect only catches the usual ephemeral ports,
/// so the recorder's own link to the laser goes straight through).
#[allow(clippy::too_many_arguments)]
/// `here_only`: turn away connections from other computers. Only a listener on every address can get any: one on
/// 127.0.0.1 takes them all, as a redirected connection comes from this computer's network address, not 127.0.0.1.
pub fn proxy_until(
    l: TcpListener, port: u16, machine: String, upstream_port: u16, tls: Arc<Tls>, log: Arc<Log>,
    stop: Arc<std::sync::atomic::AtomicBool>, src_ports: Option<(u16, u16)>, here_only: bool,
) -> io::Result<()> {
    log.info(0, port, &format!("listening on {} → {machine}:{upstream_port}", l.local_addr()?));
    let here_only = here_only && l.local_addr()?.ip().is_unspecified();
    l.set_nonblocking(true)?;
    while !stop.load(Ordering::Relaxed) {
        let client = match l.accept() {
            Ok((_, from)) if here_only && !from.ip().is_loopback() => continue,
            Ok((c, _)) => c,
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(50));
                continue;
            }
            Err(_) => continue,
        };
        client.set_nonblocking(false).ok();
        log.conns.fetch_add(1, Ordering::Relaxed);
        let (machine, tls, log) = (machine.clone(), tls.clone(), log.clone());
        thread::spawn(move || {
            let id = CONN.fetch_add(1, Ordering::Relaxed);
            if let Err(e) = handle(id, port, upstream_port, client, &machine, &tls, &log, src_ports) {
                log.info(id, port, &format!("connection ended: {e}"));
            }
        });
    }
    Ok(())
}

/// Connect to the machine, from a source port in `range` when given.
fn connect_upstream(machine: &str, port: u16, range: Option<(u16, u16)>) -> io::Result<TcpStream> {
    let Some((lo, hi)) = range else { return TcpStream::connect((machine, port)) };
    use std::net::ToSocketAddrs;
    let to = (machine, port).to_socket_addrs()?.find(|a| a.is_ipv4()).ok_or_else(|| io::Error::other("no IPv4 address"))?;
    let mut last = io::Error::other("no free source port");
    for p in lo..=hi {
        let s = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, Some(socket2::Protocol::TCP))?;
        s.set_reuse_address(true).ok();
        if let Err(e) = s.bind(&std::net::SocketAddr::from(([0, 0, 0, 0], p)).into()) {
            last = e;
            continue;
        }
        match s.connect_timeout(&to.into(), Duration::from_secs(5)) {
            Ok(()) => return Ok(s.into()),
            Err(e) if e.kind() == ErrorKind::AddrInUse || e.kind() == ErrorKind::AddrNotAvailable => last = e,
            Err(e) => return Err(e),
        }
    }
    Err(last)
}

#[allow(clippy::too_many_arguments)]
fn handle(id: u64, port: u16, upstream_port: u16, client: TcpStream, machine: &str, tls: &Tls, log: &Log, src_ports: Option<(u16, u16)>) -> io::Result<()> {
    let peer = client.peer_addr().map(|a| a.to_string()).unwrap_or_default();
    let upstream = connect_upstream(machine, upstream_port, src_ports)?;
    client.set_nodelay(true).ok();
    upstream.set_nodelay(true).ok();
    let mut first = [0u8; 1];
    client.set_read_timeout(Some(Duration::from_secs(3)))?;
    let n = client.peek(&mut first).unwrap_or(0);
    client.set_read_timeout(None)?;
    let is_tls = n == 1 && first[0] == 0x16;
    log.info(id, port, &format!("new connection from {peer} ({})", if is_tls { "TLS" } else { "plain" }));
    if is_tls {
        let sc = ServerConnection::new(tls.server.clone()).map_err(|e| io::Error::other(e.to_string()))?;
        let name = ServerName::try_from(machine.to_string()).map_err(|e| io::Error::other(e.to_string()))?;
        let cc = ClientConnection::new(tls.client.clone(), name).map_err(|e| io::Error::other(e.to_string()))?;
        let mut a = Tls1 { conn: rustls::Connection::Server(sc), sock: client };
        let mut b = Tls1 { conn: rustls::Connection::Client(cc), sock: upstream };
        a.sock.set_nonblocking(true)?;
        b.sock.set_nonblocking(true)?;
        pump_tls(id, port, &mut a, &mut b, log)
    } else {
        let (c2, u2) = (client.try_clone()?, upstream.try_clone()?);
        let la = (id, port);
        let t = thread::scope(|s| {
            let h = s.spawn(|| copy(la, client, u2, "c2m", log));
            let r = copy(la, upstream, c2, "m2c", log);
            let _ = h.join();
            r
        });
        t
    }
}

fn copy((id, port): (u64, u16), mut from: TcpStream, mut to: TcpStream, dir: &str, log: &Log) -> io::Result<()> {
    let mut buf = [0u8; 16384];
    loop {
        let n = match from.read(&mut buf) {
            Ok(0) | Err(_) => {
                let _ = to.shutdown(Shutdown::Write);
                return Ok(());
            }
            Ok(n) => n,
        };
        log.write(id, port, false, dir, &buf[..n]);
        to.write_all(&buf[..n])?;
    }
}

fn would_block(e: &io::Error) -> bool {
    matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)
}

/// One TLS connection driven by hand on a non-blocking socket, so decrypted
/// data that rustls has already buffered is always delivered.
struct Tls1 {
    conn: rustls::Connection,
    sock: TcpStream,
}

impl Tls1 {
    /// Pull TLS records from the socket and return any plaintext. `Ok(None)` = closed.
    /// Decrypted data is taken out after every read: rustls holds only ~16 KB of
    /// plaintext, and reading more records before draining it failed and stalled
    /// big transfers (camera photos stopped after 16 KB, 2026-12-01).
    fn pull(&mut self, out: &mut Vec<u8>) -> io::Result<Option<()>> {
        let mut closed = false;
        loop {
            match self.conn.read_tls(&mut self.sock) {
                Ok(0) => closed = true,
                Ok(_) => {
                    self.conn.process_new_packets().map_err(|e| io::Error::other(e.to_string()))?;
                }
                Err(e) if would_block(&e) => {}
                Err(e) => return Err(e),
            }
            if self.drain(out)? {
                closed = true;
            }
            if closed || !self.sock_has_more() {
                break;
            }
        }
        Ok(if closed && out.is_empty() { None } else { Some(()) })
    }
    /// Move all decrypted bytes into `out`; true if the peer closed.
    fn drain(&mut self, out: &mut Vec<u8>) -> io::Result<bool> {
        let mut buf = [0u8; 16384];
        loop {
            match self.conn.reader().read(&mut buf) {
                Ok(0) => return Ok(true),
                Ok(n) => out.extend_from_slice(&buf[..n]),
                Err(e) if would_block(&e) => return Ok(false),
                Err(e) if e.kind() == ErrorKind::UnexpectedEof => return Ok(true),
                Err(e) => return Err(e),
            }
        }
    }
    /// Whether more bytes are waiting on the (non-blocking) socket.
    fn sock_has_more(&self) -> bool {
        let mut b = [0u8; 1];
        matches!(self.sock.peek(&mut b), Ok(n) if n > 0)
    }
    /// Queue `data` for this side, sending as rustls's outgoing buffer fills: writing a
    /// 1 MB camera-photo packet in one go failed with "failed to write whole buffer"
    /// and dropped the connection (2026-12-01).
    fn push(&mut self, mut data: &[u8]) -> io::Result<()> {
        while !data.is_empty() {
            let n = self.conn.writer().write(data)?;
            data = &data[n..];
            if n == 0 || self.conn.wants_write() {
                self.flush()?;
            }
        }
        Ok(())
    }
    fn flush(&mut self) -> io::Result<()> {
        while self.conn.wants_write() {
            match self.conn.write_tls(&mut self.sock) {
                Ok(_) => {}
                Err(e) if would_block(&e) => {
                    thread::sleep(Duration::from_millis(1));
                }
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }
}

fn pump_tls(id: u64, port: u16, a: &mut Tls1, b: &mut Tls1, log: &Log) -> io::Result<()> {
    loop {
        b.flush()?; // drives the upstream handshake too
        a.flush()?;
        let mut idle = true;
        let mut data = Vec::new();
        if a.pull(&mut data)?.is_none() {
            log.info(id, port, "app closed the connection");
            return Ok(());
        }
        if !data.is_empty() {
            log.write(id, port, true, "c2m", &data);
            b.push(&data)?;
            idle = false;
        }
        let mut data = Vec::new();
        if b.pull(&mut data)?.is_none() {
            log.info(id, port, "machine closed the connection");
            return Ok(());
        }
        if !data.is_empty() {
            log.write(id, port, true, "m2c", &data);
            a.push(&data)?;
            idle = false;
        }
        if idle {
            thread::sleep(Duration::from_millis(1));
        }
    }
}

// the redirect is a Mac's; Windows refuses a connection from the network address to 127.0.0.1
#[cfg(all(test, not(windows)))]
mod redirected {
    use super::*;

    /// The system's redirect hands over the app's connection with this computer's network address on it. It has to
    /// go through (2026-12-16: xTool Studio couldn't connect while recording).
    #[test]
    fn a_connection_from_this_computers_network_address_goes_through() {
        let probe = std::net::UdpSocket::bind("0.0.0.0:0").unwrap();
        let Some(me) = probe.connect("192.0.2.1:9").ok().and_then(|_| probe.local_addr().ok()).map(|a| a.ip()) else { return };
        if me.is_loopback() || me.is_unspecified() {
            return; // no network here
        }
        let laser = TcpListener::bind("127.0.0.1:0").unwrap();
        let up = laser.local_addr().unwrap().port();
        thread::spawn(move || {
            let (mut s, _) = laser.accept().unwrap();
            let mut b = [0u8; 4];
            s.read_exact(&mut b).unwrap();
            s.write_all(b"pong").unwrap();
        });
        let file = std::env::temp_dir().join(format!("pilight-redirected-{}.jsonl", std::process::id()));
        let log = Log::create(&file.to_string_lossy()).unwrap();
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let to = l.local_addr().unwrap();
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (tls, st) = (Arc::new(Tls::new().unwrap()), stop.clone());
        let t = thread::spawn(move || proxy_until(l, up, "127.0.0.1".into(), up, tls, log, st, None, true));
        let app = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None).unwrap();
        app.bind(&std::net::SocketAddr::new(me, 0).into()).unwrap();
        app.connect(&to.into()).unwrap();
        let mut app: TcpStream = app.into();
        app.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        app.write_all(b"ping").unwrap();
        let mut b = [0u8; 4];
        let got = app.read_exact(&mut b);
        stop.store(true, Ordering::Relaxed);
        let _ = t.join();
        let _ = std::fs::remove_file(&file);
        got.unwrap();
        assert_eq!(&b, b"pong");
    }
}
