//! Which files the app may read and which folders it may write to (21.0).
//!
//! Until 21.0 the allowlist was filled by `register_allowed_path`, an ordinary
//! command that took any path from the webview and granted it — and widened the
//! asset protocol to it. The allowlist therefore protected nothing from the one
//! party it exists to constrain: any script running in the webview could grant
//! itself `~/.ssh/id_rsa` and read it, or grant `$HOME` and write into it. The
//! save-as folders were also persisted in a JSON store the webview itself can
//! write, and re-granted at every launch.
//!
//! Now a grant only ever comes from something the reader did outside the
//! webview, observed here in Rust:
//!
//! - a file picked in the open dialog (`pick_document`), or a folder implied by
//!   a file picked in the save dialog (`pick_save_path`, this session only);
//! - a file dropped on the window (the drop is granted here, then announced to
//!   the front end as `pagewise://dropped`);
//! - a file the app was launched with, handed over by a second launch, or
//!   handed over by macOS (`open_path`);
//! - a document granted in an earlier session, read back from
//!   `granted-documents.list` — a file the webview cannot address, since the
//!   store commands only take names ending in `.json`.
//!
//! The webview can ask whether a path is granted, never grant one.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

/// What the open dialog offers. Only a filter (24.0): a drop or a launch is
/// granted by what the file's first bytes say it is (`doc_check::sniff`), and
/// TIFF is offered only on macOS, the one webview that can draw it — the
/// dialog used to offer it on Windows, where it opened as a blank page.
#[cfg(target_os = "macos")]
const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff"];
#[cfg(not(target_os = "macos"))]
const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "gif"];

/// Built-in 2-page bilingual sample brief embedded into the binary (~48 KB).
const SAMPLE_PDF: &[u8] = include_bytes!("../resources/sample.pdf");
const SAMPLE_FILE_NAME: &str = "PageWise-Sample-Brief.pdf";

/// The documents granted in earlier sessions. Not `.json`: no store command
/// accepts the name, so the webview can neither read nor write it.
const LIST_FILE: &str = "granted-documents.list";
/// Where 20.0 kept the front end's own list, read once to carry recents over.
const LEGACY_FILE: &str = "allowed-paths.json";
/// Kept across sessions; the oldest grants go first.
const MAX_PERSISTED: usize = 256;

#[derive(Default)]
pub struct AllowedPaths {
    /// Files that may be read, canonical.
    files: Mutex<HashSet<PathBuf>>,
    /// The files a save dialog returned, each writable once: canonical parent
    /// joined with the chosen name. Never persisted. Until 22.0 this was the
    /// dialog's whole folder, for the session — a reader who exported to
    /// `$HOME` once let any webview script write any file there afterwards.
    write_targets: Mutex<HashSet<PathBuf>>,
    /// The save-dialog targets already written (47.1.0), so the export toast's
    /// "Show in folder" can reveal what was just saved — and only that — now
    /// that the webview has no unscoped reveal. Never persisted; never readable.
    saved: Mutex<HashSet<PathBuf>>,
    /// The persisted documents, oldest first, as they are written to disk.
    persisted: Mutex<Vec<PathBuf>>,
    /// Whether `restore` has read the list back. Until it has, the list in
    /// memory is not the list on disk, and writing it would replace the disk's
    /// (21.0.1: macOS hands a double-clicked file to the app before setup).
    restored: AtomicBool,
}

impl AllowedPaths {
    /// Whether `canon` has already been granted in this session (both IPC
    /// allowlist and Tauri asset-protocol scope).
    pub fn in_session(&self, canon: &Path) -> Result<bool, String> {
        let files = self
            .files
            .lock()
            .map_err(|_| "allowlist lock poisoned".to_string())?;
        Ok(files.contains(canon))
    }

    pub fn can_read(&self, canon: &Path) -> Result<bool, String> {
        if self.in_session(canon)? {
            return Ok(true);
        }
        // Close the startup race while `restore` is still populating `files` in
        // `spawn_blocking` (42.0): allow Rust IPC reads for remembered documents
        // without inserting into `files`, so `path_granted` / `check_recent_paths`
        // still promote through `grant_file_in_session` (which also restores
        // `asset_protocol_scope`).
        let remembered = self
            .persisted
            .lock()
            .map_err(|_| "persisted lock poisoned".to_string())
            .map(|list| persisted_contains(&list, canon))?;
        // By content, not extension (47.1.0): a remembered `x.pdf` whose bytes
        // were replaced with something else is not a document any more.
        Ok(remembered && is_document(canon))
    }

    /// Whether `target` (canonical parent + name) was returned by a save
    /// dialog, consuming the grant: one dialog, one write.
    pub fn take_write(&self, target: &Path) -> Result<bool, String> {
        let taken = self
            .write_targets
            .lock()
            .map_err(|_| "allowlist lock poisoned".to_string())?
            .remove(target);
        if taken {
            self.saved
                .lock()
                .map_err(|_| "allowlist lock poisoned".to_string())?
                .insert(target.to_path_buf());
        }
        Ok(taken)
    }

    /// Whether `canon` may be shown in the file manager: a readable document,
    /// or a file a save dialog chose and the app then wrote (47.1.0).
    pub fn can_reveal(&self, canon: &Path) -> Result<bool, String> {
        if self.can_read(canon)? {
            return Ok(true);
        }
        Ok(self
            .saved
            .lock()
            .map_err(|_| "allowlist lock poisoned".to_string())?
            .contains(canon))
    }
}

/// Whether a file is a document PageWise opens — by its content since 24.0,
/// not its extension, so a DOCX renamed `.pdf` is refused here rather than
/// failing later, and a PDF saved without an extension opens.
pub fn is_document(path: &Path) -> bool {
    crate::doc_check::is_document_file(path)
}

/// The extensions PageWise has ever granted, TIFF included. Only `restore`
/// reads it, to keep (not grant) a remembered file it cannot sniff now; see there.
const GRANTED_EXTENSIONS: &[&str] = &[
    "pdf", "png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp", "gif",
];

fn has_document_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| GRANTED_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Grant reading one document file, and keep it for the next session.
///
/// Refuses anything that is not an existing file within the size cap whose
/// content is a document: a grant is for the document the reader chose, never
/// for a folder. The refusal is coded (24.0) so the open dialog can say why.
pub fn grant_document(app: &AppHandle, path: &Path) -> Result<PathBuf, String> {
    let canon = std::fs::canonicalize(path).map_err(|e| format!("Invalid path: {e}"))?;
    crate::doc_check::check_document(&canon)?;
    grant_file_in_session(app, &canon)?;
    persist(app, &canon);
    Ok(canon)
}

fn grant_file_in_session(app: &AppHandle, canon: &Path) -> Result<(), String> {
    // The asset protocol first, and the allowlist only once it holds: a path
    // the IPC commands read while its asset URL 404s is the half-granted state
    // the old command was careful to avoid, and so is this.
    app.asset_protocol_scope()
        .allow_file(canon)
        .map_err(|e| format!("asset scope: {e}"))?;
    let state = app.state::<AllowedPaths>();
    state
        .files
        .lock()
        .map_err(|_| "allowlist lock poisoned".to_string())?
        .insert(canon.to_path_buf());
    Ok(())
}

fn grant_write_target(app: &AppHandle, path: &Path) -> Result<PathBuf, String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Invalid path: no parent directory".to_string())?;
    let name = path
        .file_name()
        .ok_or_else(|| "Invalid path: no file name".to_string())?;
    let canon_parent = std::fs::canonicalize(parent).map_err(|e| format!("Invalid path: {e}"))?;
    if !canon_parent.is_dir() {
        return Err("not a folder".to_string());
    }
    let target = canon_parent.join(name);
    app.state::<AllowedPaths>()
        .write_targets
        .lock()
        .map_err(|_| "allowlist lock poisoned".to_string())?
        .insert(target.clone());
    Ok(target)
}

fn list_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(LIST_FILE))
}

/// Remember a granted document for the next session. Best-effort: a failed
/// write costs the reader one re-pick, never the document they have open.
fn persist(app: &AppHandle, canon: &Path) {
    crate::record_files::note(app, &[canon.to_path_buf()]);
    let state = app.state::<AllowedPaths>();
    let Ok(mut list) = state.persisted.lock() else {
        return;
    };
    list.retain(|p| p != canon);
    list.push(canon.to_path_buf());
    let excess = list.len().saturating_sub(MAX_PERSISTED);
    list.drain(..excess);
    // Before `restore`, the list in memory holds only what this launch granted
    // so far. In 21.0 it was written as it stood: a document double-clicked in
    // Finder arrives as an `Opened` event before `didFinishLaunching`, so the
    // list on disk became that one file, `restore` read it back, and the front
    // end pruned every other recent document — and its chat — as ungranted.
    // `restore` merges what is held here and writes once.
    if !state.restored.load(Ordering::SeqCst) {
        return;
    }
    let Some(file) = list_path(app) else {
        return;
    };
    if let Ok(json) = serde_json::to_vec(&*list) {
        let _ = crate::store_io::write_atomic(&file, &json);
    }
}

/// Read back what earlier sessions granted, and grant the documents that are
/// still there. Called once, at startup.
///
/// The first 21.0 launch finds no list and carries over the files (never the
/// folders) of 20.0's `allowed-paths.json`, so a reader's library still opens.
/// That file was writable from the webview, but everything in it was already
/// granted by 20.0 at every launch: importing it once grants nothing 20.0 did
/// not, and nothing written to it afterwards is ever read again.
/// Whether `query` matches a remembered grant in `list` (comparing both raw
/// paths and `for_front_end` forms so Windows `\\?\` verbatim prefixes match).
fn persisted_contains(list: &[PathBuf], query: &Path) -> bool {
    let front = for_front_end(query);
    list.iter().any(|p| p == query || for_front_end(p) == front)
}

/// Whether the restored grant list must be written back: the file is missing (a
/// first run, or the list came from the legacy store) or merging changed it.
fn needs_rewrite(on_disk: bool, stored: &[PathBuf], merged: &[PathBuf]) -> bool {
    !on_disk || stored != merged
}

/// `std::fs::read`, telling a file that is not there from one that cannot be read.
fn read_if_there(file: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match std::fs::read(file) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// The list on disk in `dir`, and the one it becomes with what was granted `early`,
/// written back only when it changed (45.0): this runs in `setup()`, before the window
/// is useful, and `write_atomic` syncs to disk (a full flush on macOS).
///
/// A list that cannot be read is an error and is left alone (54.0): it was taken for
/// none and written over, and every recent document lost its grant. One that is not a
/// list is kept beside it as `.damaged`.
fn restored_list(dir: &Path, early: &[PathBuf]) -> std::io::Result<(Vec<PathBuf>, Vec<PathBuf>)> {
    let file = dir.join(LIST_FILE);
    let on_disk = match read_if_there(&file)? {
        Some(bytes) => match serde_json::from_slice::<Vec<PathBuf>>(&bytes) {
            Ok(list) => Some(list),
            Err(_) => {
                std::fs::rename(&file, dir.join(format!("{LIST_FILE}.damaged")))?;
                None
            }
        },
        None => None,
    };
    let stored = match &on_disk {
        Some(list) => list.clone(),
        None => read_if_there(&dir.join(LEGACY_FILE))?
            .map(|bytes| legacy_paths(&bytes))
            .unwrap_or_default(),
    };
    let merged = merge_persisted(stored.clone(), early);
    if needs_rewrite(on_disk.is_some(), &stored, &merged) {
        if let Ok(json) = serde_json::to_vec(&merged) {
            let _ = crate::store_io::write_atomic(&file, &json);
        }
    }
    Ok((stored, merged))
}

/// Read back what earlier sessions granted, without blocking startup on slow or
/// offline mounts, and without erasing offline USB/NAS entries or content-validated
/// documents with non-standard extensions from disk. A list that cannot be read now
/// is tried again until it can (54.0); until then nothing is written.
pub fn restore(app: &AppHandle) {
    if restore_now(app) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut wait = std::time::Duration::from_millis(250);
        loop {
            std::thread::sleep(wait);
            if restore_now(&app) {
                return;
            }
            wait = (wait * 2).min(std::time::Duration::from_secs(30));
        }
    });
}

/// False when the list is there and could not be read.
fn restore_now(app: &AppHandle) -> bool {
    let Ok(dir) = app.path().app_data_dir() else {
        return true;
    };
    let stored = {
        let state = app.state::<AllowedPaths>();
        let Ok(mut list) = state.persisted.lock() else {
            return true;
        };
        let Ok((stored, merged)) = restored_list(&dir, &list) else {
            return false;
        };
        *list = merged;
        state.restored.store(true, Ordering::SeqCst);
        stored
    };

    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::record_files::note(&handle, &stored);
        let mut invalid: Vec<PathBuf> = Vec::new();
        for path in stored {
            let Ok(canon) = std::fs::canonicalize(&path) else {
                // Unplugged external drive or temporarily unmounted share:
                // keep the entry in `persisted` so it re-grants when reconnected.
                continue;
            };
            // Granted again only if its content is still a document (47.1.0;
            // it was its extension alone). One that keeps a document's name
            // but not its content — unreadable for now, or replaced — stays
            // in the list without a grant, so a transient read error does not
            // cost the reader their recent file.
            if is_document(&canon) {
                let _ = grant_file_in_session(&handle, &canon);
            } else if canon.is_file() && has_document_extension(&canon) {
                continue;
            } else {
                invalid.push(path);
                invalid.push(canon);
            }
        }
        if !invalid.is_empty() {
            let state = handle.state::<AllowedPaths>();
            if let Ok(mut list) = state.persisted.lock() {
                let before = list.len();
                list.retain(|p| !invalid.iter().any(|bad| bad == p));
                if list.len() != before {
                    if let Ok(json) = serde_json::to_vec(&*list) {
                        let _ = crate::store_io::write_atomic(&dir.join(LIST_FILE), &json);
                    }
                }
            };
        }
    });
    true
}

/// The list `restore` writes: what was on disk and still exists, then what was
/// granted before `restore` ran, without duplicates, the newest `MAX_PERSISTED`.
pub fn merge_persisted(stored: Vec<PathBuf>, early: &[PathBuf]) -> Vec<PathBuf> {
    let mut merged: Vec<PathBuf> = stored.into_iter().filter(|p| !early.contains(p)).collect();
    merged.extend(early.iter().cloned());
    let excess = merged.len().saturating_sub(MAX_PERSISTED);
    merged.drain(..excess);
    merged
}

/// A canonical path as the front end shows and stores it. On Windows
/// `canonicalize` returns the verbatim form (`\\?\C:\…`, `\\?\UNC\…`); 21.0
/// handed that to the webview, so a document opened through a dialog or a
/// drop was a different recent entry from the same file in 20.0's list, and
/// the prefix showed in the library. The Rust side still checks grants
/// against the canonical form: `path_granted` canonicalizes what it is given.
pub fn for_front_end(canon: &Path) -> String {
    let s = canon.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    s.strip_prefix(r"\\?\")
        .map(str::to_owned)
        .unwrap_or_else(|| s.into_owned())
}

/// The paths in 20.0's `allowed-paths.json` (`{ "paths": [...] }`).
pub fn legacy_paths(bytes: &[u8]) -> Vec<PathBuf> {
    serde_json::from_slice::<serde_json::Value>(bytes)
        .ok()
        .and_then(|v| v.get("paths").cloned())
        .and_then(|p| serde_json::from_value::<Vec<String>>(p).ok())
        .unwrap_or_default()
        .into_iter()
        .map(PathBuf::from)
        .collect()
}

/// Ask the reader for a document, and grant the one they pick.
#[tauri::command]
pub async fn pick_document(app: AppHandle) -> Result<Option<String>, String> {
    let picker = app.clone();
    let documents: Vec<&str> = std::iter::once("pdf")
        .chain(IMAGE_EXTENSIONS.iter().copied())
        .collect();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        picker
            .dialog()
            .file()
            .add_filter("Documents", &documents)
            .add_filter("PDF", &["pdf"])
            .add_filter("Images", IMAGE_EXTENSIONS)
            .blocking_pick_file()
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|e| format!("Invalid path: {e}"))?;
    let canon = grant_document(&app, &path)?;
    Ok(Some(for_front_end(&canon)))
}

/// Ask the reader where to save, and grant one write to the file they chose
/// (21.1.0: it was their whole folder, for the rest of the session). Returns
/// the path they chose, not canonical — the file may not exist yet.
#[tauri::command]
pub async fn pick_save_path(
    app: AppHandle,
    default_name: String,
    filter_name: String,
    extensions: Vec<String>,
) -> Result<Option<String>, String> {
    let picker = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let exts: Vec<&str> = extensions.iter().map(String::as_str).collect();
        picker
            .dialog()
            .file()
            .set_file_name(default_name)
            .add_filter(filter_name, &exts)
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|e| format!("Invalid path: {e}"))?;
    grant_write_target(&app, &path)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

fn try_regrant_remembered(app: &AppHandle, raw: &Path, canon: &Path) -> bool {
    let remembered = {
        let state = app.state::<AllowedPaths>();
        let Ok(list) = state.persisted.lock() else {
            return false;
        };
        persisted_contains(&list, canon) || persisted_contains(&list, raw)
    };
    if !remembered || !is_document(canon) {
        return false;
    }
    grant_file_in_session(app, canon).is_ok()
}

/// Whether a document may be opened — granted this session or an earlier one.
/// Runs off the main thread so a slow network share cannot stall the window,
/// and re-grants a remembered file whose external drive was plugged back in.
#[tauri::command]
pub async fn path_granted(path: String, app: AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = PathBuf::from(&path);
        let Ok(canon) = std::fs::canonicalize(&raw) else {
            return Ok(false);
        };
        if app.state::<AllowedPaths>().in_session(&canon)? {
            return Ok(true);
        }
        Ok(try_regrant_remembered(&app, &raw, &canon))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Classify recent paths into `"granted"`, `"offline"` (remembered in
/// `granted-documents.list`, currently unreachable on disk, or there but not
/// readable as a document now), `"unknown"` (the list could not be read yet, 54.0:
/// "denied" drops a recent document for good), or `"denied"`.
#[tauri::command]
pub async fn check_recent_paths(paths: Vec<String>, app: AppHandle) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let denied = if app.state::<AllowedPaths>().restored.load(Ordering::SeqCst) {
            "denied"
        } else {
            "unknown"
        };
        let mut out: Vec<String> = Vec::with_capacity(paths.len());
        for p in paths {
            let raw = PathBuf::from(&p);
            if let Ok(canon) = std::fs::canonicalize(&raw) {
                let granted = app
                    .state::<AllowedPaths>()
                    .in_session(&canon)
                    .unwrap_or(false)
                    || try_regrant_remembered(&app, &raw, &canon);
                // Remembered, named like a document, but not one by its content
                // right now (unreadable, or replaced): not granted, and not
                // dropped from the recents either (47.1.0, as `restore` keeps it).
                let kept = !granted
                    && canon.is_file()
                    && has_document_extension(&canon)
                    && app
                        .state::<AllowedPaths>()
                        .persisted
                        .lock()
                        .map(|list| {
                            persisted_contains(&list, &canon) || persisted_contains(&list, &raw)
                        })
                        .unwrap_or(false);
                out.push(if granted {
                    "granted".into()
                } else if kept {
                    "offline".into()
                } else {
                    denied.into()
                });
            } else {
                let remembered = app
                    .state::<AllowedPaths>()
                    .persisted
                    .lock()
                    .map(|list| persisted_contains(&list, &raw))
                    .unwrap_or(false);
                out.push(if remembered {
                    "offline".into()
                } else {
                    denied.into()
                });
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Materialize the built-in 2-page sample PDF into the app data directory,
/// grant it in Rust, and return its path. Takes no path from the webview.
#[tauri::command]
pub async fn open_sample_document(app: AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("App data dir unavailable: {e}"))?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to prepare sample dir: {e}"))?;
        let sample_path = dir.join(SAMPLE_FILE_NAME);
        let needs_write = match std::fs::metadata(&sample_path) {
            Ok(meta) => meta.len() != SAMPLE_PDF.len() as u64,
            Err(_) => true,
        };
        if needs_write {
            crate::store_io::write_atomic(&sample_path, SAMPLE_PDF)
                .map_err(|e| format!("Failed to write sample PDF: {e}"))?;
        }
        let canon = grant_document(&app, &sample_path)?;
        Ok(for_front_end(&canon))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// A drop on the window: grant each document dropped, then tell the front end
/// which ones it may open. Granted here, before the front end hears of it, so
/// it never races the grant; anything that is not a document is not granted.
///
/// A drop with nothing PageWise can open used to end there, silently (24.0):
/// the reader who dropped a DOCX or a HEIC photo saw nothing happen. The file
/// names go to the front end instead, which says why and what to do.
pub fn dropped(app: &AppHandle, paths: &[PathBuf]) {
    let (granted, refused) = split_drop(paths, |p| grant_document(app, p).ok());
    if !granted.is_empty() {
        let _ = app.emit("pagewise://dropped", granted);
    } else if !refused.is_empty() {
        let _ = app.emit("pagewise://drop-refused", refused);
    }
}

/// The documents a drop granted (front-end paths), and the names of the files
/// it did not.
fn split_drop(
    paths: &[PathBuf],
    mut grant: impl FnMut(&Path) -> Option<PathBuf>,
) -> (Vec<String>, Vec<String>) {
    let mut granted = Vec::new();
    let mut refused = Vec::new();
    for path in paths {
        match grant(path) {
            Some(canon) => granted.push(for_front_end(&canon)),
            None => refused.push(
                path.file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| path.to_string_lossy().into_owned()),
            ),
        }
    }
    (granted, refused)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_grant_list_that_cannot_be_read_is_left_alone() {
        let dir = std::env::temp_dir().join(format!("pagewise-grants-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(LIST_FILE);
        let early = [PathBuf::from("/new.pdf")];
        // A folder of that name: there, and not readable as a file, as one another program holds.
        std::fs::create_dir(&file).unwrap();
        assert!(restored_list(&dir, &early).is_err());
        assert!(file.is_dir());
        std::fs::remove_dir(&file).unwrap();
        // Read once it can be, with what was granted meanwhile.
        std::fs::write(&file, r#"["/old.pdf"]"#).unwrap();
        let both = vec![PathBuf::from("/old.pdf"), PathBuf::from("/new.pdf")];
        assert_eq!(restored_list(&dir, &early).unwrap().1, both);
        // Not a list: kept beside, and begun again.
        std::fs::write(&file, "[\"/old.pdf").unwrap();
        assert_eq!(restored_list(&dir, &early).unwrap().1, early);
        assert_eq!(
            std::fs::read_to_string(dir.join(format!("{LIST_FILE}.damaged"))).unwrap(),
            "[\"/old.pdf"
        );
        // Not there: a first run.
        std::fs::remove_file(&file).unwrap();
        assert_eq!(restored_list(&dir, &[]).unwrap().1, Vec::<PathBuf>::new());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_grant_list_is_rewritten_only_when_needed() {
        let a = PathBuf::from("/a.pdf");
        let b = PathBuf::from("/b.pdf");
        let stored = vec![a.clone(), b.clone()];
        // Unchanged on disk: no write (and no full disk flush) at every launch.
        assert!(!needs_rewrite(
            true,
            &stored,
            &merge_persisted(stored.clone(), &[])
        ));
        // A file opened before the restore ran is merged in: written.
        assert!(needs_rewrite(
            true,
            std::slice::from_ref(&a),
            &merge_persisted(vec![a.clone()], std::slice::from_ref(&b))
        ));
        // Nothing on disk yet (first run, or migrated from the legacy store): written.
        assert!(needs_rewrite(false, &stored, &stored));
    }

    #[test]
    fn a_document_is_known_by_its_content() {
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        assert!(is_document(&fixtures.join("text-simple.pdf")));
        assert!(!is_document(&fixtures.join("README.md")));
        assert!(!is_document(&fixtures));
        assert!(!is_document(Path::new("/home/me/.ssh/id_rsa")));
        // The extension only keeps a remembered entry on the list (`restore`).
        assert!(has_document_extension(Path::new("/a/paper.PDF")));
        assert!(has_document_extension(Path::new("/a/scan.tiff")));
        assert!(!has_document_extension(Path::new("/home/me/.bashrc")));
    }

    #[test]
    fn a_drop_names_the_files_it_could_not_open() {
        let paths = [
            PathBuf::from("/a/report.docx"),
            PathBuf::from("/a/paper.pdf"),
        ];
        let (granted, refused) = split_drop(&paths, |p| {
            (p.extension().and_then(|e| e.to_str()) == Some("pdf")).then(|| p.to_path_buf())
        });
        assert_eq!(granted, vec![for_front_end(Path::new("/a/paper.pdf"))]);
        assert_eq!(refused, vec!["report.docx".to_string()]);
    }

    #[test]
    fn reads_the_paths_twenty_point_zero_kept() {
        let got = legacy_paths(br#"{"paths":["/a/paper.pdf","/a/out"]}"#);
        assert_eq!(
            got,
            vec![PathBuf::from("/a/paper.pdf"), PathBuf::from("/a/out")]
        );
        assert!(legacy_paths(b"not json").is_empty());
        assert!(legacy_paths(br#"{"paths":"nope"}"#).is_empty());
    }

    #[test]
    fn a_grant_before_restore_joins_the_list_instead_of_replacing_it() {
        let stored = vec![
            PathBuf::from("/a.pdf"),
            PathBuf::from("/b.pdf"),
            PathBuf::from("/c.pdf"),
        ];
        let early = vec![PathBuf::from("/b.pdf"), PathBuf::from("/new.pdf")];
        assert_eq!(
            merge_persisted(stored, &early),
            vec![
                PathBuf::from("/a.pdf"),
                PathBuf::from("/c.pdf"),
                PathBuf::from("/b.pdf"),
                PathBuf::from("/new.pdf"),
            ],
        );
        let many: Vec<PathBuf> = (0..MAX_PERSISTED + 5)
            .map(|i| PathBuf::from(format!("/{i}.pdf")))
            .collect();
        let merged = merge_persisted(many, &[PathBuf::from("/last.pdf")]);
        assert_eq!(merged.len(), MAX_PERSISTED);
        assert_eq!(merged.last(), Some(&PathBuf::from("/last.pdf")));
    }

    #[test]
    fn the_front_end_gets_a_path_without_the_verbatim_prefix() {
        assert_eq!(
            for_front_end(Path::new(r"\\?\C:\Docs\a.pdf")),
            r"C:\Docs\a.pdf"
        );
        assert_eq!(
            for_front_end(Path::new(r"\\?\UNC\srv\share\a.pdf")),
            r"\\srv\share\a.pdf"
        );
        assert_eq!(for_front_end(Path::new("/home/me/a.pdf")), "/home/me/a.pdf");
    }

    #[test]
    fn a_save_dialog_grants_its_one_file_once() {
        let allowed = AllowedPaths::default();
        let target = PathBuf::from("/out/notes.md");
        allowed.write_targets.lock().unwrap().insert(target.clone());
        assert!(
            !allowed.take_write(Path::new("/out/.bashrc")).unwrap(),
            "only the file chosen"
        );
        assert!(allowed.take_write(&target).unwrap());
        assert!(!allowed.take_write(&target).unwrap(), "and only once");
    }

    #[test]
    fn a_remembered_grant_needs_a_document_inside_not_only_its_name() {
        let dir = std::env::temp_dir().join(format!("pagewise-grant-sniff-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dir = std::fs::canonicalize(&dir).unwrap();
        let pdf = dir.join("report.pdf");
        let allowed = AllowedPaths::default();
        allowed.persisted.lock().unwrap().push(pdf.clone());

        std::fs::write(&pdf, b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n").unwrap();
        assert!(
            allowed.can_read(&pdf).unwrap(),
            "a remembered PDF still opens"
        );

        std::fs::write(&pdf, b"ssh-rsa AAAA... secrets\n").unwrap();
        assert!(
            !allowed.can_read(&pdf).unwrap(),
            "the name alone is not enough"
        );

        // A PDF saved without an extension is known by its content, as before.
        let bare = dir.join("scan");
        std::fs::write(&bare, b"%PDF-1.4\n%%EOF\n").unwrap();
        allowed.persisted.lock().unwrap().push(bare.clone());
        assert!(allowed.can_read(&bare).unwrap());
        // Not remembered: no.
        assert!(!allowed.can_read(&dir.join("other.pdf")).unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_a_saved_file_or_a_granted_document_can_be_revealed() {
        let allowed = AllowedPaths::default();
        let target = PathBuf::from("/out/notes.md");
        allowed.write_targets.lock().unwrap().insert(target.clone());
        assert!(
            !allowed.can_reveal(&target).unwrap(),
            "chosen, not yet written"
        );
        assert!(allowed.take_write(&target).unwrap());
        assert!(allowed.can_reveal(&target).unwrap(), "written by the app");
        assert!(!allowed.can_reveal(Path::new("/etc/passwd")).unwrap());
        assert!(
            !allowed.can_read(&target).unwrap(),
            "revealable is not readable"
        );
    }

    #[test]
    fn the_list_file_is_not_a_store_name() {
        // The point of the name: the webview's store commands refuse it.
        assert!(crate::store_io::store_file_name(LIST_FILE).is_none());
    }
}
