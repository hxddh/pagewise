//! Where macOS draws the window's three buttons (51.0). macOS only.
//!
//! The system puts them back at its own place whenever the title or the file
//! the window shows is set, or the window is sized. tao restores ours after a
//! title and with each drawing, not after a file: with a document open they
//! stood where the system has them, whatever position was asked for, from 47.0
//! to 50.0. Measured on macOS 26.7; CI looks at the app itself.

use objc2::{MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSBackingStoreType, NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect, NSSize};

/// The `y` to ask tao for so that the middle of the buttons is `middle` points
/// from the top of the window.
///
/// tao makes the title bar the button's height plus `y` and leaves the button
/// as far from the *bottom* of it as it was. That distance and the height are
/// the system version's own, so they are read from a window like ours that is
/// never shown. `None` off the main thread or for a window without buttons.
pub fn y_for_middle(middle: f64) -> Option<f64> {
    let mtm = MainThreadMarker::new()?;
    let style = NSWindowStyleMask::Titled
        | NSWindowStyleMask::Closable
        | NSWindowStyleMask::Miniaturizable
        | NSWindowStyleMask::Resizable
        | NSWindowStyleMask::FullSizeContentView;
    let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(400.0, 300.0));
    // SAFETY: a plain window on the main thread, never shown nor closed, so
    // nothing but this function's own reference ever releases it.
    let window = unsafe {
        NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            frame,
            style,
            NSBackingStoreType::Buffered,
            true,
        )
    };
    let close = window
        .standardWindowButton(NSWindowButton::CloseButton)?
        .frame();
    Some(y_from(middle, close.origin.y, close.size.height))
}

fn y_from(middle: f64, from_bottom: f64, height: f64) -> f64 {
    middle + from_bottom - height / 2.0
}

#[cfg(test)]
mod tests {
    use super::y_from;

    /// As measured: asked for y = 13, 21 and 26 on macOS 26.7 (a 14 pt button
    /// 9 pt up), the middle was drawn at 11, 19 and 24.
    #[test]
    fn y_is_what_was_measured() {
        for (y, middle) in [(13.0, 11.0), (21.0, 19.0), (26.0, 24.0)] {
            assert_eq!(y_from(middle, 9.0, 14.0), y);
        }
    }
}
