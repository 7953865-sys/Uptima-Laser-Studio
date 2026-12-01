//! Diagnostic: the camera survey, saving every photo. For each grid point:
//! dot on → photo, dot off → photo (no homing). Laser stays off.
//! Usage: cargo run -p xtool --example v2-survey -- <host> <out-dir> [bedW bedH]
use std::time::Duration;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let host = a.get(1).expect("host");
    let dir = a.get(2).expect("out dir");
    let bw: f64 = a.get(3).and_then(|s| s.parse().ok()).unwrap_or(615.0);
    let bh: f64 = a.get(4).and_then(|s| s.parse().ok()).unwrap_or(320.0);
    std::fs::create_dir_all(dir).unwrap();
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get(host.as_str()).and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false).expect("pair");
    let (ox, oy) = c.red_dot_offset().unwrap();
    println!("dot offset {ox:.2},{oy:.2}");
    let mut i = 0;
    for fy in [0.18, 0.5, 0.82] {
        for fx in [0.18, 0.5, 0.82] {
            i += 1;
            let (dx, dy) = (bw * fx, bh * fy);
            let (bx, by) = (dx - ox, dy - oy);
            c.red_dot(true).unwrap();
            let on = c.move_xy(bx, by).and_then(|_| c.snap_photo_opts("far", false));
            c.red_dot(false).unwrap();
            let off = c.snap_photo_opts("far", false);
            match (on, off) {
                (Ok(on), Ok(off)) => {
                    std::fs::write(format!("{dir}/p{i}-on.jpg"), on).unwrap();
                    std::fs::write(format!("{dir}/p{i}-off.jpg"), off).unwrap();
                    println!("p{i}: dot {dx:.1},{dy:.1}  beam {bx:.1},{by:.1}");
                }
                (a, b) => println!("p{i}: FAILED {:?} {:?}", a.err(), b.err()),
            }
        }
    }
}
