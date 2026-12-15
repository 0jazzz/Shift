// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // On Linux Wayland compositors (e.g. Hyprland) with AMD/Intel GPUs, WebKitGTK's
    // DRM vblank monitor can stall across workspace switches or frame commits, freezing
    // requestAnimationFrame / button repaints while compositor scrolling stays alive.
    // WEBKIT_FORCE_VBLANK_TIMER=1 keeps full GPU DMA-BUF acceleration while using a
    // reliable HR timer for frame pacing.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_FORCE_VBLANK_TIMER").is_none() {
        std::env::set_var("WEBKIT_FORCE_VBLANK_TIMER", "1");
    }

    shift_tauri_lib::run()
}
