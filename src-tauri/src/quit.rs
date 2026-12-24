//! Quitting saves first, as closing the window does (51.0). macOS only.
//!
//! ⌘Q, the Dock's Quit and a script's `quit` all reach the application as
//! `terminate:`, which ends the process without asking the window: the last
//! half second of marks and conclusions, and an answer still being written, were
//! never saved. tao's delegate has no `applicationShouldTerminate:`, so it is
//! added here: the quit is turned into closing the main window, whose handler
//! (`useWorkbench`) saves, says so when it cannot, and then ends the app.
//!
//! Logging out, restarting and shutting down go through as before: refusing
//! those would stop the whole log-out for the sake of that half second.

use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{ffi, msg_send, rc::Retained, sel, MainThreadMarker};
use objc2_app_kit::NSApplication;
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};

/// `NSApplicationTerminateReply`.
const TERMINATE_CANCEL: usize = 0;
const TERMINATE_NOW: usize = 1;

/// `kAEQuitReason`: on the quit event only when the session is ending.
const QUIT_REASON: u32 = u32::from_be_bytes(*b"why?");

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Answer `applicationShouldTerminate:` from now on. Call on the main thread,
/// once the event loop (and with it the delegate) exists.
pub fn save_before_quitting(app: &AppHandle) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Some(delegate) = NSApplication::sharedApplication(mtm).delegate() else {
        return;
    };
    let _ = APP.set(app.clone());
    let object: &AnyObject = (*delegate).as_ref();
    add_should_terminate(object.class());
}

/// False when the class already answers for itself (a later tao): then its answer stands.
fn add_should_terminate(class: &AnyClass) -> bool {
    let method: extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> usize = should_terminate;
    // SAFETY: the signature is the one `types` states (an unsigned 64-bit
    // answer; self, the selector, the sender), which is AppKit's own for
    // `applicationShouldTerminate:`. Every Mac this app runs on is 64-bit.
    unsafe {
        let imp: Imp = std::mem::transmute(method);
        ffi::class_addMethod(
            class as *const AnyClass as *mut AnyClass,
            sel!(applicationShouldTerminate:),
            imp,
            c"Q@:@".as_ptr(),
        )
        .as_bool()
    }
}

extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: *mut AnyObject) -> usize {
    if session_is_ending() {
        return TERMINATE_NOW;
    }
    let Some(window) = APP.get().and_then(|app| app.get_webview_window("main")) else {
        return TERMINATE_NOW;
    };
    // After this returns: the window is closed by the event loop, not from inside AppKit's question.
    tauri::async_runtime::spawn(async move {
        let _ = window.close();
    });
    TERMINATE_CANCEL
}

/// Whether the quit under way is a log-out, a restart or a shut-down.
fn session_is_ending() -> bool {
    NSAppleEventManager::sharedAppleEventManager()
        .currentAppleEvent()
        .is_some_and(|event| {
            // SAFETY: `- (nullable NSAppleEventDescriptor *)attributeDescriptorForKeyword:(AEKeyword)`,
            // where a keyword is a `u32`.
            let reason: Option<Retained<NSAppleEventDescriptor>> =
                unsafe { msg_send![&*event, attributeDescriptorForKeyword: QUIT_REASON] };
            reason.is_some()
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::runtime::{ClassBuilder, NSObject};
    use objc2::ClassType;

    /// The method is there, answers AppKit's question, and is added once. With
    /// no window to ask, there is nothing to save and the quit goes through.
    #[test]
    fn the_delegate_answers_should_terminate() {
        let class = ClassBuilder::new(c"PageWiseQuitTest", NSObject::class())
            .expect("a new class")
            .register();
        assert!(add_should_terminate(class));
        assert!(!add_should_terminate(class));
        let object: Retained<AnyObject> = unsafe { msg_send![class, new] };
        let sender: *mut AnyObject = std::ptr::null_mut();
        let answer: usize = unsafe { msg_send![&*object, applicationShouldTerminate: sender] };
        assert_eq!(answer, TERMINATE_NOW);
    }
}
