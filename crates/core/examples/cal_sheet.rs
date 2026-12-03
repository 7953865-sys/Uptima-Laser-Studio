//! Write PiLight's galvo calibration sheet as a PDF: `cargo run -p pilight-core --example cal_sheet -- a4 out.pdf`
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let paper = a.get(1).map(String::as_str).unwrap_or("a4");
    let out = a.get(2).map(String::as_str).unwrap_or("calibration-sheet.pdf");
    let sheet = pilight_core::galvo_cal::Sheet::for_paper(paper);
    std::fs::write(out, pilight_core::galvo_cal::sheet_pdf(&sheet, paper)).unwrap();
    println!("{out}");
}
