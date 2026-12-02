//! Harmless: connect to a V2 machine and ask what it is, without pairing (nothing shows on the laser).
//! Usage: cargo run -p xtool --example v2-info -- <host>
fn main() {
    let host = std::env::args().nth(1).expect("host");
    let mut c = xtool::v2::XtoolV2::connect(&host).expect("connect");
    for url in ["/v1/platform/device/machine-info", "/v1/user/auth-status"] {
        match c.request("GET", url, serde_json::json!({})) {
            Ok(v) => println!("{url}: {}", v.to_string().chars().take(900).collect::<String>()),
            Err(e) => println!("{url}: ERROR {e}"),
        }
    }
}
