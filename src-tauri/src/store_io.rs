//! This app's own store files: read, write, and the bodies kept beside the
//! findings.
//!
//! Every JSON store the frontend keeps lives in one file under the app data
//! directory, and all of them used to be written by `tauri-plugin-store`:
//! `create_dir_all` + pretty JSON + `fs::write`, with the load error swallowed
//! (`let _ = store_inner.load()` in its `build_inner`). The 20.0 review measured
//! what that costs: a crash in the middle of that write left a truncated file
//! that read back as an *empty* store — and the next save wrote that emptiness
//! over the reader's own marks, findings or chats.
//!
//! These commands are the replacement, and they are deliberately the only way
//! the webview can touch those files:
//!
//!   - `store_write_cmd` writes a sibling temp file, fsyncs it, renames it over
//!     the target and fsyncs the directory, so a reader has the previous copy or
//!     the new one and never half of either;
//!   - `store_read_cmd` tells "no file" (`None`) apart from "cannot read"
//!     (`Err`), which the frontend turns into a refusal to write;
//!   - the name is validated here — one path component, `.json`, no traversal —
//!     and resolved under the app data directory. The store plugin took a full
//!     path from the webview and `PathBuf::push` replaces the base directory
//!     when that path is absolute (`tauri-2.12.3/src/path/mod.rs`), so the
//!     webview could address any file the app could write. That is why
//!     `store:default` is gone from the capability file.
//!
//! One subdirectory is allowed, `finding-bodies/`: the reader's kept answers,
//! one file per finding, so that editing one body does not rewrite the whole
//! record (a 5,000-finding index with full bodies is ~104 MB, and every one of
//! those bytes used to be rewritten per debounce).

use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

/// A store file may not exceed this. The largest store measured in the 20.0
/// review — 5,000 findings with 20,000-character bodies — is ~104 MB.
const MAX_STORE_BYTES: usize = 256 * 1024 * 1024;
/// Side directories under the store area: one file per kept answer or per chat.
const BODIES_DIR: &str = "finding-bodies";
const CHATS_DIR: &str = "chats";

fn is_allowed_side_dir(dir: &str) -> bool {
    matches!(dir, BODIES_DIR | CHATS_DIR)
}

/// Process-wide per-file write locks so concurrent `spawn_blocking` store saves
/// on the same target never race each other on disk (30.0).
static STORE_WRITE_LOCKS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<PathBuf, std::sync::Arc<std::sync::Mutex<()>>>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

fn lock_for_store_path(path: &Path) -> std::sync::Arc<std::sync::Mutex<()>> {
    let mut map = match STORE_WRITE_LOCKS.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    std::sync::Arc::clone(
        map.entry(path.to_path_buf())
            .or_insert_with(|| std::sync::Arc::new(std::sync::Mutex::new(()))),
    )
}

/// A file name in the store area: `marks.json`, `finding-bodies/<id>.json`, or `chats/<id>.json`.
///
/// Validated rather than trusted — it comes from the webview. One path
/// component (no separators, no `..`, no drive letters), `.json`, and nothing
/// that would let the name leave the app data directory.
pub fn store_file_name(name: &str) -> Option<PathBuf> {
    for side_dir in [BODIES_DIR, CHATS_DIR] {
        if let Some(rest) = name.strip_prefix(&format!("{side_dir}/")) {
            let id = rest.strip_suffix(".json")?;
            // `crypto.randomUUID()` or FNV-1a hex hash: hex and dashes, 8..=64 chars.
            let valid = (8..=64).contains(&id.len())
                && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-');
            return valid.then(|| PathBuf::from(side_dir).join(format!("{id}.json")));
        }
    }
    let stem = name.strip_suffix(".json")?;
    let valid = (1..=64).contains(&stem.len())
        && stem.bytes().all(|b| {
            b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.'
        })
        // `.` and `..` are the two names that are not file names.
        && stem != "."
        && stem != ".."
        && !stem.starts_with('.');
    valid.then(|| PathBuf::from(format!("{stem}.json")))
}

/// The absolute path of a validated store file name, or an error.
fn store_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let relative = store_file_name(name).ok_or_else(|| "Invalid store file name".to_string())?;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No app data directory: {e}"))?;
    Ok(dir.join(relative))
}

/// Distinguishes the temp files of concurrent writes in one process.
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

const TMP_PREFIX: &str = ".pagewise-";
const TMP_SUFFIX: &str = ".tmp";

/// `.pagewise-<pid>-<n>.tmp`: unique within the process, and the pid says
/// whose it is when a crash leaves one behind.
fn temp_name(seq: u64) -> String {
    format!("{TMP_PREFIX}{}-{seq}{TMP_SUFFIX}", std::process::id())
}

/// The pid a temp file of ours was written by, or None for any other name.
fn temp_owner(name: &str) -> Option<u32> {
    let rest = name.strip_prefix(TMP_PREFIX)?.strip_suffix(TMP_SUFFIX)?;
    let (pid, seq) = rest.split_once('-')?;
    seq.parse::<u64>().ok()?;
    pid.parse().ok()
}

/// Remove temp files another run left in `dir` and its direct subfolders
/// (21.1.2): a crash between create and rename left one there for good, since
/// no later write reuses its name. Only our own pattern, never this process's.
pub(crate) fn sweep_stale_temps(dir: &Path) {
    let me = std::process::id();
    let mut dirs = vec![dir.to_path_buf()];
    if let Ok(entries) = std::fs::read_dir(dir) {
        dirs.extend(entries.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path()));
    }
    for d in dirs {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let is_file = entry.file_type().is_ok_and(|t| t.is_file());
            if is_file && name.to_str().and_then(temp_owner).is_some_and(|pid| pid != me) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

/// Write through a sibling temp file and a rename, with the bytes flushed
/// before the rename makes them visible.
///
/// The fsync before the rename is what keeps a crash from exposing a renamed
/// file whose contents are still only in the page cache; the directory fsync
/// afterwards is what keeps the rename itself. The latter is best-effort —
/// Windows cannot open a directory as a file — and the previous copy is still
/// intact if it does not happen.
///
/// The OCR cache and the Markdown export write through here too since 21.0 —
/// the cache renamed an unsynced temp file and the export wrote in place.
/// (The annotated PDF does the same steps inline in `annotate.rs`.)
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)?;
    // A name no file of the reader's has, created exclusively (22.0): the
    // temp used to be `<file>.tmp`, opened with `create` — an existing file
    // of that name in the reader's folder was truncated and renamed away, and
    // a symlink there was followed. `create_new` refuses anything already at
    // the name, a symlink included. Short and not built from the file's name
    // (21.1.2): `<file>.<pid>.<n>.pagewise-tmp` pushed a long but legal name
    // past the 255-byte limit, and the export failed.
    let tmp = parent.join(temp_name(TMP_SEQ.fetch_add(1, Ordering::Relaxed)));

    // A file already at the name is not ours: refused, and left where it is.
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    if let Err(e) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        drop(file);
        // Ours from here: never left behind for the next write to trip over.
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    drop(file);
    commit_temp(&tmp, path)
}

/// Make a fully written and fsynced temp file the file at `path`: rename it
/// over `path` (retrying transient Windows sharing/AV locks), then fsync the
/// directory (best-effort — Windows cannot open a directory as a file). The
/// temp file is removed if rename fails.
fn commit_temp(tmp: &Path, path: &Path) -> std::io::Result<()> {
    let mut attempt = 0u32;
    let result = loop {
        match std::fs::rename(tmp, path) {
            Ok(()) => break Ok(()),
            Err(e)
                if cfg!(windows)
                    && e.kind() == std::io::ErrorKind::PermissionDenied
                    && attempt < 4 =>
            {
                std::thread::sleep(std::time::Duration::from_millis(5 << attempt));
                attempt += 1;
            }
            Err(e) => break Err(e),
        }
    };
    if let Err(e) = result {
        let _ = std::fs::remove_file(tmp);
        return Err(e);
    }
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    if let Ok(dir) = std::fs::File::open(parent) {
        let _ = dir.sync_all();
    }
    Ok(())
}

/// The text of a store file, `None` when it does not exist.
///
/// A file that exists but cannot be read is an error, never an empty document:
/// the frontend refuses to write over anything it could not read.
#[tauri::command]
pub async fn store_read_cmd(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let path = store_path(&app, &name)?;
    tauri::async_runtime::spawn_blocking(move || match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Failed to read {}: {e}", path.display())),
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Replace a store file's contents, atomically.
#[tauri::command]
pub async fn store_write_cmd(
    app: AppHandle,
    name: String,
    contents: String,
) -> Result<(), String> {
    if contents.len() > MAX_STORE_BYTES {
        return Err(format!(
            "Store file too large ({} bytes; max {MAX_STORE_BYTES})",
            contents.len()
        ));
    }
    let path = store_path(&app, &name)?;
    let backed_up = BACKED_UP.contains(&name.as_str());
    tauri::async_runtime::spawn_blocking(move || {
        let file_lock = lock_for_store_path(&path);
        let _guard = match file_lock.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if backed_up {
            keep_last_good(&path);
        }
        write_atomic(&path, contents.as_bytes())
            .map_err(|e| format!("Failed to write {}: {e}", path.display()))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// The stores that hold the reader's own work, and keep a last good copy (38.0).
///
/// Until 38.0 a store file that could not be read was left exactly as it was
/// and the reader told so — safe, but the only way back was to repair the JSON
/// by hand. Now the marks and the record keep `<name>.bak.json`: the file as it was
/// before a write, refreshed at most every ten minutes, and only from a file
/// that parses, so a damaged file never replaces the good copy. Conversations
/// are not backed up: a deleted conversation must not live on beside it.
pub const BACKED_UP: [&str; 2] = ["marks.json", "findings.json"];
const BACKUP_EVERY: std::time::Duration = std::time::Duration::from_secs(600);

/// `findings.json` → `findings.bak.json`: a store name of its own, so the
/// frontend can read it — finding bodies the backup still names are not pruned.
fn backup_path(path: &Path) -> PathBuf {
    let stem = path.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    path.with_file_name(format!("{stem}.bak.json"))
}

fn parses(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text).is_ok_and(|v| v.is_object())
}

/// Copy the file at `path` to its backup when the backup is missing or old, and the file parses.
pub(crate) fn keep_last_good(path: &Path) {
    let bak = backup_path(path);
    let fresh = std::fs::metadata(&bak)
        .and_then(|m| m.modified())
        .is_ok_and(|t| t.elapsed().is_ok_and(|age| age < BACKUP_EVERY));
    if fresh {
        return;
    }
    if let Ok(text) = std::fs::read_to_string(path) {
        if parses(&text) {
            let _ = write_atomic(&bak, text.as_bytes());
        }
    }
}

/// Put the last good copy back in place of a store file; false when there is none.
pub(crate) fn restore_last_good(path: &Path) -> std::io::Result<bool> {
    let Ok(text) = std::fs::read_to_string(backup_path(path)) else { return Ok(false) };
    if !parses(&text) {
        return Ok(false);
    }
    // The damaged file is kept beside it, never deleted: it is still the reader's.
    let mut damaged = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    damaged.push(".damaged");
    let _ = std::fs::copy(path, path.with_file_name(damaged));
    write_atomic(path, text.as_bytes())?;
    Ok(true)
}

/// Restore a backed-up store from its last good copy (38.0).
#[tauri::command]
pub async fn store_restore_cmd(app: AppHandle, name: String) -> Result<bool, String> {
    if !BACKED_UP.contains(&name.as_str()) {
        return Ok(false);
    }
    let path = store_path(&app, &name)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file_lock = lock_for_store_path(&path);
        let _guard = match file_lock.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        restore_last_good(&path).map_err(|e| format!("Failed to restore {}: {e}", path.display()))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// The absolute path of an allowed side directory, or an error.
fn store_dir_path(app: &AppHandle, dir: &str) -> Result<PathBuf, String> {
    if !is_allowed_side_dir(dir) {
        return Err("Invalid store directory".to_string());
    }
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No app data directory: {e}"))?;
    Ok(base.join(dir))
}

/// The names inside a side directory, as store file names.
#[tauri::command]
pub async fn store_list_cmd(app: AppHandle, dir: String) -> Result<Vec<String>, String> {
    let path = store_dir_path(&app, &dir)?;
    tauri::async_runtime::spawn_blocking(move || {
        let entries = match std::fs::read_dir(&path) {
            Ok(entries) => entries,
            // Nothing kept yet is not a failure.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("Failed to list {}: {e}", path.display())),
        };
        let mut names = Vec::new();
        for entry in entries.filter_map(Result::ok) {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let candidate = format!("{dir}/{name}");
            if store_file_name(&candidate).is_some() {
                names.push(candidate);
            }
        }
        Ok(names)
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Delete named files from a side directory. Missing ones are not an error.
#[tauri::command]
pub async fn store_delete_cmd(app: AppHandle, names: Vec<String>) -> Result<(), String> {
    // Only side directories: the root store files themselves are replaced by a
    // write, never removed.
    let paths = names
        .iter()
        .map(|name| {
            let in_side = [BODIES_DIR, CHATS_DIR]
                .iter()
                .any(|d| name.starts_with(&format!("{d}/")));
            if !in_side {
                return Err("Invalid store file name".to_string());
            }
            store_path(&app, name)
        })
        .collect::<Result<Vec<_>, _>>()?;
    tauri::async_runtime::spawn_blocking(move || {
        for path in paths {
            let file_lock = lock_for_store_path(&path);
            let _guard = match file_lock.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            match std::fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("Failed to delete {}: {e}", path.display())),
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_a_last_good_copy_and_restores_it() {
        let dir = std::env::temp_dir().join(format!("pw-bak-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("marks.json");
        // A store name of its own, which the frontend may read.
        assert_eq!(backup_path(&path), dir.join("marks.bak.json"));
        assert!(store_file_name("findings.bak.json").is_some());
        // Nothing to back up yet, and nothing to restore.
        keep_last_good(&path);
        assert!(!backup_path(&path).exists());
        assert!(!restore_last_good(&path).unwrap());

        std::fs::write(&path, r#"{"marks":{"version":1}}"#).unwrap();
        keep_last_good(&path);
        assert_eq!(std::fs::read_to_string(backup_path(&path)).unwrap(), r#"{"marks":{"version":1}}"#);

        // A damaged file never replaces the good copy, even once the copy is old.
        std::fs::write(&path, "{\"marks\": tru").unwrap();
        std::fs::remove_file(backup_path(&path)).unwrap();
        keep_last_good(&path);
        assert!(!backup_path(&path).exists());
        std::fs::write(backup_path(&path), r#"{"marks":{"version":1}}"#).unwrap();

        assert!(restore_last_good(&path).unwrap());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), r#"{"marks":{"version":1}}"#);
        assert_eq!(std::fs::read_to_string(dir.join("marks.json.damaged")).unwrap(), "{\"marks\": tru");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn accepts_the_names_the_stores_use() {
        for name in [
            "marks.json",
            "findings.json",
            "index-cache.json",
            "settings.json",
            "allowed-paths.json",
            "recent.json",
            "pagewise-v3-chats.json",
            "preferences.json",
        ] {
            assert_eq!(
                store_file_name(name),
                Some(PathBuf::from(name)),
                "{name} is a store file"
            );
        }
    }

    #[test]
    fn rejects_a_name_that_could_leave_the_store_directory() {
        for name in [
            "/etc/passwd",
            "/etc/passwd.json",
            "../../secrets.json",
            "..json",
            "sub/dir.json",
            "sub\\dir.json",
            ".hidden.json",
            "..",
            "marks.txt",
            "",
            "C:\\Users\\me\\settings.json",
        ] {
            assert_eq!(store_file_name(name), None, "{name} must not resolve");
        }
    }

    #[test]
    fn accepts_a_finding_body_and_nothing_else_in_that_directory() {
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        assert_eq!(
            store_file_name(&format!("finding-bodies/{id}.json")),
            Some(PathBuf::from(format!("finding-bodies/{id}.json")))
        );
        assert_eq!(
            store_file_name(&format!("chats/{id}.json")),
            Some(PathBuf::from(format!("chats/{id}.json")))
        );
        for name in [
            "finding-bodies/../../etc/passwd.json",
            "finding-bodies/not-hex-zzzzzzzz.json",
            "finding-bodies/.json",
            "finding-bodies/0f8fad5b-d9cb-469f-a165-70867728950e.txt",
            "chats/../../etc/passwd.json",
            "chats/not-hex-zzzzzzzz.json",
        ] {
            assert_eq!(store_file_name(name), None, "{name} must not resolve");
        }
    }

    #[test]
    fn a_write_replaces_the_file_and_leaves_no_temp_behind() {
        let dir = std::env::temp_dir().join(format!("pagewise-store-{}", std::process::id()));
        let path = dir.join("marks.json");
        write_atomic(&path, b"{\"a\":1}").expect("first write");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":1}");
        write_atomic(&path, b"{\"a\":2}").expect("second write");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":2}");
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with("tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temp files left: {leftovers:?}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_write_leaves_a_file_named_like_the_old_temp_alone() {
        // 21.0 wrote through `<file>.tmp` with `create`: a reader's own file of
        // that name beside an export was truncated and renamed away.
        let dir = std::env::temp_dir().join(format!("pagewise-store-tmp-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let theirs = dir.join("notes.md.tmp");
        std::fs::write(&theirs, b"the reader's own file").unwrap();
        write_atomic(&dir.join("notes.md"), b"export").expect("write");
        assert_eq!(std::fs::read(&theirs).unwrap(), b"the reader's own file");
        assert_eq!(std::fs::read(dir.join("notes.md")).unwrap(), b"export");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_refused_write_leaves_the_file_at_the_temp_name_alone() {
        // `create_new` refusing is the file already there; the cleanup after a
        // failed write deleted it all the same (Codex on #157).
        let dir = std::env::temp_dir().join(format!("pagewise-store-taken-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("notes.md");
        let seq = TMP_SEQ.load(Ordering::Relaxed);
        let mut names = Vec::new();
        // The name this write takes, and the next ones in case another test writes first.
        for n in seq..seq + 64 {
            let taken = dir.join(temp_name(n));
            std::fs::write(&taken, b"not ours").unwrap();
            names.push(taken);
        }
        let refused = write_atomic(&path, b"export").expect_err("the name is taken");
        assert_eq!(refused.kind(), std::io::ErrorKind::AlreadyExists);
        for taken in &names {
            assert_eq!(std::fs::read(taken).unwrap(), b"not ours", "{} was removed", taken.display());
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_long_name_that_is_legal_is_written() {
        // 21.1.1 built the temp name from the file's, ~20 bytes longer: a name
        // of 240 bytes was legal and its temp was not.
        let dir = std::env::temp_dir().join(format!("pagewise-store-long-{}", std::process::id()));
        let name = format!("{}.md", "a".repeat(240));
        write_atomic(&dir.join(&name), b"export").expect("a legal name is written");
        assert_eq!(std::fs::read(dir.join(&name)).unwrap(), b"export");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_crash_leftover_is_swept_and_nothing_else() {
        let dir = std::env::temp_dir().join(format!("pagewise-store-sweep-{}", std::process::id()));
        let sub = dir.join("finding-bodies");
        std::fs::create_dir_all(&sub).unwrap();
        let other = std::process::id().wrapping_add(1);
        let stale = [dir.join(format!(".pagewise-{other}-3.tmp")), sub.join(format!(".pagewise-{other}-0.tmp"))];
        let kept = [
            dir.join(format!(".pagewise-{}-7.tmp", std::process::id())),
            dir.join("settings.json"),
            dir.join(".pagewise-notes.tmp"),
            dir.join("report.md.tmp"),
        ];
        for f in stale.iter().chain(kept.iter()) {
            std::fs::write(f, b"x").unwrap();
        }
        sweep_stale_temps(&dir);
        for f in &stale {
            assert!(!f.exists(), "{} should be swept", f.display());
        }
        for f in &kept {
            assert!(f.exists(), "{} should be kept", f.display());
        }
        std::fs::remove_dir_all(&dir).ok();
    }
}
