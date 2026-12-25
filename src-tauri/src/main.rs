#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Agents start the same binary as `Delve mcp`; no window, no Dock icon.
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        return delve_lib::mcp();
    }
    delve_lib::run()
}
