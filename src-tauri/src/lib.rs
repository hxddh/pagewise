mod annotate;
mod app_menu;
mod app_update;
mod confirm;
mod data_lock;
mod doc_check;
mod doc_index;
mod file_watch;
#[cfg(target_os = "macos")]
mod first_view;
#[cfg(windows)]
mod first_window;
mod fs_atomic;
mod grants;
mod inspect;
#[cfg(target_os = "macos")]
mod lights;
mod local_endpoints;
mod model_proxy;
mod ocr_cache;
mod ocr_native;
mod open_path;
#[cfg(target_os = "macos")]
mod quit;
mod record_files;
mod secrets;
mod store_io;
mod system_proxy;

use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use inspect::{DocumentModel, Rect, RegionText, TextItemRect};
use tauri::{Emitter, Manager, State};

use grants::AllowedPaths;

/// A document that is no longer where it was (a recent file moved or deleted):
/// coded like `doc_check`'s refusals so `open-error.ts` can say it in the reader's language.
const FILE_MISSING: &str = "file-missing";

fn canonicalize(path: &str) -> Result<PathBuf, String> {
    std::fs::canonicalize(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            doc_check::coded(FILE_MISSING, e)
        } else {
            format!("Invalid path: {e}")
        }
    })
}

fn ensure_allowed(allowed: &AllowedPaths, path: &str) -> Result<PathBuf, String> {
    let canon = canonicalize(path)?;
    if !allowed.can_read(&canon)? {
        return Err("path not authorized".to_string());
    }
    Ok(canon)
}

/// `ensure_allowed` for reading on in the open document: one renamed or moved
/// since is read from the snapshot it was opened as (52.0). Until then its
/// pages went blank one by one as the reader reached them.
fn ensure_open(allowed: &AllowedPaths, path: &str) -> Result<PathBuf, String> {
    ensure_allowed(allowed, path).or_else(|e| inspect::held_path(Path::new(path)).ok_or(e))
}

fn run_blocking_pdf<F, T>(f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + std::panic::UnwindSafe,
{
    match std::panic::catch_unwind(f) {
        Ok(result) => result,
        // A panic in the extractor is a file it could not parse: coded as
        // damaged (24.0) so the reader gets the translated next step.
        Err(_) => Err(doc_check::coded(
            doc_check::PDF_DAMAGED,
            "PDF processing failed — the file may be malformed or unsupported",
        )),
    }
}

// Nothing in the webview grants a path (21.0): see `grants` for where grants
// come from. `register_allowed_path` took any path the webview named.

/// Freshness stamp (modification time + size) for an authorized file.
///
/// The frontend keys its persistent page-index cache on this, so a file that was
/// rewritten in place can never be served page text that was extracted from its
/// previous contents.
#[tauri::command]
async fn file_stamp_cmd(path: String, allowed: State<'_, AllowedPaths>) -> Result<String, String> {
    let canon = ensure_allowed(&allowed, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let meta =
            std::fs::metadata(&canon).map_err(|e| format!("Failed to read file metadata: {e}"))?;
        doc_check::stamp_of_meta(&meta)
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// "Show in Finder" / "Show in folder" for the open document (47.0), from the
/// header's file name. Through the allowlist every file command checks, so the
/// webview can reveal the document the reader opened, or a file it just saved
/// through a save dialog (the export toast's action), and nothing else. That
/// holds only because the capability does not grant the plugin's own unscoped
/// `reveal_item_in_dir` (`opener:default` did, until 47.1.0);
/// `scripts/capability-scope.test.mjs` keeps it out.
#[tauri::command]
async fn reveal_document_cmd(
    app: tauri::AppHandle,
    path: String,
    allowed: State<'_, AllowedPaths>,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let canon = canonicalize(&path)?;
    if !allowed.can_reveal(&canon)? {
        return Err("path not authorized".to_string());
    }
    app.opener()
        .reveal_item_in_dir(&canon)
        .map_err(|e| format!("Could not show the file: {e}"))
}

/// The window's document (47.0): on macOS its title bar carries the file's proxy
/// icon — drag it, or ⌘-click the title for the folders it is in — as a document
/// window does. `None` when no document is open. Elsewhere there is nothing to set.
///
/// Async (47.1.0): `ensure_allowed` canonicalizes and may read the file, which on
/// a sleeping network share held the main thread. The check runs on a blocking
/// thread; only the AppKit call goes to the main thread. Of overlapping calls,
/// only the latest sets anything.
#[tauri::command]
async fn set_window_document(
    window: tauri::WebviewWindow,
    path: Option<String>,
) -> Result<(), String> {
    static CALLS: file_watch::Latest = file_watch::Latest::new();
    let ticket = CALLS.ticket();
    let app = window.app_handle().clone();
    let canon = match path {
        Some(p) => Some(
            tauri::async_runtime::spawn_blocking(move || {
                ensure_allowed(&app.state::<AllowedPaths>(), &p)
            })
            .await
            .map_err(|e| format!("Task join failed: {e}"))??,
        ),
        None => None,
    };
    if !CALLS.is_current(ticket) {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let ns_window = window.ns_window().map_err(|e| e.to_string())? as usize;
        window
            .run_on_main_thread(move || {
                if CALLS.is_current(ticket) {
                    macos_window::set_represented_file(ns_window, canon.as_deref())
                }
            })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, canon);
    Ok(())
}

#[cfg(target_os = "macos")]
mod macos_window {
    use objc2_app_kit::NSWindow;
    use objc2_foundation::{NSString, NSURL};
    use std::path::Path;

    /// Set (or clear) the file an `NSWindow` represents. Main thread only.
    pub(super) fn set_represented_file(ns_window: usize, path: Option<&Path>) {
        if ns_window == 0 {
            return;
        }
        // SAFETY: `ns_window` is the live `NSWindow*` Tauri handed out for this
        // window, used on the main thread, for the duration of this call.
        let window: &NSWindow = unsafe { &*(ns_window as *const NSWindow) };
        let url = path.map(|p| NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy())));
        window.setRepresentedURL(url.as_deref());
    }
}

/// Print (39.0): hand the open PDF to the system's default viewer for it, which
/// prints it. PageWise draws pages for reading, not for paper, and a viewer the
/// system already has does print dialogs, page ranges and duplex properly.
///
/// From Rust rather than the opener plugin's `open_path` command, which the
/// webview is not granted (it holds `opener:allow-open-url` with the default
/// URL scope and nothing else from the opener plugin): a
/// capability scope cannot say "the document that is open", but the allowlist
/// every file command checks can — only a PDF the reader opened goes out.
#[tauri::command]
async fn print_document_cmd(
    app: tauri::AppHandle,
    path: String,
    allowed: State<'_, AllowedPaths>,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let canon = ensure_allowed(&allowed, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        // Require BOTH a `.pdf` extension and `%PDF-` content sniffing so a polyglot
        // `.bat`/`.html`/`.vbs` carrying `%PDF-` can never be executed by OS openers (41.0).
        let has_pdf_ext = canon
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
        let is_pdf = has_pdf_ext
            && doc_check::read_head(&canon)
                .ok()
                .and_then(|head| doc_check::sniff(&head))
                == Some(doc_check::DocumentKind::Pdf);
        if !is_pdf {
            return Err("only a PDF is handed to the system viewer to print".to_string());
        }
        // Strip Windows `\\?\` verbatim prefix before handing off to msedge/ShellExecute (41.0).
        let path_str = grants::for_front_end(&canon);
        let viewer = print_viewer();
        match app.opener().open_path(path_str.clone(), viewer.as_deref()) {
            Ok(()) => Ok(()),
            Err(first_err) if cfg!(windows) && viewer.is_some() => {
                app.opener().open_path(path_str, None::<&str>).map_err(|e| {
                    format!("Could not open the system viewer ({first_err}; fallback: {e})")
                })
            }
            Err(e) => Err(format!("Could not open the system viewer: {e}")),
        }
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// The viewer that prints, named rather than left to the file association
/// so PageWise never hands the file back to itself when it is the default PDF app.
/// Preview ships with macOS, Edge with Windows (with fallback above if absent),
/// and on Linux we probe common non-PageWise PDF viewers before falling back.
fn print_viewer() -> Option<String> {
    if cfg!(target_os = "macos") {
        Some("Preview".to_string())
    } else if cfg!(windows) {
        Some("msedge".to_string())
    } else {
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::fs::PermissionsExt;
            const CANDIDATES: &[&str] = &[
                "evince",
                "okular",
                "atril",
                "xreader",
                "qpdfview",
                "mupdf",
                "zathura",
                "firefox",
                "chromium",
                "google-chrome",
            ];
            let path_env = std::env::var_os("PATH").unwrap_or_default();
            for cmd in CANDIDATES {
                for dir in std::env::split_paths(&path_env) {
                    let candidate = dir.join(cmd);
                    if let Ok(meta) = std::fs::metadata(&candidate) {
                        if meta.is_file() && (meta.permissions().mode() & 0o111) != 0 {
                            return Some((*cmd).to_string());
                        }
                    }
                }
            }
        }
        None
    }
}

/// Content fingerprint for an authorized file (`doc_check::content_identity`).
#[tauri::command]
async fn file_identity_cmd(
    path: String,
    allowed: State<'_, AllowedPaths>,
) -> Result<String, String> {
    let canon = ensure_allowed(&allowed, &path)?;
    tauri::async_runtime::spawn_blocking(move || file_identity(&canon))
        .await
        .map_err(|e| format!("Task join failed: {e}"))?
}

/// Whether a PDF carries what an earlier "PDF with evidence" export wrote: `preflight_document` saw it as it read the file.
#[tauri::command]
async fn has_evidence_cmd(path: String, allowed: State<'_, AllowedPaths>) -> Result<bool, String> {
    let canon = ensure_allowed(&allowed, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        doc_check::markers_of(&canon)
            .map(|m| m.evidence)
            .ok_or_else(|| "Failed to read file".to_string())
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

fn file_identity(path: &std::path::Path) -> Result<String, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("Failed to open file: {e}"))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("Failed to read file metadata: {e}"))?;
    let len = meta.len();
    let (identity, mut markers) = doc_check::content_identity_and_markers(file, len)
        .map_err(|e| format!("Failed to read file: {e}"))?;
    let is_pdf = doc_check::read_head(path)
        .ok()
        .and_then(|h| doc_check::sniff(&h))
        == Some(doc_check::DocumentKind::Pdf);
    markers.encrypted &= is_pdf;
    if let Ok(stamp) = doc_check::stamp_of_meta(&meta) {
        doc_check::record_markers(path, &stamp, Some(&identity), markers);
    }
    Ok(identity)
}

#[derive(serde::Serialize)]
struct PreflightDocument {
    kind: doc_check::DocumentKind,
    stamp: String,
    identity: String,
    /// The PDF declares encryption: nothing read from it may be persisted.
    encrypted: bool,
}

fn preflight_document(path: &Path) -> Result<PreflightDocument, String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).map_err(|e| format!("Read failed: {e}"))?;
    let meta = file.metadata().map_err(|e| format!("Read failed: {e}"))?;
    if !meta.is_file() {
        return Err(doc_check::coded(
            doc_check::UNSUPPORTED_TYPE,
            "not a PDF or a supported image",
        ));
    }
    let len = meta.len();
    if len > doc_check::MAX_DOCUMENT_BYTES {
        return Err(doc_check::coded(
            doc_check::FILE_TOO_LARGE,
            format!("{len} bytes; max {}", doc_check::MAX_DOCUMENT_BYTES),
        ));
    }
    let stamp = doc_check::stamp_of_meta(&meta)?;

    let mut head = [0u8; 1024];
    let read = file
        .read(&mut head)
        .map_err(|e| format!("Read failed: {e}"))?;
    let kind = doc_check::sniff(&head[..read]).ok_or_else(|| {
        doc_check::coded(
            doc_check::UNSUPPORTED_TYPE,
            "not a PDF or a supported image",
        )
    })?;
    file.seek(SeekFrom::Start(0))
        .map_err(|e| format!("Read failed: {e}"))?;
    // The same pass notes whether the bytes declare encryption (43): text
    // read from an encrypted PDF is never written to disk, by the document
    // index or the OCR cache, and the front end is told so it keeps such
    // text in memory only. And whether PageWise wrote in the file (60.0).
    let (identity, mut markers) = doc_check::content_identity_and_markers(&mut file, len)
        .map_err(|e| format!("Read failed: {e}"))?;
    markers.encrypted &= kind == doc_check::DocumentKind::Pdf;
    doc_check::record_markers(path, &stamp, Some(&identity), markers);

    Ok(PreflightDocument {
        kind,
        stamp,
        identity,
        encrypted: markers.encrypted,
    })
}

/// Single-IPC preflight combining `document_kind_cmd`, `file_stamp_cmd`, and
/// `file_identity_cmd` into one file open (27.0); the fingerprint reads the whole file (v31.2).
#[tauri::command]
async fn preflight_document_cmd(
    path: String,
    allowed: State<'_, AllowedPaths>,
) -> Result<PreflightDocument, String> {
    let canon = ensure_allowed(&allowed, &path)?;
    tauri::async_runtime::spawn_blocking(move || preflight_document(&canon))
        .await
        .map_err(|e| format!("Task join failed: {e}"))?
}

/// Parse a document once and hand back everything the app needs from it.
#[tauri::command]
async fn open_document_cmd(
    path: String,
    app: tauri::AppHandle,
    allowed: State<'_, AllowedPaths>,
    watcher: State<'_, file_watch::ActiveFileWatch>,
) -> Result<DocumentModel, String> {
    let canon = ensure_allowed(&allowed, &path)?;
    let canon_str = canon.to_str().ok_or("Invalid path encoding")?.to_string();
    let canon_for_watch = canon.clone();
    let watcher_clone = watcher.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Fast path (<10 ms reopen): serve compressed persistent snapshot when
        // `(path, mtime:size)` matches on disk (42.0). Never read or write
        // persistent snapshots for encrypted PDFs: `load_cached_model` checks
        // the session and the file's own bytes.
        //
        // Captured BEFORE the parse (43): a close during the parse clears the
        // session password, and the save below must still know these bytes
        // were decrypted.
        let unlocked_before = doc_check::has_unlocked_session(&canon_for_watch);
        let current_stamp = std::fs::metadata(&canon_for_watch)
            .ok()
            .and_then(|m| doc_check::stamp_of_meta(&m).ok());
        let index_dir = doc_index::app_index_dir(&app);
        if !unlocked_before {
            if let (Some(dir), Some(stamp)) = (index_dir.as_ref(), current_stamp.as_deref()) {
                if let Some(cached) = doc_index::load_cached_model(dir, &canon_str, stamp) {
                    watcher_clone.watch(&app, canon_for_watch, stamp.to_string());
                    return Ok(cached);
                }
            }
        }
        let model = run_blocking_pdf(|| inspect::open_document(&canon_str))?;
        // Armed with the stamp of the bytes just parsed, not the file's stamp
        // now: a recompile that landed during the parse must still read as a
        // change (v31 R-07). The front end re-arms with the stamp it commits.
        if let Some(stamp) = inspect::cached_stamp(&canon_str) {
            if let Some(dir) = index_dir {
                let was_unlocked =
                    unlocked_before || doc_check::has_unlocked_session(&canon_for_watch);
                if was_unlocked {
                    doc_index::remove_cached_model(&dir, &canon_str);
                } else {
                    let path_key = canon_str.clone();
                    let stamp_copy = stamp.clone();
                    let model_copy = model.clone();
                    // `save_cached_model` checks the session again, and the
                    // file's bytes for encryption, before writing anything.
                    std::thread::spawn(move || {
                        doc_index::save_cached_model(
                            &dir,
                            &path_key,
                            &stamp_copy,
                            &model_copy,
                            was_unlocked,
                        );
                    });
                }
            }
            watcher_clone.watch(&app, canon_for_watch, stamp);
        }
        Ok(model)
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// What a granted file is — PDF or image — by its content, after its size
/// (24.0). The front end used to decide by extension, so a TIFF on Windows or
/// a mislabelled file opened as something it was not.
#[tauri::command]
async fn document_kind_cmd(
    path: String,
    allowed: State<'_, AllowedPaths>,
) -> Result<doc_check::DocumentKind, String> {
    let canon = ensure_allowed(&allowed, &path)?;
    tauri::async_runtime::spawn_blocking(move || doc_check::check_document(&canon))
        .await
        .map_err(|e| format!("Task join failed: {e}"))?
}

/// Every text run on one page, with its position — used to point at a search
/// hit on the rendered page.
#[tauri::command]
async fn page_text_items_cmd(
    path: String,
    page: u32,
    expected_stamp: Option<String>,
    allowed: State<'_, AllowedPaths>,
) -> Result<Vec<TextItemRect>, String> {
    let canon = ensure_open(&allowed, &path)?;
    let canon_str = canon.to_str().ok_or("Invalid path encoding")?.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        run_blocking_pdf(|| {
            inspect::page_text_items_checked(&canon_str, page, expected_stamp.as_deref())
        })
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// The local OCR engine (v31/42.0), loaded on first use from the bundle's `ocr/`
/// directory (or `PAGEWISE_OCR_ASSETS` in development); interactive
/// region/page requests preempt background sweeps.
///
/// A failed load is remembered (43): until `OCR_LOAD_BACKOFF` has passed, or
/// the runtime files on disk change, every call answers with that failure
/// instead of loading PDFium, the models and (on macOS) CoreML again under the
/// lock — a missing runtime used to cost a full load attempt per page.
struct OcrEngineCell<E> {
    slot: std::sync::Mutex<Option<E>>,
    failure: std::sync::Mutex<Option<LoadFailure>>,
    backoff: std::time::Duration,
    /// When it last finished a page, and whether a thread waits to drop it once idle.
    used: std::sync::Mutex<(std::time::Instant, bool)>,
}

/// The engine keeps about a gigabyte (61.0); a reader who goes on reading has it back after this long.
const OCR_IDLE: std::time::Duration = std::time::Duration::from_secs(120);

#[derive(Clone)]
struct LoadFailure {
    at: std::time::Instant,
    error: String,
    /// The runtime files' stamp when it failed (`ocr_native::assets_stamp`).
    assets: Option<String>,
}

const OCR_LOAD_BACKOFF: std::time::Duration = std::time::Duration::from_secs(30);

impl<E> Default for OcrEngineCell<E> {
    fn default() -> Self {
        Self::with_backoff(OCR_LOAD_BACKOFF)
    }
}

impl<E> OcrEngineCell<E> {
    fn with_backoff(backoff: std::time::Duration) -> Self {
        Self {
            slot: std::sync::Mutex::new(None),
            failure: std::sync::Mutex::new(None),
            backoff,
            used: std::sync::Mutex::new((std::time::Instant::now(), false)),
        }
    }

    /// Notes a use; true when nobody is waiting yet to drop the engine, and the caller should.
    fn note_use(&self) -> bool {
        let mut used = self.used.lock().unwrap_or_else(|p| p.into_inner());
        used.0 = std::time::Instant::now();
        !std::mem::replace(&mut used.1, true)
    }

    /// Drops an engine unused for `idle`. True once there is nothing left to wait for. One at work is not idle.
    fn drop_if_idle(&self, idle: std::time::Duration) -> bool {
        let mut used = self.used.lock().unwrap_or_else(|p| p.into_inner());
        if used.0.elapsed() < idle {
            return false;
        }
        let mut slot = match self.slot.try_lock() {
            Ok(slot) => slot,
            // Left by a panic: taken for one at work, it was waited for without end (62.0).
            Err(std::sync::TryLockError::Poisoned(poisoned)) => {
                self.slot.clear_poison();
                poisoned.into_inner()
            }
            Err(std::sync::TryLockError::WouldBlock) => return false,
        };
        *slot = None;
        used.1 = false;
        true
    }

    /// The remembered load failure, while it still stands for these assets.
    fn recent_failure(&self, assets: Option<&str>) -> Option<String> {
        let failure = self.failure.lock().unwrap_or_else(|p| p.into_inner());
        failure
            .as_ref()
            .filter(|f| f.at.elapsed() < self.backoff && f.assets.as_deref() == assets)
            .map(|f| f.error.clone())
    }

    fn set_failure(&self, failure: Option<LoadFailure>) {
        *self.failure.lock().unwrap_or_else(|p| p.into_inner()) = failure;
    }
}

#[derive(Default, Clone)]
struct NativeOcrState {
    engine: Arc<OcrEngineCell<ocr_native::NativeOcr>>,
    interactive_waiters: Arc<std::sync::atomic::AtomicUsize>,
    /// The loaded engine's revision, so `ocr_native_status` answers without
    /// the engine lock once it has loaded.
    revision: Arc<std::sync::Mutex<Option<String>>>,
}

struct InteractiveGuard(Arc<std::sync::atomic::AtomicUsize>);
impl InteractiveGuard {
    fn acquire(counter: &Arc<std::sync::atomic::AtomicUsize>) -> Self {
        counter.fetch_add(1, Ordering::SeqCst);
        Self(Arc::clone(counter))
    }
}
impl Drop for InteractiveGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn native_ocr_paths(app: &tauri::AppHandle) -> Result<ocr_native::OcrPaths, String> {
    #[cfg(any(debug_assertions, test))]
    if let Some(dir) = std::env::var_os("PAGEWISE_OCR_ASSETS") {
        return Ok(ocr_native::paths_in(Path::new(&dir)));
    }
    let resources = app
        .path()
        .resource_dir()
        .map_err(|e| format!("No resource directory: {e}"))?;
    Ok(ocr_native::bundled_paths(&resources))
}

/// How long a background request waits for interactive ones to go first.
const BACKGROUND_YIELD: std::time::Duration = std::time::Duration::from_secs(15);

/// Wait (bounded) while interactive requests are queued for the engine.
fn yield_to_interactive(waiters: &std::sync::atomic::AtomicUsize) {
    let yield_until = std::time::Instant::now() + BACKGROUND_YIELD;
    while waiters.load(Ordering::SeqCst) > 0 && std::time::Instant::now() < yield_until {
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
}

fn with_native_ocr<T>(
    state: &NativeOcrState,
    paths: Result<ocr_native::OcrPaths, String>,
    interactive: bool,
    f: impl FnOnce(&ocr_native::NativeOcr) -> Result<T, String>,
) -> Result<T, String> {
    let assets = paths.as_ref().ok().map(ocr_native::assets_stamp);
    let result = with_engine_queued(
        &state.engine,
        &state.interactive_waiters,
        interactive,
        assets.as_deref(),
        || paths.clone().and_then(|p| ocr_native::NativeOcr::load(&p)),
        |o| {
            *state.revision.lock().unwrap_or_else(|p| p.into_inner()) =
                Some(o.revision().to_string());
            f(o)
        },
    );
    if state.engine.recent_failure(assets.as_deref()).is_some() {
        *state.revision.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
    if state.engine.note_use() {
        let engine = Arc::clone(&state.engine);
        std::thread::spawn(move || {
            while !engine.drop_if_idle(OCR_IDLE) {
                std::thread::sleep(OCR_IDLE / 4);
            }
            give_back_memory();
        });
    }
    result
}

/// glibc keeps freed memory for itself unless asked.
fn give_back_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        extern "C" {
            fn malloc_trim(pad: usize) -> i32;
        }
        // SAFETY: takes no pointer, and may be called from any thread.
        unsafe { malloc_trim(0) };
    }
}

/// `with_ocr_engine` behind the interactive queue: an interactive request
/// counts itself as waiting while it waits and runs; a background one first
/// lets any waiting interactive requests go (bounded by `BACKGROUND_YIELD`).
fn with_engine_queued<E, T>(
    cell: &OcrEngineCell<E>,
    waiters: &Arc<std::sync::atomic::AtomicUsize>,
    interactive: bool,
    assets: Option<&str>,
    load: impl Fn() -> Result<E, String>,
    f: impl FnOnce(&E) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = interactive.then(|| InteractiveGuard::acquire(waiters));
    if !interactive {
        yield_to_interactive(waiters);
    }
    with_ocr_engine(cell, assets, load, f)
}

/// Pages a background OCR batch recognises per hold of the engine lock (43).
/// A whole 8-page batch used to hold it for one parallel call, so a region the
/// reader drew waited for all eight; between chunks, the lock is released and
/// queued interactive requests go first. Two keeps the engine's workers busy.
const BACKGROUND_CHUNK_PAGES: usize = 2;

/// Run `pages` in chunks of `chunk`, each its own engine call, so the lock is
/// released (and interactive requests can go) between them.
fn in_background_chunks<T>(
    pages: &[u32],
    chunk: usize,
    mut run: impl FnMut(&[u32]) -> Result<Vec<T>, String>,
) -> Result<Vec<T>, String> {
    let mut out = Vec::with_capacity(pages.len());
    for part in pages.chunks(chunk.max(1)) {
        out.extend(run(part)?);
    }
    Ok(out)
}

fn load_ocr_safely<E>(load: &impl Fn() -> Result<E, String>) -> Result<E, String> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(load)) {
        Ok(res) => res,
        Err(_) => Err("Local OCR engine panicked while loading".to_string()),
    }
}

/// Run `f` on the engine in `cell`: loaded on first use, a failed load
/// remembered for the cell's backoff (or until `assets` changes), the lock
/// waited for at most 100 s, an engine a panic left behind reloaded, and a
/// panic inside `f` or `load` turned into an error (39.0/42.0/43).
fn with_ocr_engine<E, T>(
    cell: &OcrEngineCell<E>,
    assets: Option<&str>,
    load: impl Fn() -> Result<E, String>,
    f: impl FnOnce(&E) -> Result<T, String>,
) -> Result<T, String> {
    let engine = &cell.slot;
    // Bounded: a recognition that never returns must not queue every later
    // page behind it forever; the front end stops asking for the session.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(100);
    let mut guard = loop {
        match engine.try_lock() {
            Ok(guard) => break guard,
            // Held by a thread that panicked outside the catch below: whatever
            // the engine was doing is unknown, so it is loaded afresh.
            Err(std::sync::TryLockError::Poisoned(poisoned)) => {
                let mut guard = poisoned.into_inner();
                *guard = None;
                engine.clear_poison();
                break guard;
            }
            Err(std::sync::TryLockError::WouldBlock) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            Err(std::sync::TryLockError::WouldBlock) => return Err("OCR engine busy".to_string()),
        }
    };
    if guard.is_none() {
        if let Some(error) = cell.recent_failure(assets) {
            return Err(error);
        }
        match load_ocr_safely(&load) {
            Ok(loaded) => {
                cell.set_failure(None);
                *guard = Some(loaded);
            }
            Err(error) => {
                cell.set_failure(Some(LoadFailure {
                    at: std::time::Instant::now(),
                    error: error.clone(),
                    assets: assets.map(str::to_string),
                }));
                return Err(error);
            }
        }
    }
    let Some(ocr) = guard.as_ref() else {
        return Err("OCR engine unavailable".to_string());
    };
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(ocr))) {
        Ok(result) => result,
        Err(_) => {
            *guard = None;
            Err("Local OCR failed on this page; the engine restarts for the next one".to_string())
        }
    }
}

#[derive(serde::Serialize)]
struct NativeOcrStatus {
    available: bool,
    revision: Option<String>,
    error: Option<String>,
}

/// Whether local OCR runs natively, loading the engine if it has not been.
///
/// Not an interactive request (43): it neither holds back background sweeps
/// nor needs the engine lock once the engine has loaded (or failed to, within
/// the backoff) — the answer is read from state.
#[tauri::command]
async fn ocr_native_status(
    app: tauri::AppHandle,
    ocr: State<'_, NativeOcrState>,
) -> Result<NativeOcrStatus, String> {
    let state = ocr.inner().clone();
    let paths = native_ocr_paths(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let assets = paths.as_ref().ok().map(ocr_native::assets_stamp);
        if let Some(error) = state.engine.recent_failure(assets.as_deref()) {
            return Ok(NativeOcrStatus {
                available: false,
                revision: None,
                error: Some(error),
            });
        }
        if let Some(revision) = state
            .revision
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
        {
            return Ok(NativeOcrStatus {
                available: true,
                revision: Some(revision),
                error: None,
            });
        }
        Ok(
            match with_native_ocr(&state, paths, false, |o| Ok(o.revision().to_string())) {
                Ok(revision) => NativeOcrStatus {
                    available: true,
                    revision: Some(revision),
                    error: None,
                },
                Err(e) => NativeOcrStatus {
                    available: false,
                    revision: None,
                    error: Some(e),
                },
            },
        )
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Recognise one page of a granted document: a PDF page from the snapshot
/// pinned to `expected_stamp` (decrypted already, for an unlocked file), or a
/// standalone image as displayed. With `region` (PDF points: x, y, width,
/// height, bottom-left origin), only that part of it (v31 A9).
#[tauri::command]
// Each argument is a field of the IPC call the front end makes (`invoke`
// names them); bundling them in a struct would change that contract.
#[allow(clippy::too_many_arguments)]
async fn ocr_native_page(
    path: String,
    page: u32,
    expected_stamp: Option<String>,
    dpi: f32,
    region: Option<[f64; 4]>,
    allowed: State<'_, AllowedPaths>,
    app: tauri::AppHandle,
    ocr: State<'_, NativeOcrState>,
) -> Result<ocr_native::OcrPageOut, String> {
    let canon = ensure_open(&allowed, &path)?;
    let state = ocr.inner().clone();
    let paths = native_ocr_paths(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let held = inspect::held_path(&canon).is_some();
        let kind = if held {
            doc_check::DocumentKind::Pdf
        } else {
            doc_check::check_document(&canon)?
        };
        if kind == doc_check::DocumentKind::Pdf {
            let bytes = inspect::cached_pdf_for_stamp(&canon, expected_stamp.as_deref())?;
            let dpi = dpi.clamp(72.0, 400.0);
            with_native_ocr(&state, paths, true, |o| match region {
                Some(rect) => o.pdf_region(&bytes, page, rect, dpi),
                None => o
                    .pdf_pages(&bytes, &[page], dpi)?
                    .into_iter()
                    .next()
                    .ok_or_else(|| "page not rendered".to_string()),
            })
        } else {
            let bytes = std::fs::read(&canon).map_err(|e| format!("Failed to read file: {e}"))?;
            with_native_ocr(&state, paths, true, |o| match region {
                Some(rect) => o.image_region(&bytes, rect),
                None => o.image(&bytes),
            })
        }
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Recognise a batch of PDF pages in one PDFium load and one parallel ONNX
/// recognition call so multi-worker `OarOcrEngine` runs at full speed (41.0).
#[tauri::command]
async fn ocr_native_pages(
    path: String,
    pages: Vec<u32>,
    expected_stamp: Option<String>,
    dpi: f32,
    allowed: State<'_, AllowedPaths>,
    app: tauri::AppHandle,
    ocr: State<'_, NativeOcrState>,
) -> Result<Vec<ocr_native::OcrPageOut>, String> {
    if pages.is_empty() {
        return Ok(Vec::new());
    }
    if pages.len() > 8 {
        return Err("OCR batch too large (max 8 pages)".to_string());
    }
    let canon = ensure_open(&allowed, &path)?;
    let state = ocr.inner().clone();
    let paths = native_ocr_paths(&app);
    tauri::async_runtime::spawn_blocking(move || {
        if inspect::held_path(&canon).is_none() {
            doc_check::check_size(&canon)?;
        }
        let bytes = inspect::cached_pdf_for_stamp(&canon, expected_stamp.as_deref())?;
        let dpi = dpi.clamp(72.0, 400.0);
        in_background_chunks(&pages, BACKGROUND_CHUNK_PAGES, |part| {
            with_native_ocr(&state, paths.clone(), false, |o| {
                o.pdf_pages(&bytes, part, dpi)
            })
        })
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Read the text under a selection rectangle (top-left origin, PDF points).
#[tauri::command]
async fn extract_region_cmd(
    path: String,
    page: u32,
    rect: Rect,
    expected_stamp: Option<String>,
    allowed: State<'_, AllowedPaths>,
) -> Result<RegionText, String> {
    let canon = ensure_open(&allowed, &path)?;
    let canon_str = canon.to_str().ok_or("Invalid path encoding")?.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        run_blocking_pdf(|| {
            inspect::extract_region_checked(&canon_str, page, rect, expected_stamp.as_deref())
        })
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

#[derive(Clone, Default)]
struct FileReadCancel(Arc<AtomicU64>);

impl FileReadCancel {
    fn advance_to(&self, min_gen: Option<u64>) {
        if let Some(target) = min_gen {
            self.0.fetch_max(target, Ordering::SeqCst);
        } else {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }
}

fn is_read_cancelled(cancel: &AtomicU64, req_gen: Option<u64>, gen_at_start: u64) -> bool {
    let cur = cancel.load(Ordering::SeqCst);
    match req_gen {
        // Monotonic generation from JS: a prior cancel (`min_gen <= req_gen - 1`
        // bumps `cancel` to `min_gen`) only cancels reads strictly older than `cur`.
        Some(g) => cur > g,
        None => cur != gen_at_start,
    }
}

#[tauri::command]
fn cancel_file_read_cmd(cancel: State<'_, FileReadCancel>, min_gen: Option<u64>) {
    cancel.advance_to(min_gen);
}

/// Maximum file size for `read_file_bytes` (256 MiB). The same cap
/// `open_document` and `document_kind_cmd` check before a file opens (24.0),
/// so a file the previews cannot read is refused at the door, not per page.
const MAX_READ_BYTES: u64 = doc_check::MAX_DOCUMENT_BYTES;
const READ_CHUNK_BYTES: usize = 1024 * 1024;

fn read_file_with_cancel(
    path: &Path,
    cancel: &Arc<AtomicU64>,
    req_gen: Option<u64>,
    gen_at_start: u64,
) -> Result<Vec<u8>, String> {
    if is_read_cancelled(cancel, req_gen, gen_at_start) {
        return Err("Read cancelled".to_string());
    }
    let mut file = File::open(path).map_err(|e| format!("Read failed: {e}"))?;
    let len = file
        .metadata()
        .map_err(|e| format!("Read failed: {e}"))?
        .len();
    if len > MAX_READ_BYTES {
        return Err(doc_check::coded(
            doc_check::FILE_TOO_LARGE,
            format!("{len} bytes; max {MAX_READ_BYTES}"),
        ));
    }
    let mut buf = Vec::with_capacity(len.min(MAX_READ_BYTES) as usize);
    let mut chunk = vec![0u8; READ_CHUNK_BYTES];
    loop {
        if is_read_cancelled(cancel, req_gen, gen_at_start) {
            return Err("Read cancelled".to_string());
        }
        let n = file
            .read(&mut chunk)
            .map_err(|e| format!("Read failed: {e}"))?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() as u64 > MAX_READ_BYTES {
            return Err(doc_check::coded(
                doc_check::FILE_TOO_LARGE,
                format!("{} bytes; max {MAX_READ_BYTES}", buf.len()),
            ));
        }
    }
    Ok(buf)
}

#[tauri::command]
async fn unlock_pdf_cmd(
    path: String,
    password: String,
    app: tauri::AppHandle,
    allowed: State<'_, AllowedPaths>,
) -> Result<(), String> {
    let canon = ensure_allowed(&allowed, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        run_blocking_pdf(|| inspect::unlock_pdf(&canon, &password))?;
        // Whatever the preflight saw, this document's identity is now known
        // to be an encrypted one: the OCR cache refuses to persist under it.
        if let Ok(identity) = file_identity(&canon) {
            doc_check::mark_identity_encrypted(&identity);
        }
        if let (Some(dir), Some(path_str)) = (doc_index::app_index_dir(&app), canon.to_str()) {
            doc_index::remove_cached_model(&dir, path_str);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

#[tauri::command]
async fn close_document_cmd(
    path: String,
    watcher: State<'_, file_watch::ActiveFileWatch>,
) -> Result<(), String> {
    let watcher_clone = watcher.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let raw_path = Path::new(&path);
        let canon = std::fs::canonicalize(raw_path).unwrap_or_else(|_| raw_path.to_path_buf());
        let key = doc_check::clean_path_key(&canon);
        watcher_clone.unwatch_if_matches(&key);
        doc_check::remove_session_password(&key);
        inspect::evict_cached_pdf(&key);
        ocr_native::clear_renderable_cache();
        // Also clear non-canonical fallback key in case the file was deleted/unlinked before close.
        if raw_path != key {
            doc_check::remove_session_password(raw_path);
            inspect::evict_cached_pdf(raw_path);
        }
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))
}

/// The bytes `read_file_bytes` hands back: the cached PDF buffer itself, shared
/// with the parser's cache, or a buffer read for this call alone.
enum FileBytes {
    Shared(Arc<Vec<u8>>),
    Owned(Vec<u8>),
}

/// Slices of a shared buffer sent per message (39.0). The IPC body has to own
/// its bytes (`InvokeResponseBody::Raw(Vec<u8>)`), and a cached PDF is shared
/// with the parser, so handing it back whole meant a full copy of the file —
/// 256 MB more at the peak for the largest one. In slices the extra memory is
/// one slice, and a cancelled read stops between slices.
const SEND_CHUNK_BYTES: usize = 4 * 1024 * 1024;

/// Send `bytes` as one header (`{"len": n}`) and then the bytes in order,
/// checking `cancelled` before each slice. Returns the length sent.
fn send_file_bytes(
    bytes: FileBytes,
    cancelled: impl Fn() -> bool,
    mut send: impl FnMut(tauri::ipc::InvokeResponseBody) -> Result<(), String>,
) -> Result<u64, String> {
    use tauri::ipc::InvokeResponseBody;
    let len = match &bytes {
        FileBytes::Shared(b) => b.len(),
        FileBytes::Owned(b) => b.len(),
    };
    send(InvokeResponseBody::Json(format!("{{\"len\":{len}}}")))?;
    match bytes {
        FileBytes::Owned(b) if b.len() <= SEND_CHUNK_BYTES => {
            if !b.is_empty() {
                send(InvokeResponseBody::Raw(b))?;
            }
        }
        FileBytes::Owned(b) => {
            for chunk in b.chunks(SEND_CHUNK_BYTES) {
                if cancelled() {
                    return Err("Read cancelled".to_string());
                }
                send(InvokeResponseBody::Raw(chunk.to_vec()))?;
            }
        }
        FileBytes::Shared(b) => {
            for chunk in b.chunks(SEND_CHUNK_BYTES) {
                if cancelled() {
                    return Err("Read cancelled".to_string());
                }
                send(InvokeResponseBody::Raw(chunk.to_vec()))?;
            }
        }
    }
    Ok(len as u64)
}

/// A granted file's bytes, streamed through `on_chunk` (see `send_file_bytes`);
/// resolves with the length once every slice is sent.
#[tauri::command]
async fn read_file_bytes(
    path: String,
    gen: Option<u64>,
    expected_stamp: Option<String>,
    on_chunk: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
    allowed: State<'_, AllowedPaths>,
    cancel: State<'_, FileReadCancel>,
) -> Result<u64, String> {
    let canon = ensure_open(&allowed, &path)?;
    let cancel_gen = cancel.inner().0.clone();
    let gen_at_start = cancel_gen.load(Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        let cancelled = || is_read_cancelled(&cancel_gen, gen, gen_at_start);
        let bytes = file_bytes(
            &canon,
            expected_stamp.as_deref(),
            &cancel_gen,
            gen,
            gen_at_start,
        )?;
        if cancelled() {
            return Err("Read cancelled".to_string());
        }
        send_file_bytes(bytes, cancelled, |body| {
            on_chunk.send(body).map_err(|e| format!("Read failed: {e}"))
        })
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// The largest slice `read_file_range` hands back in one call. pdf.js asks in
/// `rangeChunkSize` pieces (64 KiB, `pdf.ts`) and merges adjacent ones, so one
/// large image is one request; past this the web view reads the file whole.
const MAX_RANGE_BYTES: u64 = 64 * 1024 * 1024;

/// The open PDF's snapshot, for range reads (46.0): the same shared buffer
/// `read_file_bytes` sends whole, so pdf.js sees one consistent file — the
/// decrypted one after an unlock, the pinned one after a failed reload — and
/// only a PDF is served this way.
fn pdf_snapshot(canon: &Path, expected_stamp: Option<&str>) -> Result<Arc<Vec<u8>>, String> {
    let never = Arc::new(AtomicU64::new(0));
    match file_bytes(canon, expected_stamp, &never, None, 0)? {
        FileBytes::Shared(bytes) => Ok(bytes),
        FileBytes::Owned(_) => Err("only a PDF is read by range".to_string()),
    }
}

/// `[start, end)` clamped to `len`, or why it cannot be served.
fn clamp_range(start: u64, end: u64, len: u64) -> Result<std::ops::Range<usize>, String> {
    if start > end || start >= len {
        return Err(format!(
            "range {start}..{end} is outside the file ({len} bytes)"
        ));
    }
    let end = end.min(len);
    if end - start > MAX_RANGE_BYTES {
        return Err(format!(
            "range of {} bytes is over the {MAX_RANGE_BYTES}-byte cap",
            end - start
        ));
    }
    Ok(start as usize..end as usize)
}

/// The open PDF's length, so pdf.js can ask for ranges of it (46.0).
#[tauri::command]
async fn pdf_byte_length(
    path: String,
    expected_stamp: Option<String>,
    allowed: State<'_, AllowedPaths>,
) -> Result<u64, String> {
    let canon = ensure_open(&allowed, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        pdf_snapshot(&canon, expected_stamp.as_deref()).map(|b| b.len() as u64)
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Bytes `[start, end)` of the open PDF (46.0). A large file's first page no
/// longer waits for the whole file to cross into the web view: pdf.js reads
/// the trailer, the cross-reference table and what page 1 needs, and asks for
/// the rest as it draws.
#[tauri::command]
async fn read_file_range(
    path: String,
    start: u64,
    end: u64,
    expected_stamp: Option<String>,
    allowed: State<'_, AllowedPaths>,
) -> Result<tauri::ipc::Response, String> {
    let canon = ensure_open(&allowed, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = pdf_snapshot(&canon, expected_stamp.as_deref())?;
        let range = clamp_range(start, end, bytes.len() as u64)?;
        Ok(tauri::ipc::Response::new(bytes[range].to_vec()))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

fn file_bytes(
    canon: &Path,
    expected_stamp: Option<&str>,
    cancel_gen: &Arc<AtomicU64>,
    gen: Option<u64>,
    gen_at_start: u64,
) -> Result<FileBytes, String> {
    if inspect::held_path(canon).is_some() {
        return inspect::cached_pdf_for_stamp(canon, expected_stamp).map(FileBytes::Shared);
    }
    doc_check::check_size(canon)?;
    if is_read_cancelled(cancel_gen, gen, gen_at_start) {
        return Err("Read cancelled".to_string());
    }
    let is_pdf = || {
        doc_check::read_head(canon)
            .ok()
            .and_then(|h| doc_check::sniff(&h))
            == Some(doc_check::DocumentKind::Pdf)
    };
    // The snapshot the document on screen was read from (v31 R-08): after a
    // reload that failed and was rolled back, the newest cached snapshot is
    // the file that failed, not the one whose text is shown.
    if let Some(exp) = expected_stamp.filter(|s| !s.is_empty()) {
        if is_pdf() {
            return inspect::cached_pdf_for_stamp(canon, Some(exp)).map(FileBytes::Shared);
        }
    }
    if let Some(arc_bytes) = inspect::cached_pdf_arc(canon) {
        return Ok(FileBytes::Shared(arc_bytes));
    }
    // Coalesce cold PDF reads with concurrent `open_document_cmd` through
    // `inspect::load_or_cached_pdf_arc` (`LOADING_PDF` single-flight) so opening
    // a large PDF never reads it twice from disk into 2x RAM (30.0).
    if is_pdf() {
        return inspect::load_or_cached_pdf_arc(canon).map(FileBytes::Shared);
    }
    read_file_with_cancel(canon, cancel_gen, gen, gen_at_start).map(FileBytes::Owned)
}

/// Where a save-as write may go: `(authorized parent, target)`.
///
/// Authorized ONLY by a save dialog having returned exactly this path, and
/// only once (22.0 — it was the dialog's whole folder for the session).
/// Deliberately NOT authorized by the target being a granted document: every
/// opened document would then be a write target too.
fn write_target(allowed: &AllowedPaths, path: &str) -> Result<(PathBuf, PathBuf), String> {
    let target = PathBuf::from(path);
    let parent = target
        .parent()
        .ok_or_else(|| "Invalid path: no parent directory".to_string())?;
    let file_name = target
        .file_name()
        .ok_or_else(|| "Invalid path: no file name".to_string())?;
    let canon_parent = std::fs::canonicalize(parent).map_err(|e| format!("Invalid path: {e}"))?;

    // Reject any file name that contains path separators or traversal — the
    // write must stay directly inside the authorized parent directory.
    let name_str = file_name
        .to_str()
        .ok_or_else(|| "Invalid path: bad file name encoding".to_string())?;
    if name_str == ".." || name_str == "." || name_str.contains('/') || name_str.contains('\\') {
        return Err("path not authorized".to_string());
    }

    // Do NOT canonicalize the leaf: canonicalize() requires the final path
    // component to already exist, which would break saving to a NEW file name.
    let resolved = canon_parent.join(file_name);
    if !allowed.take_write(&resolved)? {
        return Err("path not authorized".to_string());
    }
    Ok((canon_parent, resolved))
}

/// Run immediately before writing (minimizes the check→write TOCTOU window):
/// reject a symlink leaf outright. Path::exists() follows symlinks and returns
/// false for a DANGLING one, which would otherwise let the write follow it and
/// create a file outside the authorized directory.
fn check_write_leaf(resolved: &Path, canon_parent: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(resolved) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("path not authorized".to_string());
            }
            let canon_resolved =
                std::fs::canonicalize(resolved).map_err(|e| format!("Invalid path: {e}"))?;
            if !canon_resolved.starts_with(canon_parent) {
                return Err("path not authorized".to_string());
            }
            Ok(())
        }
        // New file — no existing target to resolve; the parent is authorized.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Invalid path: {e}")),
    }
}

#[tauri::command]
async fn write_text_file(
    path: String,
    content: String,
    allowed: State<'_, AllowedPaths>,
) -> Result<(), String> {
    let (canon_parent, resolved) = write_target(&allowed, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        check_write_leaf(&resolved, &canon_parent)?;
        // Atomic like every other write (21.0): an export that fails midway
        // leaves the file that was there, not half of a new one.
        store_io::write_atomic(&resolved, content.as_bytes())
            .map_err(|e| format!("Write failed: {e}"))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Write a copy of the open PDF with the reader's evidence as annotations
/// (14.1, `annotate.rs`). Returns how many were written. Never over the source.
#[tauri::command]
async fn export_annotated_pdf(
    path: String,
    out_path: String,
    annotations: Vec<annotate::AnnotationIn>,
    expected_stamp: Option<String>,
    keep_earlier: Option<bool>,
    allowed: State<'_, AllowedPaths>,
) -> Result<usize, String> {
    let source = ensure_open(&allowed, &path)?;
    let (canon_parent, resolved) = write_target(&allowed, &out_path)?;
    tauri::async_runtime::spawn_blocking(move || {
        check_write_leaf(&resolved, &canon_parent)?;
        if std::fs::canonicalize(&resolved).is_ok_and(|p| p == source) {
            return Err("Choose a new file: the open document is not overwritten".to_string());
        }
        run_blocking_pdf(|| {
            annotate::annotate_file_checked(
                &source,
                &resolved,
                &annotations,
                expected_stamp.as_deref(),
                keep_earlier.unwrap_or(false),
            )
        })
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Closing asks the page, which saves first (`useWorkbench`), and a page that
/// has hung cannot answer: its window could then not be closed at all (52.0).
/// The page says at once that it has heard; one that has not within
/// `CLOSE_ANSWER` is closed without it. How long saving then takes is its own.
#[derive(Default)]
struct CloseAsked {
    asked: AtomicU64,
    heard: AtomicU64,
}

const CLOSE_ANSWER: std::time::Duration = std::time::Duration::from_secs(5);

impl CloseAsked {
    fn ask(&self) -> u64 {
        self.asked.fetch_add(1, Ordering::SeqCst) + 1
    }
    fn hear(&self) {
        self.heard
            .store(self.asked.load(Ordering::SeqCst), Ordering::SeqCst);
    }
    fn unheard(&self, ask: u64) -> bool {
        self.heard.load(Ordering::SeqCst) < ask
    }
}

/// When the window appeared and the first page was drawn, for the check of the
/// installed app (52.0): a line each, in milliseconds since 1970, in the file
/// `PAGEWISE_TIMES` names. Nothing is written, or measured, without it.
fn note_time(what: &str) {
    use std::io::Write;
    let Some(path) = std::env::var_os("PAGEWISE_TIMES") else {
        return;
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let _ = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut f| writeln!(f, "{what} {now}"));
}

/// The web view has drawn a page, or (`drawn` false) asks for a password or says what is wrong instead.
#[tauri::command]
fn page_drawn_cmd(_app: tauri::AppHandle, drawn: bool) -> f64 {
    if drawn {
        note_time("page");
    }
    #[cfg(target_os = "macos")]
    {
        // How far the reader has scrolled the page drawn before this one: the web view goes there under it (56.0).
        let moved = first_view::stop_scrolling();
        let after = match (drawn, moved != 0.0) {
            (false, _) => 0,
            (true, false) => 50,
            (true, true) => 400,
        };
        first_view::over(&_app, std::time::Duration::from_millis(after));
        moved
    }
    #[cfg(not(target_os = "macos"))]
    0.0
}

#[tauri::command]
fn close_heard_cmd(state: State<'_, CloseAsked>) {
    state.hear();
}

/// Where the traffic lights sit over the overlaid title bar (46.0): the close
/// button's left edge and the middle of all three, in points from the window's
/// top-left corner. `--titlebar-inset` in tokens.css is the first plus the width
/// they span, and the second is the middle of `--topbar-h` (both checked by a
/// test below). `lights.rs` keeps them there.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const TRAFFIC_LIGHTS: (f64, f64) = (14.0, 24.0);
/// The width of the three traffic lights, close button's edge to zoom button's edge:
/// macOS 26's, the widest (54 before).
#[cfg(test)]
const TRAFFIC_LIGHTS_SPAN: f64 = 60.0;

/// File ▸ Open Recent (46.0): the front end's list of recent files, newest first.
#[tauri::command]
fn set_recent_menu(
    app: tauri::AppHandle,
    entries: Vec<app_menu::RecentMenuEntry>,
) -> Result<(), String> {
    app_menu::set_recent(&app, entries).map_err(|e| e.to_string())
}

/// The main window, from its entry in tauri.conf.json (`"create": false`, so it is
/// made here, once). Built rather than declared because two settings are
/// platform-only and the platform config files replace the whole `windows` array:
///
/// - macOS: the title bar folded into the app's header (v34) — the traffic lights
///   over the webview and no title text. (The window config has `titleBarStyle` /
///   `hiddenTitle` too, but only as part of a macOS copy of the whole window entry;
///   there is still no runtime setter for a hidden title in Tauri 2.13.) The front
///   end keeps its controls clear of the lights and makes the header the drag
///   handle (src/lib/titlebar.ts).
/// - Windows: WebView2's browser keys off (v35). F5 and Ctrl+R reloaded the page —
///   the conversation in memory with it — and Ctrl+P printed the webview. Editing
///   keys (copy, paste, undo) are not browser keys and keep working. Ctrl+P still
///   reaches the page as a key, and since 39.0 the front end answers it: the open
///   PDF goes to the system viewer to print (`print_document_cmd`).
fn create_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<()> {
    if app.get_webview_window("main").is_some() {
        return Ok(());
    }
    let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
    else {
        return Ok(());
    };
    let dev_url = if cfg!(debug_assertions) {
        app.config().build.dev_url.clone()
    } else {
        None
    };
    let nav_app = app.clone();
    let popup_app = app.clone();
    // The webview only ever shows the app itself (43). A link the page did
    // not mean to follow in place — a URL in a model answer, a PDF's link —
    // opens in the system browser; anything else is refused. Before, a
    // navigation away replaced the whole app (the conversation with it) by
    // a page that would then have had the app's IPC bridge.
    let builder = tauri::WebviewWindowBuilder::from_config(app, &config)?
        .on_navigation(
            move |url| match navigation_decision(url, dev_url.as_ref()) {
                Navigation::Allow => true,
                Navigation::OpenExternal => {
                    ask_to_open(&nav_app, url);
                    false
                }
                Navigation::Deny => false,
            },
        )
        // `window.open` / `target=_blank`: never a second webview window.
        .on_new_window(move |url, _features| {
            if navigation_decision(&url, None) == Navigation::OpenExternal {
                ask_to_open(&popup_app, &url);
            }
            tauri::webview::NewWindowResponse::Deny
        });
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(windows)]
    let builder = builder.browser_accelerator_keys(false);
    #[cfg(windows)]
    let at_once = first_window::first_launch(app);
    #[cfg(not(windows))]
    let at_once = false;
    #[cfg(windows)]
    let builder = if at_once {
        let color = first_window::color();
        first_window::paint(color);
        builder.transparent(false).background_color(color)
    } else {
        builder
    };
    // Shown once the page has loaded (52.0). WebKitGTK holds the main thread for
    // half a second at a window's first draw when the page has no frame for it
    // yet, and everything else waited behind that; elsewhere it is an empty
    // window less. A page that never loads must not leave an app without a
    // window, so it is shown after `SHOW_ANYWAY` whatever happens.
    if at_once {
        note_time("window");
    }
    let window = builder
        .visible(at_once)
        .on_page_load(|window, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                show_once(&window);
            }
        })
        .build()?;
    fit_to_screen(&window);
    let late = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SHOW_ANYWAY);
        show_once(&late);
    });
    #[cfg(target_os = "macos")]
    lights::hold(
        window.ns_window()? as usize,
        TRAFFIC_LIGHTS.0,
        TRAFFIC_LIGHTS.1,
    );
    Ok(())
}

const SHOW_ANYWAY: std::time::Duration = std::time::Duration::from_secs(3);

/// Show a window that is still hidden. A page loaded again later (a reload in
/// development) does not bring forward one the reader has put away.
fn show_once<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    static SHOWN: std::sync::Once = std::sync::Once::new();
    SHOWN.call_once(|| {
        let _ = window.show();
        let _ = window.set_focus();
        note_time("window");
    });
}

/// The largest inner size, in physical pixels, that a window with `frame`
/// around it can have on a screen with `area` free, or None when `inner` fits.
fn fitted(inner: (u32, u32), frame: (u32, u32), area: (u32, u32)) -> Option<(u32, u32)> {
    let room = (
        area.0.saturating_sub(frame.0),
        area.1.saturating_sub(frame.1),
    );
    if room.0 == 0 || room.1 == 0 || (inner.0 <= room.0 && inner.1 <= room.1) {
        return None;
    }
    Some((inner.0.min(room.0), inner.1.min(room.1)))
}

/// A window no larger than the screen it opens on (52.0): on a 1366×768 laptop,
/// or at 150% scaling, 1200×800 put the foot of the page and the ask bar under
/// the taskbar, and the smallest size allowed was itself too tall to bring them back.
fn fit_to_screen<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let (Ok(Some(monitor)), Ok(inner), Ok(outer)) = (
        window.current_monitor(),
        window.inner_size(),
        window.outer_size(),
    ) else {
        return;
    };
    if window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let area = monitor.work_area().size;
    let frame = (
        outer.width.saturating_sub(inner.width),
        outer.height.saturating_sub(inner.height),
    );
    let Some((width, height)) = fitted(
        (inner.width, inner.height),
        frame,
        (area.width, area.height),
    ) else {
        return;
    };
    let size = tauri::PhysicalSize::new(width, height);
    let least = tauri::LogicalSize::new(900.0, 600.0).to_physical::<u32>(monitor.scale_factor());
    let _ = window.set_min_size(Some(tauri::PhysicalSize::new(
        least.width.min(width),
        least.height.min(height),
    )));
    let _ = window.set_size(size);
    let _ = window.set_position(monitor.work_area().position);
}

#[cfg(test)]
mod window_tests {
    use super::{fitted, CloseAsked};

    #[test]
    fn the_first_window_fits_the_screen_it_opens_on() {
        // 1200×800 at 125% on 1366×768, 50 px of it the taskbar; at 150% on 1920×1080; and with room.
        assert_eq!(
            fitted((1500, 1000), (16, 39), (1366, 718)),
            Some((1350, 679))
        );
        assert_eq!(
            fitted((1800, 1200), (16, 39), (1920, 1008)),
            Some((1800, 969))
        );
        assert_eq!(fitted((1200, 800), (16, 39), (1920, 1032)), None);
        assert_eq!(fitted((1200, 800), (0, 0), (0, 0)), None);
    }

    #[test]
    fn a_page_that_answered_is_left_to_save_and_one_that_has_not_is_not() {
        let close = CloseAsked::default();
        let first = close.ask();
        assert!(close.unheard(first));
        close.hear();
        assert!(!close.unheard(first));
        let second = close.ask();
        assert!(close.unheard(second));
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Navigation {
    Allow,
    OpenExternal,
    Deny,
}

/// Where the main webview may go: the app's own origin (`tauri://localhost`
/// on macOS/Linux, `http(s)://tauri.localhost` on Windows), the dev server in
/// a debug build, and `about:blank`. Web links are for the system browser;
/// every other scheme (`file:`, `javascript:`, custom protocols) is refused.
fn navigation_decision(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> Navigation {
    let host = url.host_str().unwrap_or("");
    let app_origin = match url.scheme() {
        "tauri" => host == "localhost",
        "http" | "https" => host == "tauri.localhost",
        _ => false,
    };
    let dev_origin = dev_url.is_some_and(|d| d.origin() == url.origin());
    if app_origin || dev_origin || url.as_str() == "about:blank" {
        return Navigation::Allow;
    }
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        return Navigation::OpenExternal;
    }
    Navigation::Deny
}

/// The page asks before a link opens, with its address (54.0, `LinkConfirm.tsx`); one the
/// webview followed by itself, on a middle click, was opened here without a word.
fn ask_to_open<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &tauri::Url) {
    let _ = app.emit("pagewise://open-link", url.as_str());
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    if first_view::drew() {
        return;
    }
    let builder = app_update::register(tauri::Builder::default());
    // WebKit can kill the web content process (memory pressure, a crash in a
    // decoder); the window is then blank until reloaded (43). macOS/iOS only:
    // Tauri offers the hook nowhere else.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let builder = builder.on_web_content_process_terminate(|webview| {
        let _ = webview.reload();
    });
    let result = builder
        // Single instance FIRST. The plugin's own docs are emphatic about it:
        // registered after another plugin, the second launch has already done
        // that plugin's setup before it is told to bow out.
        //
        // A reader who double-clicks a second PDF wants it in the window they
        // already have, not a second copy of the app with its own empty
        // conversation and its own idea of which document is open.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            // No window yet while the first launch after installing prepares the web view, ten seconds and
            // more on Windows: the file is kept for it all the same (55.0). It was dropped without a word.
            let window = app.get_webview_window("main");
            // Raise the window the reader already has. `unminimize` first —
            // `set_focus` on a minimized window is a no-op on Windows, which
            // is exactly the state a reader who went looking for the app is
            // most likely to have left it in.
            if let Some(window) = window {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            // Anything that looks like a file on the second command line is
            // what they double-clicked. The front end decides whether it can
            // open it; this only carries it across.
            // Resolved against the second launch's directory, not ours: a
            // relative path typed in a terminal names a file there (16.0).
            // Granted here, before the front end hears of it (21.0).
            if let Some(path) = open_path::path_from_args(&argv, Path::new(&cwd)) {
                let handle = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    match grants::grant_document(&handle, Path::new(&path)) {
                        Ok(canon) => open_path::enqueue_granted(&handle, canon),
                        Err(err) => open_path::refuse_open(&handle, err),
                    }
                });
            }
        }))
        // Showing the window is `create_main_window`'s: the plugin's own way of
        // restoring "visible" is to show it before the page has anything to draw.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // No store plugin: every JSON store the frontend keeps goes through
        // `store_io`'s four commands now. The plugin's `load` took a path from
        // the webview and `PathBuf::push` replaces the base directory for an
        // absolute one, so `store:default` let any script in the webview read
        // and write any JSON file the app could — and its `save()` was a plain
        // `fs::write`, which is what turned a torn write into a lost store.
        .manage(AllowedPaths::default())
        .manage(NativeOcrState::default())
        // The file this launch was started with (16.0, B15). Before, only a
        // second launch's file was opened: double-clicking a PDF with the app
        // closed started it empty.
        .manage(open_path::PendingOpen::from_launch())
        .manage(open_path::PendingOpenError::default())
        .manage(FileReadCancel::default())
        .manage(model_proxy::ModelRequests::default())
        .manage(file_watch::ActiveFileWatch::default())
        .manage(app_menu::RecentMenu::default())
        .manage(CloseAsked::default())
        .setup(|app| {
            let handle = app.handle();
            // Before anything is written, and before a window is made (61.0).
            if !data_lock::only_one_here(handle) {
                return Ok(());
            }
            // Set ORT_DYLIB_PATH once before background workers start reading env (41.0).
            if let Ok(paths) = native_ocr_paths(handle) {
                ocr_native::configure_onnx_runtime_env(&paths);
            }
            create_main_window(handle)?;
            // The menu bar (v34): macOS only — elsewhere a menu is a strip inside the window.
            #[cfg(target_os = "macos")]
            app.set_menu(app_menu::build(handle)?)?;
            #[cfg(target_os = "macos")]
            quit::save_before_quitting(handle);
            if let Ok(dir) = handle.path().app_data_dir() {
                store_io::sweep_stale_temps(&dir);
            }
            grants::restore(handle);
            // The launch's own file, granted like any other the reader chose.
            open_path::grant_pending(handle);
            Ok(())
        })
        .on_menu_event(|app, event| app_menu::forward(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let ask = window.state::<CloseAsked>().ask();
                let window = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(CLOSE_ANSWER);
                    if window.state::<CloseAsked>().unheard(ask) {
                        let _ = window.destroy();
                    }
                });
            }
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                // Off the event loop (22.0): each file is canonicalized and the
                // list fsync'd, which stalled the window for a large drop or
                // a slow network share.
                let app = window.app_handle().clone();
                let paths = paths.clone();
                tauri::async_runtime::spawn_blocking(move || grants::dropped(&app, &paths));
            }
        })
        .invoke_handler(tauri::generate_handler![
            reveal_document_cmd,
            set_window_document,
            confirm::confirm_native,
            close_heard_cmd,
            page_drawn_cmd,
            grants::pick_document,
            grants::pick_save_path,
            grants::path_granted,
            grants::check_recent_paths,
            grants::open_sample_document,
            record_files::record_file_cmd,
            record_files::encrypted_files_cmd,
            cancel_file_read_cmd,
            file_watch::watch_document_cmd,
            preflight_document_cmd,
            file_stamp_cmd,
            file_identity_cmd,
            has_evidence_cmd,
            print_document_cmd,
            open_document_cmd,
            unlock_pdf_cmd,
            close_document_cmd,
            document_kind_cmd,
            extract_region_cmd,
            page_text_items_cmd,
            ocr_native_status,
            ocr_native_page,
            ocr_native_pages,
            read_file_bytes,
            pdf_byte_length,
            read_file_range,
            set_recent_menu,
            app_menu::set_menu_labels,
            app_update::app_update_supported,
            app_update::app_update_download,
            app_update::app_update_install,
            app_update::app_update_restart,
            write_text_file,
            export_annotated_pdf,
            store_io::store_read_cmd,
            store_io::store_write_cmd,
            store_io::store_list_cmd,
            store_io::store_delete_cmd,
            store_io::store_restore_cmd,
            store_io::store_backup_cmd,
            store_io::store_set_aside_cmd,
            secrets::set_api_key,
            secrets::has_api_key,
            model_proxy::model_endpoint_approve,
            model_proxy::model_request,
            model_proxy::model_request_cancel,
            secrets::delete_api_key,
            ocr_cache::ocr_cache_read,
            ocr_cache::ocr_cache_write,
            ocr_cache::ocr_cache_stats,
            ocr_cache::ocr_cache_clear,
            open_path::take_pending_open,
            open_path::take_pending_open_error,
        ])
        .build(tauri::generate_context!());

    match result {
        Ok(app) => app.run(|_app, _event| {
            // macOS hands a double-clicked file to the running app as an
            // event, at launch as well as later — never on the command line.
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = &_event {
                open_path::opened(_app, urls);
            }
        }),
        Err(e) => {
            eprintln!("error while running tauri application: {e}");
            std::process::exit(1);
        }
    }
}

/// OCR recovery, streamed file bytes, and big and hostile documents (39.0).
#[cfg(test)]
mod robustness_tests;

#[cfg(test)]
mod titlebar_tests {
    use super::{TRAFFIC_LIGHTS, TRAFFIC_LIGHTS_SPAN};

    /// The header's inset for the traffic lights is where they end, so moving
    /// the lights without the inset (or the other way round) fails here.
    #[test]
    fn the_header_inset_follows_the_traffic_lights() {
        let css = include_str!("../../src/styles/tokens.css");
        let block = css
            .split(":root[data-titlebar=\"overlay\"]:not([data-fullscreen]) {")
            .nth(1)
            .expect("overlay block in tokens.css");
        let px = |name: &str| -> f64 {
            let rest = block.split(name).nth(1).expect(name);
            let value = rest.trim_start_matches(':').trim();
            value[..value.find("px").expect("px")]
                .trim()
                .parse()
                .expect("number")
        };
        assert_eq!(
            px("--titlebar-inset"),
            TRAFFIC_LIGHTS.0 + TRAFFIC_LIGHTS_SPAN
        );
        // Centred in the header as it is, not as it was when this was written.
        let header = css.split("--topbar-h:").nth(1).expect("--topbar-h");
        let header: f64 = header[..header.find("px").expect("px")]
            .trim()
            .parse()
            .expect("number");
        assert_eq!(TRAFFIC_LIGHTS.1 * 2.0, header);
        assert!(block.contains("--titlebar-top: var(--topbar-h);"));
    }
}
