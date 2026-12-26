//! The window on the first launch after installing (54.0). Windows only.
//!
//! WebView2 makes its folder then, which takes 6 to 12 seconds on a test machine, in the middle of `build`,
//! and nothing was on the screen meanwhile. The empty window is shown at once, in the app's own colour.

use tauri::Manager;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HWND};
use windows::Win32::Graphics::Gdi::{CreateSolidBrush, InvalidateRect};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GetWindowThreadProcessId, SetClassLongPtrW, GCLP_HBRBACKGROUND,
};

/// Whether this Windows user has never run the app: WebView2 has made no folder for it yet.
pub fn first_launch<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    app.path()
        .app_local_data_dir()
        .is_ok_and(|dir| !dir.join("EBWebView").exists())
}

/// The app's own ground (`--bg-base`), light or dark as Windows is.
pub fn color() -> tauri::window::Color {
    let light = windows_registry::CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        .and_then(|key| key.get_u32("AppsUseLightTheme"))
        .map_or(true, |on| on != 0);
    if light {
        tauri::window::Color(246, 246, 247, 255)
    } else {
        tauri::window::Color(26, 26, 27, 255)
    }
}

fn child_of(parent: Option<HWND>, after: Option<HWND>, class: PCWSTR) -> Option<HWND> {
    // SAFETY: the class is a static string; a window gone meanwhile is an error, not a fault.
    unsafe { FindWindowExW(parent, after, class, None) }.ok()
}

/// The window that the web view will be in, in this process's own, once `build` has made them.
fn web_view_window() -> Option<HWND> {
    let mut window = child_of(None, None, w!("Tauri Window"));
    while let Some(found) = window {
        let mut process = 0;
        // SAFETY: `process` is a local.
        unsafe { GetWindowThreadProcessId(found, Some(&mut process)) };
        if process == std::process::id() {
            return child_of(Some(found), None, w!("WRY_WEBVIEW"));
        }
        window = child_of(None, Some(found), w!("Tauri Window"));
    }
    None
}

/// Colours the window's inside while `build` runs: the web view's own window covers it from the start, and
/// paints nothing. Only on a window the desktop does not show through (`transparent` off for this launch):
/// on the other kind the colour is added to the desktop's, white on a light one and the desktop itself on a dark one.
pub fn paint(color: tauri::window::Color) {
    std::thread::spawn(move || {
        for _ in 0..400 {
            if let Some(inside) = web_view_window() {
                let rgb = u32::from(color.0) | u32::from(color.1) << 8 | u32::from(color.2) << 16;
                // SAFETY: a window of this process; its class keeps the brush for as long as the app runs.
                unsafe {
                    let brush = CreateSolidBrush(COLORREF(rgb));
                    SetClassLongPtrW(inside, GCLP_HBRBACKGROUND, brush.0 as isize);
                    let _ = InvalidateRect(Some(inside), None, true);
                }
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    });
}
