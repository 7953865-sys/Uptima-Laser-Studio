//! Print an xTool binary G-code file (`.bgcode`) as text: `cargo run -p pilight-core --example bgdecode <file>`
fn main() {
    let p = std::env::args().nth(1).expect("bgdecode <file.bgcode>");
    let b = std::fs::read(&p).expect("read");
    print!("{}", pilight_core::xtool_gs::decode_bgcode(&b));
}
