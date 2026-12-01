//! Diagnostic: red-dot photos at the camera-survey beam positions, with the bed
//! raised to V, saving every photo. Laser stays off.
//! Usage: v2-survey2 <host> <out-dir> <V>
use std::time::Duration;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (host, dir) = (&a[1], &a[2]);
    let v: f64 = a[3].parse().unwrap();
    std::fs::create_dir_all(dir).unwrap();
    let home = std::env::var("HOME").unwrap();
    let tokens = format!("{home}/Library/Application Support/com.stevemakeseverything.pilight/xtool-pairing.json");
    let saved = std::fs::read_to_string(&tokens).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|j| j.get(host.as_str()).and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
    let mut c = xtool::v2::XtoolV2::connect(host).expect("connect");
    c.pair(&saved, Duration::from_secs(60), |m| println!("{m}"), || false).expect("pair");
    c.move_v(v).expect("raise bed");
    for (i, (bx, by)) in [(34.0, 110.0), (91.0, 105.0), (150.0, 100.0), (62.0, 130.0)].into_iter().enumerate() {
        c.red_dot(true).unwrap();
        let on = c.move_xy(bx, by).and_then(|_| c.snap_photo_opts("far", false));
        c.red_dot(false).unwrap();
        let off = c.snap_photo_opts("far", false);
        if let Err(e) = &on { println!("r{}: dot-on photo failed: {e}", i + 1); }
        if let Err(e) = &off { println!("r{}: dot-off photo failed: {e}", i + 1); }
        if let (Ok(on), Ok(off)) = (on, off) {
            std::fs::write(format!("{dir}/r{}-on.jpg", i + 1), on).unwrap();
            std::fs::write(format!("{dir}/r{}-off.jpg", i + 1), off).unwrap();
            println!("r{}: beam {bx},{by}", i + 1);
        }
    }
    c.move_v(0.0).expect("lower bed");
    println!("bed lowered");
}
