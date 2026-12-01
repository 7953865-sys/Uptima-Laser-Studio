//! Diagnostic: find the red dot near an expected position.
//! Usage: dotnear on.jpg off.jpg x y r
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let on = image::open(&a[1]).unwrap().to_rgb8();
    let off = image::open(&a[2]).unwrap().to_rgb8();
    let p = |i: usize| a[i].parse::<f64>().unwrap();
    match pilight_core::xcam::find_dot_near(&on, &off, Some((p(3), p(4), p(5)))) {
        Some((x, y, s)) => println!("dot at ({x:.1},{y:.1}) strength {s:.0}"),
        None => println!("no dot"),
    }
}
