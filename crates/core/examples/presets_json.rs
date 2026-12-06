//! Print PiLight's built-in laser profiles as JSON (as the app receives them), for scripts/test-devices.ts.
fn main() {
    println!("{}", serde_json::to_string(&pilight_core::machine::presets()).unwrap());
}
