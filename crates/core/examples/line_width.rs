//! Diagnostic: how wide and dark a burned vertical line is. Averages rows y0..y1 and
//! prints the column profile around x0..x1 plus the width below half depth.
//! Usage: line_width <photo> <x0> <x1> <y0> <y1>
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let g = image::open(&a[1]).unwrap().to_luma8();
    let p = |i: usize| a[i].parse::<u32>().unwrap();
    let (x0, x1, y0, y1) = (p(2), p(3), p(4), p(5));
    let col: Vec<f64> = (x0..x1).map(|x| (y0..y1).map(|y| g.get_pixel(x, y)[0] as f64).sum::<f64>() / (y1 - y0) as f64).collect();
    let bg = { let mut v = col.clone(); v.sort_by(|a, b| a.partial_cmp(b).unwrap()); v[v.len() * 4 / 5] };
    let min = col.iter().cloned().fold(f64::INFINITY, f64::min);
    let half = (bg + min) / 2.0;
    let width = col.iter().filter(|&&v| v < half).count();
    println!("background {bg:.0}, darkest {min:.0} (depth {:.0}), width below half-depth {width} px", bg - min);
}
