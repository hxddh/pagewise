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
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;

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
#[cfg(test)]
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
        dirs.extend(
            entries
                .flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| e.path()),
        );
    }
    for d in dirs {
        let Ok(entries) = std::fs::read_dir(&d) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let is_file = entry.file_type().is_ok_and(|t| t.is_file());
            if is_file
                && name
                    .to_str()
                    .and_then(temp_owner)
                    .is_some_and(|pid| pid != me)
            {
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
    crate::fs_atomic::write_atomic_bytes(path, bytes, &TMP_SEQ, 0, false)
}

/// `marks.json.damaged` names `marks.json`: the copy a restore set aside, which the front end may
/// read to know that there was one (53.0). Never written by name.
fn restored_store(name: &str) -> Option<&str> {
    name.strip_suffix(".damaged")
        .filter(|store| BACKED_UP.contains(store))
}

fn read_store(path: &Path) -> std::io::Result<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        // Read, and not text: damaged. Empty text does not parse, which offers its backup;
        // an error says only that the file could not be read, and may be whole (53.0).
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => Ok(Some(String::new())),
        Err(e) => Err(e),
    }
}

/// The text of a store file, `None` when it does not exist.
///
/// A file that exists but cannot be read is an error, never an empty document:
/// the frontend refuses to write over anything it could not read.
#[tauri::command]
pub async fn store_read_cmd(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let path = match restored_store(&name) {
        Some(store) => store_path(&app, store)?.with_file_name(&name),
        None => store_path(&app, &name)?,
    };
    tauri::async_runtime::spawn_blocking(move || {
        read_store(&path).map_err(|e| format!("Failed to read {}: {e}", path.display()))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Replace a store file's contents, atomically.
#[tauri::command]
pub async fn store_write_cmd(app: AppHandle, name: String, contents: String) -> Result<(), String> {
    if contents.len() > MAX_STORE_BYTES {
        return Err(format!(
            "Store file too large ({} bytes; max {MAX_STORE_BYTES})",
            contents.len()
        ));
    }
    // A backup is written here and restored from here, never by the webview (39.0):
    // until then `findings.bak.json` was an ordinary store name it could overwrite.
    if is_backup_name(&name) {
        return Err("Invalid store file name".to_string());
    }
    let path = store_path(&app, &name)?;
    let generations = backup_generations(&name);
    tauri::async_runtime::spawn_blocking(move || {
        let file_lock = lock_for_store_path(&path);
        let _guard = match file_lock.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(generations) = generations {
            keep_last_good(&path, &contents, generations);
        }
        write_atomic(&path, contents.as_bytes())
            .map_err(|e| format!("Failed to write {}: {e}", path.display()))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// The stores that hold the reader's own work, and keep backups (38.0; 39.0).
///
/// Until 38.0 a store file that could not be read was left exactly as it was
/// and the reader told so — safe, but the only way back was to repair the JSON
/// by hand. 38.0 kept one `<name>.bak.json`. Since 39.0 there are up to five
/// generations, `<name>.bak.json` (newest) to `<name>.bak.4.json`, rolled at
/// most every ten minutes and only from a file that parses — so a damaged file
/// never becomes a backup, and a bad write noticed an hour later still has a
/// good copy behind it.
///
/// The conversations are backed up too: the index, and each conversation's own
/// file under `chats/` (three generations each, beside it). Deleting a
/// conversation deletes its backups with it (`store_delete_cmd`), so a
/// conversation the reader removed does not live on.
/// What the reader wrote about themselves, and their checklists, since 60.0.
pub const BACKED_UP: [&str; 4] = [
    "marks.json",
    "findings.json",
    "pagewise-v3-chats.json",
    "reader-context.json",
];
const BACKUP_GENERATIONS: usize = 5;
const CHAT_BACKUP_GENERATIONS: usize = 3;
const BACKUP_EVERY: std::time::Duration = std::time::Duration::from_secs(600);
/// Damaged copies kept beside a store before a restore refuses to make another.
const MAX_DAMAGED_COPIES: usize = 20;

/// How many generations of backup a store name keeps, or None for none.
fn backup_generations(name: &str) -> Option<usize> {
    if BACKED_UP.contains(&name) {
        Some(BACKUP_GENERATIONS)
    } else if name.starts_with(&format!("{CHATS_DIR}/")) {
        Some(CHAT_BACKUP_GENERATIONS)
    } else {
        None
    }
}

/// `findings.bak.json`, `findings.bak.3.json`, …: a backup's name. Readable as a
/// store (the frontend reads the record's backups so that finding bodies they
/// still name are not pruned), never writable as one.
pub(crate) fn is_backup_name(name: &str) -> bool {
    let file = name.rsplit('/').next().unwrap_or(name);
    let stem = file.strip_suffix(".json").unwrap_or(file);
    stem.split('.').skip(1).any(|part| part == "bak")
}

/// Side files, and damaged copies of a cache: the root store files themselves are replaced by a write, never removed.
fn is_removable(name: &str) -> bool {
    damaged_cache(name).is_some()
        || [BODIES_DIR, CHATS_DIR]
            .iter()
            .any(|d| name.starts_with(&format!("{d}/")))
            && store_file_name(name).is_some()
}

/// Generation 0 is `<stem>.bak.json`, the newest; generation n is `<stem>.bak.<n>.json`.
fn backup_path(path: &Path, generation: usize) -> PathBuf {
    let stem = path
        .file_stem()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    if generation == 0 {
        path.with_file_name(format!("{stem}.bak.json"))
    } else {
        path.with_file_name(format!("{stem}.bak.{generation}.json"))
    }
}

fn parse(text: &str) -> Option<serde_json::Value> {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .filter(|v| v.is_object() || v.is_array())
}

/// How many of the reader's entries a store holds: marks or findings across
/// documents for the record stores (`{ key: { version, docs: [{ marks: [...] }] } }`),
/// conversations for the index (its keys, less the `pagewise:` bookkeeping),
/// and messages for one conversation's file (an array).
fn count_entries(value: &serde_json::Value) -> usize {
    use serde_json::Value;
    let doc_entries = |doc: &Value| -> usize {
        doc.as_object()
            .map(|d| d.values().filter_map(Value::as_array).map(Vec::len).sum())
            .unwrap_or(0)
    };
    match value {
        Value::Array(items) => items.len(),
        Value::Object(map) => map
            .iter()
            .map(|(key, v)| match v.get("docs").and_then(Value::as_array) {
                Some(docs) => docs.iter().map(doc_entries).sum(),
                None if key.starts_with("pagewise:") => 0,
                None => 1,
            })
            .sum(),
        _ => 0,
    }
}

/// Whether going from `old` entries to `new` loses more than half of them.
fn drops_more_than_half(old: usize, new: usize) -> bool {
    new.saturating_mul(2) < old
}

fn rename_with_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    crate::fs_atomic::rename_with_retry(from, to)
}

/// After a shrink (e.g. clearing an old project), keep the pre-wipe backup frozen
/// for this long before allowing new work to resume backing up into the younger slots
/// while retaining the pre-wipe copy in the oldest slot (40.0).
const SHRINK_FREEZE_WINDOW: std::time::Duration = std::time::Duration::from_secs(24 * 3600);

/// Before `path` is replaced by `next`: roll its backups and make the file as it
/// is now the newest — when the newest is ten minutes old (or missing), or at
/// once when `next` loses more than half of the file's entries, so the copy just
/// before a wipe is always kept.
///
/// A roll is refused while the newest backup is younger than `SHRINK_FREEZE_WINDOW`
/// and the file holds fewer than half its entries: after a wipe (a bug, a sync
/// tool, a torn restore) the emptied file cannot push the good generations out one
/// roll at a time. After 24 hours of continued work (an intentional clear), rolls
/// resume into slots 0..generations-2 so the newest work is backed up again while
/// the oldest slot still retains the pre-wipe generation.
pub(crate) fn keep_last_good(path: &Path, next: &str, generations: usize) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let Some(current) = parse(&text) else { return };
    let now_count = count_entries(&current);
    let next_count = parse(next).map_or(0, |v| count_entries(&v));
    let wipe = drops_more_than_half(now_count, next_count);
    let newest = backup_path(path, 0);
    let written = |p: &Path| std::fs::metadata(p).and_then(|m| m.modified()).ok();
    // A backup from the future is not an old one (58.0): the clock was put back, or the disk is a server's with
    // a clock of its own, and every save then rolled one good copy out. It is as old as the file is newer.
    let newest_age = written(&newest).and_then(|at| {
        at.elapsed().ok().or_else(|| {
            let file = written(path)?;
            Some(file.duration_since(at).unwrap_or_else(|e| e.duration()))
        })
    });
    let fresh = newest_age.is_some_and(|age| age < BACKUP_EVERY);
    if fresh && !wipe {
        return;
    }
    let newest_count = std::fs::read_to_string(&newest)
        .ok()
        .and_then(|t| parse(&t))
        .map(|v| count_entries(&v));
    let anchor = (generations >= 3).then(|| backup_path(path, generations - 1));
    let mut anchor_count = anchor
        .as_ref()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| parse(&t))
        .map(|v| count_entries(&v));
    let mut keep_oldest_anchor = anchor_count.is_some_and(|c| drops_more_than_half(c, now_count));
    if let Some(kept) = newest_count {
        if drops_more_than_half(kept, now_count) {
            if newest_age.is_none_or(|age| age < SHRINK_FREEZE_WINDOW) {
                eprintln!(
                    "store_io: not rolling the backups of {}: it holds {now_count} entries, the newest backup {kept}",
                    path.display()
                );
                return;
            }
            // After 24h of new work post-clear, preserve the pre-wipe snapshot in
            // the oldest slot (replacing any smaller copy there) and keep it pinned
            // across subsequent rolls until the store regrows past half its size (40.0).
            if let Some(ref anchor_path) = anchor {
                if anchor_count.is_none_or(|c| c < kept) {
                    if let Ok(bytes) = std::fs::read(&newest) {
                        if write_atomic(anchor_path, &bytes).is_ok() {
                            anchor_count = Some(kept);
                        }
                    }
                }
                keep_oldest_anchor =
                    anchor_count.is_some_and(|c| drops_more_than_half(c, now_count));
            }
        }
    }
    let top_roll = if keep_oldest_anchor {
        generations.saturating_sub(2)
    } else {
        generations.saturating_sub(1)
    };
    for generation in (0..top_roll).rev() {
        let from = backup_path(path, generation);
        if from.exists() {
            let _ = rename_with_retry(&from, &backup_path(path, generation + 1));
        }
    }
    if write_atomic(&newest, text.as_bytes()).is_ok() && wipe {
        eprintln!(
            "store_io: a write to {} drops {now_count} entries to {next_count}; the copy before it is the newest backup",
            path.display()
        );
    }
}

/// Every name a damaged copy of `path` can have: `<name>.damaged`, `<name>.damaged.1`, …
fn damaged_paths(path: &Path) -> Vec<PathBuf> {
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
        return Vec::new();
    };
    (0..MAX_DAMAGED_COPIES)
        .map(|n| {
            if n == 0 {
                format!("{name}.damaged")
            } else {
                format!("{name}.damaged.{n}")
            }
        })
        .map(|candidate| path.with_file_name(candidate))
        .collect()
}

/// The first damaged-copy name not taken.
fn free_damaged_path(path: &Path) -> Option<PathBuf> {
    damaged_paths(path)
        .into_iter()
        .find(|candidate| std::fs::symlink_metadata(candidate).is_err())
}

/// Delete a side file and what was kept of it: a conversation's backups, and
/// the damaged copies a restore set aside (Codex, PR #222). Those still hold
/// the reader's questions and excerpts, and no sweep reaches their names, so a
/// cleared conversation left them on disk for good.
fn remove_side_file(path: &Path) -> Result<(), String> {
    let chat = path.parent().and_then(Path::file_name) == Some(CHATS_DIR.as_ref());
    let backups = if chat { CHAT_BACKUP_GENERATIONS } else { 0 };
    let copies = (0..backups).map(|generation| backup_path(path, generation));
    // The file itself last: while a copy of it is left, it is still there to be removed again (59.0).
    remove_all(
        copies
            .chain(damaged_paths(path))
            .chain([path.to_path_buf()]),
    )
}

fn remove_all(files: impl IntoIterator<Item = PathBuf>) -> Result<(), String> {
    for file in files {
        match std::fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!("Failed to delete {}: {e}", file.display()));
            }
            _ => {}
        }
    }
    Ok(())
}

/// The newest backup that parses, and when it was written.
fn last_good(path: &Path, generations: usize) -> Option<(String, Option<std::time::SystemTime>)> {
    (0..generations).find_map(|g| {
        let backup = backup_path(path, g);
        let text = std::fs::read_to_string(&backup).ok()?;
        parse(&text)?;
        let at = std::fs::metadata(&backup).and_then(|m| m.modified()).ok();
        Some((text, at))
    })
}

/// Put the newest backup that parses back in place of a store file; false when there is none.
pub(crate) fn restore_last_good(path: &Path, generations: usize) -> std::io::Result<bool> {
    let Some((text, _)) = last_good(path, generations) else {
        return Ok(false);
    };
    // The damaged file is kept beside it, never deleted: it is still the reader's.
    // A damaged copy from an earlier restore is never written over (39.0).
    if let Ok(damaged) = std::fs::read(path) {
        let target = free_damaged_path(path).ok_or_else(|| {
            std::io::Error::other(format!(
                "{MAX_DAMAGED_COPIES} damaged copies are already kept"
            ))
        })?;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)?;
        file.write_all(&damaged)?;
        crate::fs_atomic::sync_file(&file)?;
    }
    write_atomic(path, text.as_bytes())?;
    Ok(true)
}

/// Restore a backed-up store from its newest good backup (38.0; 39.0).
#[tauri::command]
pub async fn store_restore_cmd(app: AppHandle, name: String) -> Result<bool, String> {
    let Some(generations) = backup_generations(&name) else {
        return Ok(false);
    };
    let path = store_path(&app, &name)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file_lock = lock_for_store_path(&path);
        let _guard = match file_lock.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        restore_last_good(&path, generations)
            .map_err(|e| format!("Failed to restore {}: {e}", path.display()))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// When the copy a restore would put back was written, in milliseconds since 1970; none when there is none (61.0).
#[tauri::command]
pub async fn store_backup_cmd(app: AppHandle, name: String) -> Result<Option<f64>, String> {
    let Some(generations) = backup_generations(&name) else {
        return Ok(None);
    };
    let path = store_path(&app, &name)?;
    tauri::async_runtime::spawn_blocking(move || {
        last_good(&path, generations).map(|(_, at)| {
            at.and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0.0, |d| d.as_millis() as f64)
        })
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))
}

/// Text read from documents, kept to spare reading it again.
const CACHES: [&str; 2] = ["index-cache.json", "section-maps.json"];

/// The stores begun again when damaged: choices the reader can make again, unfinished words, and since 60.0 what is
/// made again by reading. Every other one is left as it is, for its backup or for the reader.
const BEGUN_AGAIN: [&str; 7] = [
    "preferences.json",
    "models.json",
    "drafts.json",
    "recent.json",
    "document-texts.json",
    CACHES[0],
    CACHES[1],
];

/// `index-cache.json.damaged` names every damaged copy of `index-cache.json`: one may hold text of an encrypted
/// document from before 59.0, and nothing can take only that out of it.
fn damaged_cache(name: &str) -> Option<&str> {
    name.strip_suffix(".damaged")
        .filter(|store| CACHES.contains(store))
}

/// Those, a conversation of which no backup is good, since the next question is written under its name, and since
/// 61.0 a store of the reader's own work that has none either: nothing could be saved in it again, ever.
fn may_set_aside(name: &str) -> bool {
    BEGUN_AGAIN.contains(&name)
        || BACKED_UP.contains(&name)
        || (name.starts_with(&format!("{CHATS_DIR}/")) && store_file_name(name).is_some())
}

/// Move a damaged file of these out of the way, to a name of its own beside it (59.0). It used to be deleted,
/// which `store_delete_cmd` refuses outside the side directories: no setting could be changed again, ever.
/// A file that reads is not moved: the front end is behind, and has to read it. Nor is one with a good backup: that
/// is the reader's to put back.
fn set_aside(path: &Path) -> std::io::Result<()> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let chat = path.parent().and_then(Path::file_name) == Some(CHATS_DIR.as_ref());
    let whole = |v: serde_json::Value| if chat { v.is_array() } else { v.is_object() };
    if serde_json::from_slice(&bytes).is_ok_and(whole) {
        return Err(std::io::Error::other("the file is not damaged"));
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    if BACKED_UP.contains(&name.as_ref()) && last_good(path, BACKUP_GENERATIONS).is_some() {
        return Err(std::io::Error::other("it has a good backup"));
    }
    let target = free_damaged_path(path).ok_or_else(|| {
        std::io::Error::other(format!(
            "{MAX_DAMAGED_COPIES} damaged copies are already kept"
        ))
    })?;
    rename_with_retry(path, &target)
}

#[tauri::command]
pub async fn store_set_aside_cmd(app: AppHandle, name: String) -> Result<(), String> {
    if !may_set_aside(&name) {
        return Err("Invalid store file name".to_string());
    }
    let path = store_path(&app, &name)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file_lock = lock_for_store_path(&path);
        let _guard = match file_lock.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        set_aside(&path).map_err(|e| format!("Failed to set {} aside: {e}", path.display()))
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

/// Delete named files from a side directory, or the damaged copies of a cache. Missing ones are not an error.
#[tauri::command]
pub async fn store_delete_cmd(app: AppHandle, names: Vec<String>) -> Result<(), String> {
    let paths = names
        .iter()
        .map(|name| {
            if !is_removable(name) {
                return Err("Invalid store file name".to_string());
            }
            match damaged_cache(name) {
                Some(store) => Ok((store_path(&app, store)?, true)),
                None => Ok((store_path(&app, name)?, false)),
            }
        })
        .collect::<Result<Vec<_>, String>>()?;
    tauri::async_runtime::spawn_blocking(move || {
        for (path, only_damaged) in paths {
            let file_lock = lock_for_store_path(&path);
            let _guard = match file_lock.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            if only_damaged {
                remove_all(damaged_paths(&path))?;
            } else {
                remove_side_file(&path)?;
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
    use std::sync::atomic::Ordering;

    #[test]
    fn deleting_a_conversation_takes_its_backups_and_damaged_copies() {
        let dir = std::env::temp_dir()
            .join(format!("pw-del-{}", std::process::id()))
            .join(CHATS_DIR);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let chat = dir.join("c1.json");
        let mut kept = vec![chat.clone(), backup_path(&chat, 0), backup_path(&chat, 2)];
        kept.extend(damaged_paths(&chat).into_iter().take(3));
        for p in &kept {
            std::fs::write(p, "{\"q\": \"the reader's question").unwrap();
        }
        let other = dir.join("c2.json.damaged");
        std::fs::write(&other, "x").unwrap();
        // A backup that will not go: the conversation is still there, to be removed again.
        let stuck = backup_path(&chat, 1);
        std::fs::create_dir(&stuck).unwrap();
        assert!(remove_side_file(&chat).is_err());
        assert!(chat.exists());
        std::fs::remove_dir(&stuck).unwrap();
        remove_side_file(&chat).unwrap();
        for p in &kept {
            assert!(!p.exists(), "{} should be gone", p.display());
        }
        assert!(other.exists(), "another conversation's copy is not touched");
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    /// The table the tests' disk and the UI harness's answer by too, so that none of the three is kinder.
    #[test]
    fn names_are_taken_as_the_shared_table_says() {
        let table: serde_json::Value =
            serde_json::from_str(include_str!("../store-rules.json")).unwrap();
        let cases = table["cases"].as_array().unwrap();
        assert!(cases.len() > 20);
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let may = |what: &str| case["may"].as_array().unwrap().iter().any(|v| v == what);
            let readable = store_file_name(name).is_some() || restored_store(name).is_some();
            assert_eq!(readable, may("read"), "read {name}");
            let writable = !is_backup_name(name) && store_file_name(name).is_some();
            assert_eq!(writable, may("write"), "write {name}");
            assert_eq!(is_removable(name), may("remove"), "remove {name}");
            assert_eq!(may_set_aside(name), may("setAside"), "set aside {name}");
        }
        for (dir, may) in table["dirs"].as_object().unwrap() {
            assert_eq!(is_allowed_side_dir(dir), may == true, "{dir}");
        }
    }

    #[test]
    fn a_damaged_record_is_moved_aside_only_without_a_good_backup() {
        let dir = std::env::temp_dir().join(format!("pw-aside-record-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for name in BACKED_UP {
            assert!(may_set_aside(name));
            let path = dir.join(name);
            std::fs::write(&path, "{ half").unwrap();
            std::fs::write(backup_path(&path, 0), "{ half too").unwrap();
            std::fs::write(backup_path(&path, 2), "{}").unwrap();
            let (text, at) = last_good(&path, BACKUP_GENERATIONS).unwrap();
            assert_eq!((text.as_str(), at.is_some()), ("{}", true));
            assert!(set_aside(&path).is_err(), "{name}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ half");
            std::fs::remove_file(backup_path(&path, 2)).unwrap();
            assert!(last_good(&path, BACKUP_GENERATIONS).is_none());
            set_aside(&path).unwrap();
            assert!(!path.exists());
            assert_eq!(
                std::fs::read_to_string(&damaged_paths(&path)[0]).unwrap(),
                "{ half"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_damaged_file_is_moved_aside_with_its_bytes_and_a_whole_one_is_not() {
        let dir = std::env::temp_dir().join(format!("pw-aside-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("preferences.json");
        assert!(
            set_aside(&path).is_ok(),
            "nothing there is nothing in the way"
        );
        let damaged: [&[u8]; 4] = [b"{ \"app", b"", b"[]", &[b'{', 0xff]];
        for (n, bytes) in damaged.iter().enumerate() {
            std::fs::write(&path, bytes).unwrap();
            set_aside(&path).unwrap();
            assert!(!path.exists());
            // Each beside the ones before it.
            for (copy, was) in damaged_paths(&path).iter().zip(&damaged[..=n]) {
                assert_eq!(std::fs::read(copy).unwrap(), *was);
            }
        }
        std::fs::write(&path, "{\"app\":{}}").unwrap();
        assert!(set_aside(&path).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"app\":{}}");
        // What `index-cache.json.damaged` names: the copies, all of them, and not the file.
        remove_all(damaged_paths(&path)).unwrap();
        assert!(path.exists() && !damaged_paths(&path).iter().any(|p| p.exists()));
        // A conversation is a list.
        std::fs::create_dir_all(dir.join(CHATS_DIR)).unwrap();
        let chat = dir.join(CHATS_DIR).join("00000000.json");
        std::fs::write(&chat, "[]").unwrap();
        assert!(set_aside(&chat).is_err());
        std::fs::write(&chat, "[{\"id\"").unwrap();
        set_aside(&chat).unwrap();
        assert_eq!(
            std::fs::read(&damaged_paths(&chat)[0]).unwrap(),
            b"[{\"id\""
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_that_is_not_text_is_damaged_and_one_that_cannot_be_read_is_an_error() {
        let dir = std::env::temp_dir().join(format!("pw-read-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("marks.json");
        assert_eq!(read_store(&path).unwrap(), None);
        std::fs::write(&path, [b'{', 0xff, 0xfe]).unwrap();
        assert_eq!(read_store(&path).unwrap().as_deref(), Some(""));
        assert!(
            read_store(&dir).is_err(),
            "a folder cannot be read as a file"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_a_backed_up_store_has_a_damaged_copy_to_read() {
        assert_eq!(
            restored_store("pagewise-v3-chats.json.damaged"),
            Some("pagewise-v3-chats.json")
        );
        for name in ["marks.json", "../marks.json.damaged", "x.json.damaged"] {
            assert_eq!(restored_store(name), None, "{name}");
        }
        assert!(store_file_name("marks.json.damaged").is_none());
    }

    #[test]
    fn keeps_a_last_good_copy_and_restores_it() {
        let dir = std::env::temp_dir().join(format!("pw-bak-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("marks.json");
        // A store name of its own, which the frontend may read but not write.
        assert_eq!(backup_path(&path, 0), dir.join("marks.bak.json"));
        assert_eq!(backup_path(&path, 3), dir.join("marks.bak.3.json"));
        assert!(store_file_name("findings.bak.json").is_some());
        // Nothing to back up yet, and nothing to restore.
        keep_last_good(&path, "{}", 5);
        assert!(!backup_path(&path, 0).exists());
        assert!(!restore_last_good(&path, 5).unwrap());

        std::fs::write(&path, r#"{"marks":{"version":1}}"#).unwrap();
        keep_last_good(&path, r#"{"marks":{"version":1}}"#, 5);
        assert_eq!(
            std::fs::read_to_string(backup_path(&path, 0)).unwrap(),
            r#"{"marks":{"version":1}}"#
        );

        // A damaged file never replaces the good copy, even once the copy is old.
        std::fs::write(&path, "{\"marks\": tru").unwrap();
        std::fs::remove_file(backup_path(&path, 0)).unwrap();
        keep_last_good(&path, "{}", 5);
        assert!(!backup_path(&path, 0).exists());
        std::fs::write(backup_path(&path, 0), r#"{"marks":{"version":1}}"#).unwrap();

        assert!(restore_last_good(&path, 5).unwrap());
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            r#"{"marks":{"version":1}}"#
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("marks.json.damaged")).unwrap(),
            "{\"marks\": tru"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A record of `n` marks in one document, as `mark-store.ts` writes it.
    fn marks(n: usize) -> String {
        let list: Vec<_> = (0..n)
            .map(|i| serde_json::json!({ "id": format!("m{i}") }))
            .collect();
        serde_json::json!({ "marks": { "version": 3, "docs": [{ "path": "/a.pdf", "marks": list }] } }).to_string()
    }

    /// Make a file look `minutes` old, as if the ten minutes between rolls had passed.
    fn age(path: &Path, minutes: u64) {
        let then = std::time::SystemTime::now() - std::time::Duration::from_secs(minutes * 60);
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(then)
            .unwrap();
    }

    /// Write `next` over `path` the way `store_write_cmd` does.
    fn write_store(path: &Path, next: &str) {
        keep_last_good(path, next, BACKUP_GENERATIONS);
        write_atomic(path, next.as_bytes()).unwrap();
    }

    #[test]
    fn keeps_five_generations_rolled_at_most_every_ten_minutes() {
        let dir = std::env::temp_dir().join(format!("pw-gens-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("marks.json");
        std::fs::write(&path, marks(1)).unwrap();
        for n in 2..=8 {
            write_store(&path, &marks(n));
            // A second write inside the ten minutes does not roll again.
            write_store(&path, &marks(n));
            age(&backup_path(&path, 0), 11);
        }
        // Newest first: the file as it was before each of the last five rolls.
        let counts: Vec<usize> = (0..BACKUP_GENERATIONS)
            .map(|g| {
                count_entries(
                    &parse(&std::fs::read_to_string(backup_path(&path, g)).unwrap()).unwrap(),
                )
            })
            .collect();
        assert_eq!(counts, vec![7, 6, 5, 4, 3]);
        assert!(!backup_path(&path, BACKUP_GENERATIONS).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_backup_dated_in_the_future_is_not_taken_for_an_old_one() {
        let dir = std::env::temp_dir().join(format!("pw-future-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("marks.json");
        let kept = |g| {
            std::fs::read_to_string(backup_path(&path, g))
                .ok()
                .and_then(|t| parse(&t))
                .map(|v| count_entries(&v))
        };
        for g in 0..BACKUP_GENERATIONS {
            std::fs::write(backup_path(&path, g), marks(10 - g)).unwrap();
        }
        std::fs::write(&path, marks(11)).unwrap();
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(3600);
        let date = |p: &Path, at| {
            let file = std::fs::File::options().write(true).open(p).unwrap();
            file.set_modified(at).unwrap();
        };
        // The disk of a server whose clock is an hour ahead: five saves in a minute.
        for n in 12..17 {
            date(&backup_path(&path, 0), later);
            date(&path, later + std::time::Duration::from_secs(10));
            write_store(&path, &marks(n));
        }
        assert_eq!(kept(0), Some(10));
        assert_eq!(kept(4), Some(6), "the oldest copy is still there");
        // Ten minutes on by that clock it rolls, once.
        date(&path, later + BACKUP_EVERY);
        write_store(&path, &marks(17));
        assert_eq!((kept(0), kept(1)), (Some(16), Some(10)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_wipe_keeps_the_copy_before_it_and_does_not_roll_the_good_ones_away() {
        let dir = std::env::temp_dir().join(format!("pw-wipe-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("findings.json");
        std::fs::write(&path, marks(10)).unwrap();
        write_store(&path, &marks(12)); // backup: 10
                                        // Inside the ten minutes, a write that loses most entries still saves the copy before it.
        write_store(&path, &marks(2)); // backup: 12, 10
        assert_eq!(
            count_entries(
                &parse(&std::fs::read_to_string(backup_path(&path, 0)).unwrap()).unwrap()
            ),
            12
        );
        assert_eq!(
            count_entries(
                &parse(&std::fs::read_to_string(backup_path(&path, 1)).unwrap()).unwrap()
            ),
            10
        );
        // An hour of writes on the emptied file: no roll, the good generations stay.
        for _ in 0..6 {
            age(&backup_path(&path, 0), 11);
            write_store(&path, &marks(2));
        }
        assert_eq!(
            count_entries(
                &parse(&std::fs::read_to_string(backup_path(&path, 0)).unwrap()).unwrap()
            ),
            12
        );
        assert_eq!(
            count_entries(
                &parse(&std::fs::read_to_string(backup_path(&path, 1)).unwrap()).unwrap()
            ),
            10
        );
        assert!(!backup_path(&path, 2).exists());
        // Back to at least half: rolls resume.
        write_store(&path, &marks(6));
        age(&backup_path(&path, 0), 11);
        write_store(&path, &marks(7));
        assert_eq!(
            count_entries(
                &parse(&std::fs::read_to_string(backup_path(&path, 0)).unwrap()).unwrap()
            ),
            6
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_post_wipe_anchor_survives_many_resumed_rolls_after_24_hours() {
        let dir = std::env::temp_dir().join(format!("pw-wipe-anchor-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("findings.json");
        std::fs::write(&path, marks(100)).unwrap();
        write_store(&path, &marks(2)); // wipe: newest backup holds 100
        assert_eq!(
            count_entries(
                &parse(&std::fs::read_to_string(backup_path(&path, 0)).unwrap()).unwrap()
            ),
            100
        );
        // Age newest past the 24-hour freeze window, then perform 8 subsequent rolls of small work.
        age(&backup_path(&path, 0), 25 * 60);
        for i in 0..8 {
            write_store(&path, &marks(2 + (i % 3)));
            age(&backup_path(&path, 0), 11);
        }
        // Newest backup tracks recent work, while the oldest slot still retains the 100-entry anchor.
        let newest = count_entries(
            &parse(&std::fs::read_to_string(backup_path(&path, 0)).unwrap()).unwrap(),
        );
        let anchor = count_entries(
            &parse(&std::fs::read_to_string(backup_path(&path, BACKUP_GENERATIONS - 1)).unwrap())
                .unwrap(),
        );
        assert!(
            newest <= 4,
            "recent work should resume rolling into younger slots (got {newest})"
        );
        assert_eq!(
            anchor, 100,
            "pre-wipe anchor must survive repeated resumed rolls"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_restore_takes_the_newest_good_generation_and_keeps_every_damaged_copy() {
        let dir = std::env::temp_dir().join(format!("pw-restore-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("marks.json");
        std::fs::write(backup_path(&path, 0), "{\"torn").unwrap();
        std::fs::write(backup_path(&path, 1), marks(4)).unwrap();
        std::fs::write(backup_path(&path, 2), marks(3)).unwrap();
        std::fs::write(&path, "first damage").unwrap();
        assert!(restore_last_good(&path, 5).unwrap());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), marks(4));
        // Damaged again: the first damaged copy is not written over.
        std::fs::write(&path, "second damage").unwrap();
        assert!(restore_last_good(&path, 5).unwrap());
        assert_eq!(
            std::fs::read_to_string(dir.join("marks.json.damaged")).unwrap(),
            "first damage"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("marks.json.damaged.1")).unwrap(),
            "second damage"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backups_are_named_apart_and_never_writable_as_stores() {
        for name in [
            "findings.bak.json",
            "marks.bak.3.json",
            "pagewise-v3-chats.bak.json",
        ] {
            assert!(is_backup_name(name), "{name}");
        }
        for name in [
            "findings.json",
            "backup.json",
            "bak.json",
            "marks.baker.json",
            "chats/0f8fad5b-d9cb.json",
        ] {
            assert!(!is_backup_name(name), "{name}");
        }
        // A conversation's backups are not even store names: invisible to the
        // directory listing, so the orphan sweep never sees them.
        let chat = PathBuf::from("chats/0f8fad5b-d9cb-469f-a165-70867728950e.json");
        let bak = backup_path(&chat, 1);
        assert_eq!(
            store_file_name(&bak.to_string_lossy().replace('\\', "/")),
            None
        );
        assert_eq!(
            backup_generations("chats/0f8fad5b-d9cb-469f-a165-70867728950e.json"),
            Some(CHAT_BACKUP_GENERATIONS)
        );
        assert_eq!(
            backup_generations("pagewise-v3-chats.json"),
            Some(BACKUP_GENERATIONS)
        );
        assert_eq!(backup_generations("settings.json"), None);
    }

    #[test]
    fn entries_are_counted_per_store_shape() {
        assert_eq!(count_entries(&parse(&marks(3)).unwrap()), 3);
        let index = serde_json::json!({ "/a.pdf": { "sidecar": "x" }, "/b.pdf": { "sidecar": "y" }, "pagewise:saved-at": {} });
        assert_eq!(count_entries(&index), 2);
        assert_eq!(count_entries(&serde_json::json!([1, 2, 3, 4])), 4);
        assert!(drops_more_than_half(10, 4));
        assert!(!drops_more_than_half(10, 5));
        assert!(drops_more_than_half(1, 0));
        assert!(!drops_more_than_half(0, 0));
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
            assert_eq!(
                std::fs::read(taken).unwrap(),
                b"not ours",
                "{} was removed",
                taken.display()
            );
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
        let stale = [
            dir.join(format!(".pagewise-{other}-3.tmp")),
            sub.join(format!(".pagewise-{other}-0.tmp")),
        ];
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
