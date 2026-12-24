//! Where macOS draws the window's three buttons (51.0). macOS only.
//!
//! The system puts them back at its own place when the window is titled, sized,
//! given a file to stand for, and at other moments. Tauri's own setting restores
//! them after some of these: from 47.0 to 50.0 the buttons of an open document
//! stood 8 pt high, whatever position was asked for. So their place is looked at
//! each time the main thread is done and about to draw.
//!
//! Not while the system is moving them: a button takes no other position then,
//! which left the last of the three behind, and in the change to full screen the
//! two undid each other without end (measured on macOS 15.8 and 26.7).

use block2::RcBlock;
use objc2::rc::{Retained, Weak};
use objc2::runtime::AnyObject;
use objc2_app_kit::{
    NSButton, NSView, NSViewFrameDidChangeNotification, NSWindow, NSWindowButton,
    NSWindowDidExitFullScreenNotification, NSWindowWillEnterFullScreenNotification,
};
use objc2_core_foundation::{
    kCFRunLoopCommonModes, CFRunLoop, CFRunLoopActivity, CFRunLoopObserver,
};
use objc2_foundation::{
    NSNotification, NSNotificationCenter, NSNotificationName, NSPoint, NSRect, NSSize,
};
use std::cell::Cell;
use std::ptr::NonNull;
use std::rc::Rc;

/// The place, with what this version of macOS says about its own buttons.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Place {
    /// The close button's left edge.
    x: f64,
    /// From one button's left edge to the next.
    step: f64,
    /// The buttons' distance from the bottom of the title bar: the system's own, kept.
    from_bottom: f64,
    /// The title bar's height that puts the middle of the buttons where it is wanted.
    bar: f64,
}

impl Place {
    fn new(x: f64, middle: f64, close: NSRect, minimize: NSRect) -> Self {
        Self {
            x,
            step: minimize.origin.x - close.origin.x,
            from_bottom: close.origin.y,
            bar: middle + close.origin.y + close.size.height / 2.0,
        }
    }

    fn bar_frame(&self, now: NSRect, window_height: f64) -> NSRect {
        NSRect::new(
            NSPoint::new(now.origin.x, window_height - self.bar),
            NSSize::new(now.size.width, self.bar),
        )
    }

    fn button(&self, i: usize) -> NSPoint {
        NSPoint::new(self.x + i as f64 * self.step, self.from_bottom)
    }
}

fn buttons(window: &NSWindow) -> Option<[Retained<NSButton>; 3]> {
    Some([
        window.standardWindowButton(NSWindowButton::CloseButton)?,
        window.standardWindowButton(NSWindowButton::MiniaturizeButton)?,
        window.standardWindowButton(NSWindowButton::ZoomButton)?,
    ])
}

/// The view that holds the title bar, whose height decides how far down the buttons are.
fn title_bar(close: &NSButton) -> Option<Retained<NSView>> {
    // SAFETY: the superviews of a live button, read on the main thread.
    unsafe { close.superview()?.superview() }
}

/// Moves only what is not there already.
fn put(window: &NSWindow, place: Place) {
    let Some(buttons) = buttons(window) else {
        return;
    };
    let Some(bar) = title_bar(&buttons[0]) else {
        return;
    };
    let wanted = place.bar_frame(bar.frame(), window.frame().size.height);
    if bar.frame() != wanted {
        bar.setFrame(wanted);
    }
    for (i, button) in buttons.iter().enumerate() {
        if button.frame().origin != place.button(i) {
            button.setFrameOrigin(place.button(i));
        }
    }
}

/// From now on the close button's left edge is `x` points from the window's, and
/// the middle of all three `middle` points from its top. Main thread only, with
/// the live `NSWindow*` Tauri hands out, once per window.
pub fn hold(ns_window: usize, x: f64, middle: f64) {
    if ns_window == 0 {
        return;
    }
    // SAFETY: as the caller promises.
    let window: &NSWindow = unsafe { &*(ns_window as *const NSWindow) };
    let Some(all) = buttons(window) else {
        return;
    };
    let Some(bar) = title_bar(&all[0]) else {
        return;
    };
    let place = Place::new(x, middle, all[0].frame(), all[1].frame());
    put(window, place);

    // Full screen has a title bar of its own, which slides in with the menu bar:
    // it is the system's from the change to it until the change back is over.
    let full_screen = Rc::new(Cell::new(false));
    let (weak, away) = (Weak::from(window), full_screen.clone());
    let look = RcBlock::new(move |_: *mut CFRunLoopObserver, _: CFRunLoopActivity| {
        if let (false, Some(window)) = (away.get(), weak.load()) {
            put(&window, place);
        }
    });
    // SAFETY: made on the main thread, and called on it by its own run loop.
    let observer = unsafe {
        CFRunLoopObserver::with_handler(
            None,
            CFRunLoopActivity::BeforeWaiting.0,
            true,
            BEFORE_DRAWING,
            Some(&look),
        )
    };
    let Some(main) = CFRunLoop::main() else {
        return;
    };
    // SAFETY: a constant of Core Foundation's.
    main.add_observer(observer.as_deref(), unsafe { kCFRunLoopCommonModes });

    let center = NSNotificationCenter::defaultCenter();
    let on = |name: &NSNotificationName, object: &AnyObject, away: Option<bool>| {
        let full_screen = full_screen.clone();
        let block = RcBlock::new(move |_: NonNull<NSNotification>| {
            if let Some(away) = away {
                full_screen.set(away);
            }
            // One more turn, for what is moved while drawing.
            if let Some(main) = CFRunLoop::main() {
                main.wake_up();
            }
        });
        // SAFETY: AppKit posts these on the main thread, where the block was
        // made. The center keeps the observer.
        let _ = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(name),
                Some(object),
                None,
                &block,
            )
        };
    };
    let views = all.iter().map(|b| -> &NSView { b }).chain([&*bar]);
    for view in views {
        view.setPostsFrameChangedNotifications(true);
        // SAFETY: a constant of AppKit's, as the two below.
        on(unsafe { NSViewFrameDidChangeNotification }, view, None);
    }
    on(
        unsafe { NSWindowWillEnterFullScreenNotification },
        window,
        Some(true),
    );
    on(
        unsafe { NSWindowDidExitFullScreenNotification },
        window,
        Some(false),
    );
}

/// Core Animation draws in an observer of the same kind, at 2,000,000.
const BEFORE_DRAWING: isize = 1_000_000;

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, w: f64, h: f64) -> NSRect {
        NSRect::new(NSPoint::new(x, y), NSSize::new(w, h))
    }

    /// The buttons as macOS 26.7 has them: 14 pt, 9 pt from the edges, 23 pt apart,
    /// in a bar of 32. A bar of 40 was measured to put their middle at 24.
    #[test]
    fn the_middle_is_where_it_is_asked_for() {
        let place = Place::new(
            14.0,
            24.0,
            rect(9.0, 9.0, 14.0, 14.0),
            rect(32.0, 9.0, 14.0, 14.0),
        );
        assert_eq!(
            place.bar_frame(rect(0.0, 568.0, 900.0, 32.0), 600.0),
            rect(0.0, 560.0, 900.0, 40.0)
        );
        assert_eq!(place.button(0), NSPoint::new(14.0, 9.0));
        assert_eq!(place.button(2), NSPoint::new(60.0, 9.0));
    }
}
