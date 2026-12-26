//! PROBE (temporary): the first page drawn by macOS itself, over the web view, until the page is ready.
use objc2::{rc::Retained, AllocAnyThread, MainThreadMarker};
use objc2_app_kit::{NSImage, NSImageScaling, NSImageView, NSPDFImageRep, NSView, NSWindow};
use objc2_foundation::{NSData, NSPoint, NSRect, NSSize};
use std::cell::RefCell;

thread_local! { static SHOWN: RefCell<Option<Retained<NSImageView>>> = const { RefCell::new(None) }; }

pub fn show(ns_window: usize, path: &std::path::Path) -> Option<()> {
    let mtm = MainThreadMarker::new()?;
    // SAFETY: the live NSWindow Tauri hands out, on the main thread.
    let window: &NSWindow = unsafe { &*(ns_window as *const NSWindow) };
    let content: Retained<NSView> = window.contentView()?;
    let bytes = std::fs::read(path).ok()?;
    crate::note_time("native:read");
    let rep = NSPDFImageRep::initWithData(NSPDFImageRep::alloc(), &NSData::with_bytes(&bytes))?;
    rep.setCurrentPage(0);
    let size = rep.bounds().size;
    let image = NSImage::initWithSize(NSImage::alloc(), size);
    image.addRepresentation(&rep);
    let view = NSImageView::imageViewWithImage(&image, mtm);
    view.setImageScaling(NSImageScaling::ScaleAxesIndependently);
    let all = content.bounds().size;
    let width = 920.0_f64.min(all.width - 48.0);
    let height = width * size.height / size.width;
    let top = 64.0;
    let y = if content.isFlipped() { top } else { all.height - top - height };
    view.setFrame(NSRect::new(NSPoint::new((all.width - width) / 2.0, y), NSSize::new(width, height)));
    content.addSubview(&view);
    SHOWN.with(|s| *s.borrow_mut() = Some(view));
    crate::note_time("native:placed");
    Some(())
}

pub fn remove() {
    if let Some(view) = SHOWN.with(|s| s.borrow_mut().take()) {
        view.removeFromSuperview();
        crate::note_time("native:gone");
    }
}
