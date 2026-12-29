//! The first page before the web view has one (54.0). macOS only.
//!
//! WebKit takes seconds to start its processes, and the window was empty meanwhile. The page the reader
//! is about to see is drawn by the system's own PDF code and laid over the web view, where the web view
//! will put it (`src/lib/first-view.ts` says where), until that has drawn it too. It scrolls, as far as was
//! drawn round it (56.0), and the web view takes over where the reader got to.
//!
//! The file may be hostile, and that code has had holes: it runs in a process of its own that can reach no
//! network, write no file, start no program and talk to nothing but the font service. Only pixels come back.
//! Whenever anything is unlike what was noted, nothing is laid over and the launch is as it was.

use std::cell::RefCell;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::{AllocAnyThread, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSBitmapImageRep, NSDeviceRGBColorSpace, NSImage, NSImageScaling,
    NSImageView, NSScrollElasticity, NSScrollView, NSScroller, NSScrollerStyle, NSView, NSWindow,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGColor, CGColorSpace, CGContext, CGPDFArray, CGPDFBox, CGPDFDictionary,
    CGPDFDocument, CGPDFPage,
};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const VIEW_FILE: &str = "first-view.json";
const DRAW_FLAG: &str = "--draw-first-view";
/// The space above the first page, and the widest a page fitted to the window gets (`page-layout.ts`).
const PAGE_GAP: f64 = 16.0;
const MAX_PAGE_WIDTH: f64 = 920.0;
const SIDE_PADDING: f64 = 24.0;
/// The most drawn above the view, and below it: a tall screen's memory is the reader's.
const MAX_REACH: f64 = 1200.0;
/// Before the pixels, when what is round the view was drawn: how far up and down there is, as two `f64`.
const ROOM_BYTES: usize = 16;
/// Later than this the web view has its own.
const DRAW_WITHIN: Duration = Duration::from_secs(3);
const GONE_AFTER: Duration = Duration::from_secs(10);

const SANDBOX: &str = r#"(version 1)
(allow default)
(deny network*)
(deny file-write*)
(deny process-fork)
(deny process-exec)
(allow process-exec (literal (param "SELF")))
(deny signal)
(deny iokit-open)
(deny appleevent-send)
(deny mach-lookup)
(allow mach-lookup (global-name "com.apple.fonts") (global-name "com.apple.FontObjectsServer"))"#;

/// How a document looks in the window as it opens, as the web view noted it.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FirstView {
    /// What lies left of, above, right of and below the pages' own area, in points, and the scrollbar in it.
    insets: [f64; 4],
    scrollbar: f64,
    ground: [u8; 3],
    bar: [u8; 3],
    line: [u8; 3],
    dark: bool,
    /// The appearance is the system's, which may have changed since.
    follows_system: bool,
    /// The conversation's panel (55.0): how wide it was, in a window how wide, and the reader's own choice to have
    /// it open or not. Without one it opens beside a document that has a conversation.
    #[serde(default)]
    panel: Option<[f64; 2]>,
    #[serde(default)]
    panel_open: Option<bool>,
}

impl FirstView {
    /// Before anything was noted, on the first launch of all: the app as it comes (`tokens.css`, held to it by
    /// `scripts/first-view-colours.test.mjs`).
    fn as_it_comes(dark: bool) -> Self {
        let [ground, bar, line] = if dark {
            [[22, 22, 23], [31, 31, 32], [43, 43, 44]]
        } else {
            [[236, 236, 237], [251, 251, 251], [227, 227, 228]]
        };
        Self {
            insets: [0.0, 48.0, 0.0, 0.0],
            scrollbar: 0.0,
            ground,
            bar,
            line,
            dark,
            follows_system: true,
            panel: None,
            panel_open: None,
        }
    }
}

/// What the drawing process is told.
#[derive(Debug, Deserialize, Serialize, PartialEq)]
struct Drawing {
    view: FirstView,
    width: f64,
    height: f64,
    scale: f64,
    page: usize,
    /// How far down the page the view begins; none: at its top edge, with the space above it.
    top: Option<f64>,
    /// The share of its own size a page is shown at; none: fitted to the width.
    zoom: Option<f64>,
    /// How far above and below the view is drawn too (56.0): then only the pages' own area is, for scrolling over it.
    reach: f64,
}

/// Page sizes in, page rectangles out: `(page, x, y from the top, width, height)`, for those in view.
fn placed(d: &Drawing, sizes: &[(f64, f64)]) -> Option<Vec<(usize, [f64; 4])>> {
    let [left, above, right, below] = d.view.insets;
    let (across, down) = (
        d.width - left - right - d.view.scrollbar,
        d.height - above - below,
    );
    let room = across - 2.0 * SIDE_PADDING;
    let first = sizes.first()?;
    if room < 100.0 || down < 100.0 || first.0 <= 0.0 {
        return None;
    }
    // Fitted to the width, a landscape page is at least as large as shows it whole (57.0, `wideFit` in `page-layout.ts`).
    let whole = |h: f64| (down - 2.0 * PAGE_GAP).max(0.0) / h;
    let wide = first.0 > first.1;
    let scale = d.zoom.unwrap_or_else(|| {
        let most = if wide {
            MAX_PAGE_WIDTH.max(whole(first.1) * first.0)
        } else {
            MAX_PAGE_WIDTH
        };
        room.min(most) / first.0
    });
    let sized = |page: usize| {
        let (w, h) = *sizes.get(page.checked_sub(1)?)?;
        let own = match d.zoom {
            // Wider than the view: scrolled sideways, no telling where to.
            Some(_) if w * scale > room => return None,
            Some(_) => scale,
            None if w > h => scale.max(whole(h)).min(room / w),
            None if wide => scale.min(MAX_PAGE_WIDTH / w).min(room / w),
            None => scale.min(room / w),
        };
        Some(((w * own).round().max(1.0), (h * own).round().max(1.0)))
    };
    // A scroll is in whole points, and a page's edge on a whole pixel, as the web view has them.
    let to_pixel = |n: f64| (n * d.scale).round() / d.scale;
    let (_, height) = sized(d.page)?;
    let mut y = d.top.map_or(PAGE_GAP, |top| -(top * height).round());
    // The last page's foot is as far as the view goes.
    if d.page == sizes.len() && y + height + PAGE_GAP < down {
        y = if sizes.len() == 1 {
            PAGE_GAP
        } else {
            down - height - PAGE_GAP
        };
    }
    let mut page = d.page;
    while page > 1 && y > PAGE_GAP - d.reach {
        page -= 1;
        y -= sized(page)?.1 + PAGE_GAP;
    }
    let mut out = Vec::new();
    while y < down + d.reach && page <= sizes.len() {
        let (w, h) = sized(page)?;
        out.push((page, [to_pixel(left + (across - w) / 2.0), above + y, w, h]));
        y += h + PAGE_GAP;
        page += 1;
    }
    Some(out)
}

/// How far the pages can be scrolled up and down from where they are, no further than was drawn.
fn scrolls(d: &Drawing, pages: &[(usize, [f64; 4])], count: usize) -> (f64, f64) {
    let [_, above, _, below] = d.view.insets;
    let up = match pages.first() {
        Some((1, [_, y, ..])) => above + PAGE_GAP - y,
        _ => d.reach,
    };
    let down = match pages.last() {
        Some((n, [_, y, _, h])) if *n == count => y + h + PAGE_GAP - (d.height - below),
        _ => d.reach,
    };
    // A scroll is in whole points.
    let whole = |n: f64| n.clamp(0.0, d.reach).floor();
    (whole(up), whole(down))
}

/// The view noted, if it is what the window will look like now.
fn noted(dir: &Path, system_is_dark: bool) -> Option<FirstView> {
    let Ok(bytes) = std::fs::read(dir.join(VIEW_FILE)) else {
        return (!dir.join("recent.json").exists()).then(|| FirstView::as_it_comes(system_is_dark));
    };
    let view: FirstView = serde_json::from_slice(&bytes).ok()?;
    let fits = view
        .insets
        .iter()
        .chain([&view.scrollbar])
        .chain(view.panel.iter().flatten())
        .all(|n| n.is_finite() && *n >= 0.0);
    (fits && (!view.follows_system || view.dark == system_is_dark)).then_some(view)
}

/// How a document will open (`recent-files.ts`): where the reader was in it, its zoom, and whether it has a conversation.
#[derive(Debug, PartialEq)]
struct Opening {
    page: usize,
    top: Option<f64>,
    zoom: Option<f64>,
    talked: bool,
}

/// How `path` will open; none when that is not known, or not as pages in a column.
fn opening_of(recent: &serde_json::Value, path: &str) -> Option<Opening> {
    let entry = recent["files"]
        .as_array()
        .and_then(|files| files.iter().find(|f| f["path"] == path));
    // One never opened: from its first page, fitted to the width.
    let Some(entry) = entry else {
        return Some(Opening {
            page: 1,
            top: None,
            zoom: None,
            talked: false,
        });
    };
    let opens = &entry["opens"];
    let zoom = match opens["zoom"].as_str() {
        Some("fit-width") => None,
        _ => Some(opens["zoom"].as_f64().filter(|z| *z > 0.0)?),
    };
    Some(Opening {
        page: entry["lastPage"].as_u64().unwrap_or(1).max(1) as usize,
        top: entry["lastTop"]
            .as_f64()
            .filter(|t| *t != 0.0 && t.abs() <= 1.0),
        zoom,
        talked: opens["talked"].as_bool()?,
    })
}

/// The view with the panel beside the pages when it will be there; none when its width in this window is not known.
fn beside_panel(mut view: FirstView, talked: bool, width: f64) -> Option<FirstView> {
    if view.panel_open.unwrap_or(talked) {
        let [panel, window] = view.panel?;
        if (window - width).abs() > 0.5 {
            return None;
        }
        view.insets[2] += panel;
    }
    Some(view)
}

/// The web view has its own page, or will not have one: nothing is laid over from here on.
static OVER: AtomicBool = AtomicBool::new(false);

thread_local! {
    static SHOWN: RefCell<Option<Retained<NSImageView>>> = const { RefCell::new(None) };
    static SCROLLED: RefCell<Option<Scrolled>> = const { RefCell::new(None) };
}

/// The pages laid over, to be scrolled: `down` is how far from the document's foot they began.
struct Scrolled {
    over: Retained<NSScrollView>,
    down: f64,
}

/// How far the reader scrolled the drawn pages, down being more. They stay where they are from here on, for the
/// web view to be put there too. On the main thread.
pub fn stop_scrolling() -> f64 {
    let (Some(mtm), Some(Scrolled { over, down })) = (
        MainThreadMarker::new(),
        SCROLLED.with_borrow_mut(Option::take),
    ) else {
        return 0.0;
    };
    let clip = over.contentView();
    let seen = clip.bounds();
    if let Some(pages) = over.documentView() {
        // As tall as what is seen of it: nothing is left to scroll to.
        let still = NSView::initWithFrame(
            NSView::alloc(mtm),
            NSRect::new(NSPoint::new(0.0, 0.0), seen.size),
        );
        over.setDocumentView(Some(&still));
        pages.setFrameOrigin(NSPoint::new(0.0, -seen.origin.y));
        still.addSubview(&pages);
    }
    down - seen.origin.y
}

/// Takes the drawn page away, `after` the web view's own is on the screen.
pub fn over(app: &AppHandle, after: Duration) {
    OVER.store(true, Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(after);
        let _ = app.run_on_main_thread(|| {
            SCROLLED.take();
            if let Some(view) = SHOWN.with_borrow_mut(Option::take) {
                view.removeFromSuperview();
                crate::note_time("first-view:gone");
            }
        });
    });
}

/// Draws `path` as the window will show it, and lays it over. Once: the document the app was started with.
pub fn begin(app: &AppHandle, path: PathBuf) {
    static BEGUN: AtomicBool = AtomicBool::new(false);
    if BEGUN.swap(true, Ordering::SeqCst) || OVER.load(Ordering::SeqCst) {
        return;
    }
    draw_for(app, path, 3);
}

/// macOS makes a window left as large as the screen a little smaller while it opens: then it is drawn again, `tries`
/// times in all.
fn draw_for(app: &AppHandle, path: PathBuf, tries: u8) {
    let handle = app.clone();
    // On the main thread for what only it may ask of a window; after `setup`, so there is one.
    let _ = app.run_on_main_thread(move || {
        let Some(drawing) = drawing_for(&handle, &path) else {
            return;
        };
        std::thread::spawn(move || {
            let Some(pixels) = draw_apart(&drawing, &path) else {
                return;
            };
            let shown_on = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if OVER.load(Ordering::SeqCst) {
                    return;
                }
                if lay_over(&shown_on, &drawing, &pixels).is_none() {
                    if tries > 1 {
                        draw_for(&shown_on, path, tries - 1);
                    }
                    return;
                }
                crate::note_time("first-view");
                if let Some(window) = shown_on.get_webview_window("main") {
                    crate::show_once(&window);
                }
                let app = shown_on.clone();
                std::thread::spawn(move || let_scroll(&app, drawing, &path));
                let app = shown_on.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(GONE_AFTER);
                    over(&app, Duration::ZERO);
                });
            });
        });
    });
}

/// Draws what is round the view too, and lays that over it to be scrolled. Without it the view stands still.
fn let_scroll(app: &AppHandle, mut drawing: Drawing, path: &Path) {
    drawing.reach = drawing.area().height.min(MAX_REACH).floor();
    let Some(pixels) = draw_apart(&drawing, path) else {
        return;
    };
    let _ = app.run_on_main_thread(move || {
        if !OVER.load(Ordering::SeqCst) && lay_scrolling(&drawing, &pixels).is_some() {
            crate::note_time("first-view:scrolls");
        }
    });
}

fn lay_scrolling(d: &Drawing, sent: &[u8]) -> Option<()> {
    let mtm = MainThreadMarker::new()?;
    let (told, pixels) = sent.split_at_checked(ROOM_BYTES)?;
    let (up, down) = told.split_at(ROOM_BYTES / 2);
    let [up, down] = [up, down].map(|n| f64::from_le_bytes(n.try_into().unwrap_or_default()));
    let fits = |n: f64| (0.0..=d.reach).contains(&n);
    if !fits(up) || !fits(down) || up + down < 1.0 {
        return None;
    }
    SHOWN.with_borrow(|shown| {
        let shown = shown.as_ref()?;
        let area = d.area();
        let bounds = shown.bounds().size;
        // The window was sized meanwhile.
        if (bounds.width - d.width).abs() > 0.5 || (bounds.height - d.height).abs() > 0.5 {
            return None;
        }
        let row = pixel_size(d).0 * 4;
        let rows = |points: f64| (points * d.scale) as usize * row;
        let from = rows(d.reach - up);
        let tall = NSSize::new(area.width, up + area.height + down);
        let pages = picture(
            tall,
            d.scale,
            pixels.get(from..from + rows(tall.height))?,
            mtm,
        )?;
        let [left, _, _, below] = d.view.insets;
        let over = NSScrollView::initWithFrame(
            NSScrollView::alloc(mtm),
            NSRect::new(
                NSPoint::new(left, below),
                NSSize::new(area.width, area.height),
            ),
        );
        over.setDrawsBackground(false);
        over.setAutomaticallyAdjustsContentInsets(false);
        over.setVerticalScrollElasticity(NSScrollElasticity::None);
        over.setHorizontalScrollElasticity(NSScrollElasticity::None);
        over.setDocumentView(Some(&pages));
        let clip = over.contentView();
        clip.scrollToPoint(NSPoint::new(0.0, down));
        over.reflectScrolledClipView(&clip);
        shown.addSubview(&over);
        SCROLLED.set(Some(Scrolled { over, down }));
        Some(())
    })
}

fn main_window(app: &AppHandle) -> Option<&'static NSWindow> {
    MainThreadMarker::new()?;
    let window = app.get_webview_window("main")?.ns_window().ok()?;
    // SAFETY: the live NSWindow Tauri hands out; the main window lives as long as the app.
    Some(unsafe { &*window.cast::<NSWindow>() })
}

fn drawing_for(app: &AppHandle, path: &Path) -> Option<Drawing> {
    let window = main_window(app)?;
    let dir = app.path().app_data_dir().ok()?;
    // Scrollbars that take room (a mouse, or the system's setting): how much is known once a page was laid out.
    let takes_room =
        NSScroller::preferredScrollerStyle(MainThreadMarker::new()?) == NSScrollerStyle::Legacy;
    if takes_room && !dir.join(VIEW_FILE).exists() {
        return None;
    }
    let theme = app.get_webview_window("main")?.theme().ok()?;
    let view = noted(&dir, theme == tauri::Theme::Dark)?;
    let recent = std::fs::read(dir.join("recent.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let opening = opening_of(&recent, &crate::grants::for_front_end(path))?;
    let size = window.contentView()?.bounds().size;
    Some(Drawing {
        view: beside_panel(view, opening.talked, size.width)?,
        width: size.width,
        height: size.height,
        scale: window.backingScaleFactor(),
        page: opening.page,
        top: opening.top,
        zoom: opening.zoom,
        reach: 0.0,
    })
}

impl Drawing {
    /// The pages' own part of the window.
    fn area(&self) -> CGSize {
        let [left, above, right, below] = self.view.insets;
        CGSize {
            width: self.width - left - right,
            height: self.height - above - below,
        }
    }

    /// What is drawn, in points: the window, or the pages' area and what is round it.
    fn canvas(&self) -> CGSize {
        if self.reach > 0.0 {
            let area = self.area();
            CGSize {
                width: area.width,
                height: area.height + 2.0 * self.reach,
            }
        } else {
            CGSize {
                width: self.width,
                height: self.height,
            }
        }
    }
}

fn pixel_size(d: &Drawing) -> (usize, usize) {
    let CGSize { width, height } = d.canvas();
    ((width * d.scale) as usize, (height * d.scale) as usize)
}

/// The pixels, from a process that can do nothing but draw them.
fn draw_apart(drawing: &Drawing, path: &Path) -> Option<Vec<u8>> {
    let me = std::env::current_exe()
        .and_then(std::fs::canonicalize)
        .ok()?;
    let mut child = Command::new("/usr/bin/sandbox-exec")
        .arg("-D")
        .arg(format!("SELF={}", me.to_str()?))
        .args(["-p", SANDBOX])
        .arg(&me)
        .arg(DRAW_FLAG)
        .arg(serde_json::to_string(drawing).ok()?)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    let (width, height) = pixel_size(drawing);
    let wanted = width * height * 4 + if drawing.reach > 0.0 { ROOM_BYTES } else { 0 };
    let reader = std::thread::spawn(move || {
        let mut pixels = Vec::with_capacity(wanted);
        out.by_ref()
            .take(wanted as u64)
            .read_to_end(&mut pixels)
            .ok()?;
        (pixels.len() == wanted).then_some(pixels)
    });
    let until = Instant::now() + DRAW_WITHIN;
    while !reader.is_finished() && Instant::now() < until && !OVER.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(5));
    }
    let done = reader.is_finished();
    let _ = child.kill();
    let _ = child.wait();
    done.then(|| reader.join().ok()).flatten().flatten()
}

/// A view `size` large that shows `pixels`.
fn picture(
    size: NSSize,
    scale: f64,
    pixels: &[u8],
    mtm: MainThreadMarker,
) -> Option<Retained<NSImageView>> {
    let (width, height) = (
        (size.width * scale) as usize,
        (size.height * scale) as usize,
    );
    // SAFETY: no planes are passed, so the bitmap owns its memory.
    let bitmap = unsafe {
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(), std::ptr::null_mut(), width as isize, height as isize, 8, 4, true, false,
            NSDeviceRGBColorSpace, (width * 4) as isize, 32,
        )
    }?;
    let data = bitmap.bitmapData();
    if data.is_null() || pixels.len() != width * height * 4 {
        return None;
    }
    // SAFETY: `height` rows of `width * 4` bytes, as asked for above.
    unsafe { std::ptr::copy_nonoverlapping(pixels.as_ptr(), data, pixels.len()) };
    let image = NSImage::initWithSize(NSImage::alloc(), size);
    image.addRepresentation(&bitmap);
    let view = NSImageView::imageViewWithImage(&image, mtm);
    view.setImageScaling(NSImageScaling::ScaleAxesIndependently);
    view.setFrame(NSRect::new(NSPoint::new(0.0, 0.0), size));
    Some(view)
}

fn lay_over(app: &AppHandle, d: &Drawing, pixels: &[u8]) -> Option<()> {
    let mtm = MainThreadMarker::new()?;
    let content = main_window(app)?.contentView()?;
    let size = content.bounds().size;
    // The window was sized meanwhile.
    if (size.width - d.width).abs() > 0.5 || (size.height - d.height).abs() > 0.5 {
        return None;
    }
    let view = picture(size, d.scale, pixels, mtm)?;
    view.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
    );
    content.addSubview(&view);
    SHOWN.set(Some(view));
    Some(())
}

/// The drawing process: true when this is one, and it is done.
pub fn drew() -> bool {
    use std::io::Write;
    let mut args = std::env::args_os().skip(1);
    if args.next().is_none_or(|flag| flag != DRAW_FLAG) {
        return false;
    }
    let drawing = args
        .next()
        .and_then(|json| serde_json::from_str(json.to_str()?).ok());
    if let (Some(drawing), Some(path)) = (drawing, args.next()) {
        if let Some(pixels) = draw(&drawing, Path::new(&path)) {
            let _ = std::io::stdout().write_all(&pixels);
        }
    }
    true
}

/// A page's size as it is shown, turned the way it says.
fn page_size(page: &CGPDFPage) -> (f64, f64) {
    let size = CGPDFPage::box_rect(Some(page), CGPDFBox::CropBox).size;
    if CGPDFPage::rotation_angle(Some(page)) % 180 == 0 {
        (size.width, size.height)
    } else {
        (size.height, size.width)
    }
}

/// Whether the page has more on it than the system draws here: a filled form, someone's highlights.
fn has_annotations(page: &CGPDFPage) -> bool {
    let key = |s: &'static std::ffi::CStr| std::ptr::NonNull::new(s.as_ptr().cast_mut()).unwrap();
    let mut list = std::ptr::null_mut();
    // SAFETY: the dictionaries belong to `page`, which outlives them; every out-pointer is a local.
    unsafe {
        if !CGPDFDictionary::array(CGPDFPage::dictionary(Some(page)), key(c"Annots"), &mut list) {
            return false;
        }
        (0..CGPDFArray::count(list)).any(|i| {
            let mut one = std::ptr::null_mut();
            let mut kind = std::ptr::null();
            !CGPDFArray::dictionary(list, i, &mut one)
                || !CGPDFDictionary::name(one, key(c"Subtype"), &mut kind)
                || std::ffi::CStr::from_ptr(kind) != c"Link"
        })
    }
}

fn draw(d: &Drawing, path: &Path) -> Option<Vec<u8>> {
    let url = objc2_core_foundation::CFURL::from_file_path(path)?;
    let doc = CGPDFDocument::with_url(Some(&url))?;
    if !CGPDFDocument::is_unlocked(Some(&doc)) {
        return None;
    }
    let count = CGPDFDocument::number_of_pages(Some(&doc));
    if d.page > count {
        return None;
    }
    let page_at = |n: usize| CGPDFDocument::page(Some(&doc), n);
    // Those near the place, and the first, which sets the scale; the others stand in at its size.
    let first = page_size(&*page_at(1)?);
    let sizes: Vec<_> = (1..=count)
        .map(|n| {
            if n.abs_diff(d.page) > 8 {
                first
            } else {
                page_at(n).map_or(first, |p| page_size(&p))
            }
        })
        .collect();
    let pages = placed(d, &sizes)?;

    let (width, height) = pixel_size(d);
    let (up, down) = scrolls(d, &pages, count);
    let mut pixels = vec![0u8; width * height * 4];
    let space = CGColorSpace::new_device_rgb()?;
    // SAFETY: `pixels` is as large as the bitmap said to be, and outlives the context. 1: RGBA, premultiplied.
    let context = unsafe {
        CGBitmapContextCreate(
            pixels.as_mut_ptr().cast(),
            width,
            height,
            8,
            width * 4,
            Some(&space),
            1,
        )
    }?;
    let c = Some(&*context);
    let [left, above, ..] = d.view.insets;
    let canvas = d.canvas();
    let scrolling = d.reach > 0.0;
    // Where the window's own corner is on what is drawn.
    let (aside, over) = if scrolling {
        (left, above - d.reach)
    } else {
        (0.0, 0.0)
    };
    let rect = |x: f64, y: f64, w: f64, h: f64| CGRect {
        origin: CGPoint {
            x: x - aside,
            y: canvas.height - (y - over) - h,
        },
        size: CGSize {
            width: w,
            height: h,
        },
    };
    let fill = |color: [u8; 3], r: CGRect| {
        let [r8, g8, b8] = color.map(|n| f64::from(n) / 255.0);
        CGContext::set_rgb_fill_color(c, r8, g8, b8, 1.0);
        CGContext::fill_rect(c, r);
    };
    CGContext::scale_ctm(c, d.scale, d.scale);
    let CGSize { width, height } = d.area();
    let area = rect(left, above - d.reach, width, height + 2.0 * d.reach);
    if !scrolling {
        fill(d.view.bar, rect(0.0, 0.0, d.width, d.height));
        fill(d.view.line, rect(0.0, above - 1.0, d.width, 1.0));
    }
    fill(d.view.ground, area);
    CGContext::clip_to_rect(c, area);
    for (n, [x, y, w, h]) in pages {
        let page = page_at(n)?;
        if has_annotations(&page) {
            return None;
        }
        let (own_w, own_h) = page_size(&page);
        let sheet = rect(x, y, w, h);
        // `--shadow-md` and the hairline round a page (preview.css); a shadow's size is in pixels.
        let (hairline, near, far) = if d.view.dark {
            (1.0, 0.2, 0.35)
        } else {
            (0.0, 0.06, 0.12)
        };
        for (drop, blur, alpha) in [(10.0, 32.0, far), (1.0, 2.0, near)] {
            CGContext::save_g_state(c);
            let color = CGColor::new_generic_rgb(0.0, 0.0, 0.0, alpha);
            let offset = CGSize {
                width: 0.0,
                height: -drop * d.scale,
            };
            CGContext::set_shadow_with_color(c, offset, blur * d.scale, Some(&color));
            fill([255, 255, 255], sheet);
            CGContext::restore_g_state(c);
        }
        CGContext::set_rgb_fill_color(
            c,
            hairline,
            hairline,
            hairline,
            if d.view.dark { 0.14 } else { 0.13 },
        );
        CGContext::fill_rect(c, rect(x - 0.5, y - 0.5, w + 1.0, h + 1.0));
        CGContext::save_g_state(c);
        fill([255, 255, 255], sheet);
        CGContext::clip_to_rect(c, sheet);
        CGContext::translate_ctm(c, sheet.origin.x, sheet.origin.y);
        CGContext::scale_ctm(c, w / own_w, h / own_h);
        let whole = CGRect {
            origin: CGPoint { x: 0.0, y: 0.0 },
            size: CGSize {
                width: own_w,
                height: own_h,
            },
        };
        CGContext::concat_ctm(
            c,
            CGPDFPage::drawing_transform(Some(&page), CGPDFBox::CropBox, whole, 0, true),
        );
        CGContext::draw_pdf_page(c, Some(&page));
        CGContext::restore_g_state(c);
    }
    drop(context);
    if scrolling {
        pixels.splice(0..0, [up, down].map(f64::to_le_bytes).concat());
    }
    Some(pixels)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(follows_system: bool, dark: bool) -> FirstView {
        FirstView {
            ground: [236; 3],
            bar: [250; 3],
            line: [230; 3],
            follows_system,
            ..FirstView::as_it_comes(dark)
        }
    }

    fn at(page: usize, top: Option<f64>) -> Drawing {
        Drawing {
            view: view(true, false),
            width: 1200.0,
            height: 800.0,
            scale: 2.0,
            page,
            top,
            zoom: None,
            reach: 0.0,
        }
    }

    const LETTER: (f64, f64) = (612.0, 792.0);

    #[test]
    fn pages_stand_where_the_web_view_puts_them() {
        // 920 of the 1,152 there is, centred, 16 under the bar.
        assert_eq!(
            placed(&at(1, None), &[LETTER; 3]).unwrap(),
            vec![(1, [140.0, 64.0, 920.0, 1191.0])]
        );
        // Most of the way down page 2, page 3 below it.
        let two = placed(&at(2, Some(0.8)), &[LETTER; 3]).unwrap();
        assert_eq!(
            two.iter()
                .map(|(n, r)| (*n, r[1].round()))
                .collect::<Vec<_>>(),
            vec![(2, -905.0), (3, 302.0)]
        );
        // Page 2 began below the top of the view: the foot of page 1 is above it.
        let above = placed(&at(2, Some(-0.1)), &[LETTER; 3]).unwrap();
        assert_eq!(
            above.iter().map(|(n, _)| *n).collect::<Vec<_>>(),
            vec![1, 2]
        );
        // The last page's foot, not past it.
        let last = placed(&at(3, Some(0.9)), &[LETTER; 3]).unwrap();
        let (_, [_, y, _, h]) = last.last().unwrap();
        assert_eq!(y + h + PAGE_GAP, 800.0);
        // A wide page is fitted on its own.
        assert_eq!(
            placed(&at(2, None), &[LETTER, (2000.0, 500.0)])
                .unwrap()
                .last()
                .unwrap()
                .1[2],
            1152.0
        );
        // A slide fills the view as "Fit page" has it (57.0), and a portrait page beside it keeps its measure.
        let screen = Drawing {
            width: 1920.0,
            height: 1032.0 + 48.0,
            ..at(1, None)
        };
        let slides = placed(&screen, &[(960.0, 540.0), LETTER]).unwrap();
        assert_eq!([slides[0].1[2], slides[0].1[3]], [1778.0, 1000.0]);
        let mixed = placed(&screen, &[LETTER, (960.0, 540.0)]).unwrap();
        assert_eq!(mixed[0].1[2], 920.0);
        assert!(placed(&at(4, None), &[LETTER; 3]).is_none());
        // At a zoom of its own, in the middle; not when it is wider than the view.
        let zoomed = |zoom| {
            placed(
                &Drawing {
                    zoom: Some(zoom),
                    ..at(1, None)
                },
                &[LETTER; 3],
            )
        };
        assert_eq!(zoomed(0.75).unwrap()[0], (1, [370.5, 64.0, 459.0, 594.0]));
        assert!(zoomed(2.0).is_none());
    }

    #[test]
    fn pages_scroll_as_far_as_the_document_goes() {
        let round = |page, top| {
            let d = Drawing {
                reach: 600.0,
                ..at(page, top)
            };
            let pages = placed(&d, &[LETTER; 3]).unwrap();
            (
                scrolls(&d, &pages, 3),
                pages.iter().map(|(n, _)| *n).collect::<Vec<_>>(),
            )
        };
        // At the start, nothing above; in the middle, as far as was drawn; at the end, nothing below.
        assert_eq!(round(1, None), ((0.0, 600.0), vec![1, 2]));
        assert_eq!(round(2, Some(0.4)), ((600.0, 600.0), vec![1, 2, 3]));
        // The foot of page 1 is 612 above the view: further than can be scrolled to, and not drawn.
        assert_eq!(round(2, Some(0.5)), ((600.0, 600.0), vec![2, 3]));
        assert_eq!(round(3, Some(0.9)), ((600.0, 0.0), vec![2, 3]));
        // A little way down the first page: back to the space above it, and no further.
        assert_eq!(round(1, Some(0.1)).0, (135.0, 600.0));
    }

    #[test]
    fn a_view_noted_under_another_appearance_is_not_used() {
        let dir = std::env::temp_dir().join(format!("pagewise-first-view-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let write = |v: &FirstView| {
            std::fs::write(dir.join(VIEW_FILE), serde_json::to_vec(v).unwrap()).unwrap()
        };
        // The first launch of all, and one before anything was noted.
        assert!(noted(&dir, true).unwrap().dark);
        std::fs::write(dir.join("recent.json"), "{}").unwrap();
        assert!(noted(&dir, false).is_none());
        write(&view(true, false));
        assert!(noted(&dir, false).is_some());
        assert!(noted(&dir, true).is_none());
        write(&view(false, true));
        assert!(noted(&dir, false).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_document_opens_as_it_was_left() {
        let recent = serde_json::json!({ "files": [
            { "path": "/a.pdf", "lastPage": 7, "lastTop": 0.25, "opens": { "zoom": "fit-width", "talked": true } },
            { "path": "/b.pdf", "opens": { "zoom": 0.75, "talked": false } },
            { "path": "/whole.pdf", "opens": { "zoom": "fit-page", "talked": false } },
            { "path": "/before-55.pdf", "lastPage": 3 },
        ] });
        let a = opening_of(&recent, "/a.pdf").unwrap();
        assert_eq!(
            (a.page, a.top, a.zoom, a.talked),
            (7, Some(0.25), None, true)
        );
        let b = opening_of(&recent, "/b.pdf").unwrap();
        assert_eq!(
            (b.page, b.top, b.zoom, b.talked),
            (1, None, Some(0.75), false)
        );
        assert_eq!(opening_of(&recent, "/whole.pdf"), None);
        assert_eq!(opening_of(&recent, "/before-55.pdf"), None);
        for never in [&recent, &serde_json::Value::Null] {
            assert_eq!(opening_of(never, "/c.pdf").unwrap().page, 1);
        }
    }

    #[test]
    fn the_panel_is_counted_where_it_will_open() {
        let with = |panel, panel_open| FirstView {
            panel,
            panel_open,
            ..view(true, false)
        };
        let right = |v, talked| beside_panel(v, talked, 1200.0).map(|v| v.insets[2]);
        let known = Some([425.0, 1200.0]);
        assert_eq!(right(with(known, None), true), Some(425.0));
        assert_eq!(right(with(known, None), false), Some(0.0));
        assert_eq!(right(with(known, Some(false)), true), Some(0.0));
        assert_eq!(right(with(known, Some(true)), false), Some(425.0));
        assert_eq!(right(with(None, None), true), None);
        assert_eq!(right(with(Some([425.0, 900.0]), None), true), None);
    }

    #[test]
    fn a_page_is_drawn_apart_from_the_app() {
        // As the app starts it, but for the program: the test binary is not the app.
        let pdf =
            std::env::temp_dir().join(format!("pagewise-first-view-{}.pdf", std::process::id()));
        std::fs::copy(
            concat!(env!("CARGO_MANIFEST_DIR"), "/resources/sample.pdf"),
            &pdf,
        )
        .unwrap();
        let mut d = at(1, None);
        d.scale = 1.0;
        let pixels = draw(&d, &pdf).expect("the sample is drawn");
        let px = |x: usize, y: usize| &pixels[(y * 1200 + x) * 4..][..3];
        assert_eq!(px(600, 10), [250; 3], "the bar");
        assert_eq!(px(20, 400), [236; 3], "the ground");
        assert_eq!(px(150, 70), [255; 3], "the page");
        assert!(pixels.chunks(4).any(|p| p[0] < 100), "its words");
        // What is drawn for scrolling begins as the same view, below what is above it.
        d.reach = 300.0;
        let sent = draw(&d, &pdf).expect("what is round it is drawn");
        let (told, round) = sent.split_at(ROOM_BYTES);
        assert_eq!(
            told[..8],
            0f64.to_le_bytes(),
            "nothing above the first page"
        );
        assert_eq!(round.len(), 1200 * (752 + 600) * 4);
        assert!(round[300 * 1200 * 4..][..752 * 1200 * 4] == pixels[48 * 1200 * 4..]);
        let _ = std::fs::remove_file(&pdf);
    }
}
