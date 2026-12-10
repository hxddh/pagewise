//! What local OCR has read, kept on disk per file (14.0).
//!
//! Recognising a scanned page costs seconds of CPU, and every page of a scan
//! needs it before search, citations and highlights work there. Doing that
//! again on every open would make a 300-page scan feel new each time, so the
//! words and their boxes are written here, one JSON file per document.
//!
//! Keyed by the content fingerprint (`file_identity`), not the path: a renamed
//! or moved scan keeps what was read on it, and a rewritten file misses. The
//! fingerprint is validated into a file name here, never trusted as one — it
//! comes from the webview.
//!
//! The front end owns the format; this only stores, returns and prunes it.

use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

use tauri::{AppHandle, Manager};

/// A document's cache may not exceed this. A 1,000-page scan encodes to ~20 MB.
const MAX_FILE_BYTES: usize = 48 * 1024 * 1024;
/// The whole directory is pruned back to this, least recently written first.
const MAX_DIR_BYTES: u64 = 256 * 1024 * 1024;
/// Serializes OCR cache writes and directory clears so an in-flight flush can
/// never race `ocr_cache_clear` (`remove_dir_all`) or overwrite a sibling section.
static OCR_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn lock_ocr() -> std::sync::MutexGuard<'static, ()> {
    match OCR_LOCK.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// `fnv1a64:<16 hex>:<length>` → `fnv1a64-<16 hex>-<length>.json`, or None.
pub fn cache_file_name(identity: &str) -> Option<String> {
    let mut parts = identity.split(':');
    let (Some("fnv1a64"), Some(hash), Some(len), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    let hex = hash.len() == 16 && hash.bytes().all(|b| b.is_ascii_hexdigit());
    let digits = !len.is_empty() && len.len() <= 20 && len.bytes().all(|b| b.is_ascii_digit());
    (hex && digits).then(|| format!("fnv1a64-{}-{len}.json", hash.to_ascii_lowercase()))
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("ocr"))
        .map_err(|e| format!("No app data directory: {e}"))
}

fn cache_path(app: &AppHandle, identity: &str) -> Result<PathBuf, String> {
    let name = cache_file_name(identity).ok_or("Invalid document identity")?;
    Ok(cache_dir(app)?.join(name))
}

fn section_dir_for(path: &Path) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(".d");
    PathBuf::from(os)
}

fn section_file_name(section: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in section.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("s-{h:016x}.json")
}

/// Bytes an entry takes: the base file plus every section file, excluding
/// `skip` (the section about to be replaced, when sizing a write).
fn entry_size_excluding(path: &Path, skip: Option<&Path>) -> u64 {
    let mut size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let sdir = section_dir_for(path);
    if let Ok(rd) = std::fs::read_dir(&sdir) {
        for e in rd.filter_map(Result::ok) {
            if skip.is_some_and(|s| s == e.path()) {
                continue;
            }
            if let Ok(m) = e.metadata() {
                if m.is_file() {
                    size += m.len();
                }
            }
        }
    }
    size
}

fn entry_size(path: &Path) -> u64 {
    entry_size_excluding(path, None)
}

/// When an entry was last written: the newest of its base file, its section
/// directory and every section file (43: whichever of base or section
/// directory `read_dir` listed first decided, so an often-updated document
/// could be pruned as the oldest).
fn entry_mtime(path: &Path) -> SystemTime {
    let mtime = |p: &Path| std::fs::metadata(p).and_then(|m| m.modified()).ok();
    let sdir = section_dir_for(path);
    let mut newest = [mtime(path), mtime(&sdir)].into_iter().flatten().max();
    if let Ok(rd) = std::fs::read_dir(&sdir) {
        for e in rd.filter_map(Result::ok) {
            newest = newest.max(mtime(&e.path()));
        }
    }
    newest.unwrap_or(SystemTime::UNIX_EPOCH)
}

fn remove_entry(path: &Path) -> bool {
    let mut removed = false;
    if std::fs::remove_file(path).is_ok() {
        removed = true;
    }
    let sdir = section_dir_for(path);
    if std::fs::remove_dir_all(&sdir).is_ok() {
        removed = true;
    }
    removed
}

/// Read an entry, base and sections merged. Takes the cache lock (43): a full
/// write removes the section directory, and a read racing it could merge a
/// half-removed set of sections.
fn read_merged_entry(path: &Path) -> Result<Option<String>, String> {
    let _guard = lock_ocr();
    let base_raw = match std::fs::read_to_string(path) {
        Ok(s) => Some(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("Failed to read OCR cache: {e}")),
    };
    let sdir = section_dir_for(path);
    let Ok(rd) = std::fs::read_dir(&sdir) else {
        return Ok(base_raw);
    };
    let mut section_files: Vec<PathBuf> = rd
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    if section_files.is_empty() {
        return Ok(base_raw);
    }
    section_files.sort();
    let mut root: serde_json::Map<String, serde_json::Value> = base_raw
        .as_deref()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    for sf in section_files {
        let Ok(raw) = std::fs::read_to_string(&sf) else {
            continue;
        };
        if let Ok(serde_json::Value::Object(mut obj)) = serde_json::from_str(&raw) {
            if let (Some(serde_json::Value::String(sec)), Some(val)) =
                (obj.remove("section"), obj.remove("value"))
            {
                root.insert(sec, val);
            }
        }
    }
    if root.is_empty() {
        return Ok(None);
    }
    serde_json::to_string(&serde_json::Value::Object(root))
        .map(Some)
        .map_err(|e| format!("Failed to serialize OCR cache: {e}"))
}

/// Delete the least recently written entries until the directory fits `budget`.
/// `keep` is never deleted: it is the entry just written.
pub fn prune(dir: &Path, budget: u64, keep: &Path) -> std::io::Result<()> {
    let mut seen = std::collections::HashSet::new();
    let mut entries: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
    for e in std::fs::read_dir(dir)?.filter_map(Result::ok) {
        let p = e.path();
        let base = if p.is_dir() && p.extension().is_some_and(|x| x == "d") {
            let s = p.to_string_lossy();
            PathBuf::from(s.trim_end_matches(".d"))
        } else if p.is_file() && p.extension().is_some_and(|x| x == "json") {
            p
        } else {
            continue;
        };
        if !seen.insert(base.clone()) {
            continue;
        }
        entries.push((entry_mtime(&base), entry_size(&base), base));
    }
    let mut total: u64 = entries.iter().map(|f| f.1).sum();
    entries.sort_by_key(|f| f.0);
    for (_, len, path) in entries {
        if total <= budget {
            break;
        }
        if path == keep {
            continue;
        }
        if remove_entry(&path) {
            total = total.saturating_sub(len);
        }
    }
    Ok(())
}

/// Write via a sibling temp file, fsync and a rename, so a crash mid-write
/// leaves the previous copy rather than half a JSON document — the stores'
/// own write (21.0: this one renamed an unsynced temp file).
pub fn write_atomic(path: &Path, content: &[u8]) -> std::io::Result<()> {
    crate::store_io::write_atomic(path, content)
}

/// Store `json` (whole, or one `section`) for the entry at `path`.
///
/// Refuses nothing it is not asked to, but writes nothing for an encrypted
/// document (`encrypted`): its OCR text stays in the front end's memory for
/// the session, and anything a build before 43 left on disk for it goes. An
/// entry, all sections together, may not exceed `MAX_FILE_BYTES`.
fn write_entry(
    dir: &Path,
    path: &Path,
    json: &str,
    section: Option<&str>,
    encrypted: bool,
) -> Result<(), String> {
    let _guard = lock_ocr();
    if encrypted {
        remove_entry(path);
        return Ok(());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("Failed to create OCR cache: {e}"))?;
    if let Some(sec) = section {
        // O(1) incremental section write under `<key>.d/` — eliminates O(N²)
        // re-parse and full-file rewrite on every OCR batch (42.0).
        let val: serde_json::Value = serde_json::from_str(json)
            .map_err(|e| format!("Invalid OCR cache section JSON: {e}"))?;
        let wrapped = serde_json::json!({ "section": sec, "value": val });
        let payload = serde_json::to_vec(&wrapped)
            .map_err(|e| format!("Failed to encode OCR cache section: {e}"))?;
        let sdir = section_dir_for(path);
        let sfile = sdir.join(section_file_name(sec));
        // Per document, sections included (43): sections used to grow without
        // any bound but the directory's.
        if entry_size_excluding(path, Some(&sfile)) + payload.len() as u64 > MAX_FILE_BYTES as u64 {
            return Err("OCR cache entry too large".to_string());
        }
        std::fs::create_dir_all(&sdir)
            .map_err(|e| format!("Failed to create OCR cache section dir: {e}"))?;
        write_atomic(&sfile, &payload)
            .map_err(|e| format!("Failed to write OCR cache section: {e}"))?;
    } else {
        let sdir = section_dir_for(path);
        let _ = std::fs::remove_dir_all(&sdir);
        write_atomic(path, json.as_bytes())
            .map_err(|e| format!("Failed to write OCR cache: {e}"))?;
    }
    // Best-effort: a failed prune costs disk, not correctness.
    let _ = prune(dir, MAX_DIR_BYTES, path);
    Ok(())
}

#[tauri::command]
pub async fn ocr_cache_read(app: AppHandle, identity: String) -> Result<Option<String>, String> {
    let path = cache_path(&app, &identity)?;
    let encrypted = crate::doc_check::identity_is_encrypted(&identity);
    tauri::async_runtime::spawn_blocking(move || {
        if encrypted {
            // Nothing is kept for an encrypted document; what an older build
            // left is removed rather than served.
            let _guard = lock_ocr();
            remove_entry(&path);
            return Ok(None);
        }
        read_merged_entry(&path)
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

#[tauri::command]
pub async fn ocr_cache_write(
    app: AppHandle,
    identity: String,
    json: String,
    section: Option<String>,
) -> Result<(), String> {
    if json.len() > MAX_FILE_BYTES {
        return Err("OCR cache entry too large".to_string());
    }
    let path = cache_path(&app, &identity)?;
    let dir = cache_dir(&app)?;
    let encrypted = crate::doc_check::identity_is_encrypted(&identity);
    tauri::async_runtime::spawn_blocking(move || {
        write_entry(&dir, &path, &json, section.as_deref(), encrypted)
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Size of the cache, in bytes and documents — for the settings panel. The
/// bytes include the document index (`doc_index`), which is cleared with it.
#[tauri::command]
pub async fn ocr_cache_stats(app: AppHandle) -> Result<(u64, u64), String> {
    let dir = cache_dir(&app)?;
    let index = crate::doc_index::app_index_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let index_bytes = index
            .as_deref()
            .map_or(0, crate::doc_index::index_dir_bytes);
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return Ok((index_bytes, 0));
        };
        let mut seen = std::collections::HashSet::new();
        let (mut bytes, mut docs) = (index_bytes, 0u64);
        for e in entries.filter_map(Result::ok) {
            let p = e.path();
            let base = if p.is_dir() && p.extension().is_some_and(|x| x == "d") {
                let s = p.to_string_lossy();
                PathBuf::from(s.trim_end_matches(".d"))
            } else if p.is_file() && p.extension().is_some_and(|x| x == "json") {
                p
            } else {
                continue;
            };
            if seen.insert(base.clone()) {
                bytes += entry_size(&base);
                docs += 1;
            }
        }
        Ok((bytes, docs))
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// "Clear the text already read" (Settings): the OCR cache and, since 43, the
/// persistent document index — the full text of every document opened before,
/// which until then could not be cleared at all.
#[tauri::command]
pub async fn ocr_cache_clear(app: AppHandle) -> Result<(), String> {
    let dir = cache_dir(&app)?;
    let index = crate::doc_index::app_index_dir(&app);
    tauri::async_runtime::spawn_blocking(move || {
        {
            let _guard = lock_ocr();
            match std::fs::remove_dir_all(&dir) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("Failed to clear OCR cache: {e}")),
            }
        }
        if let Some(index) = index {
            crate::doc_index::clear_index_dir(&index)
                .map_err(|e| format!("Failed to clear the document index: {e}"))?;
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
    fn identity_becomes_a_plain_file_name() {
        assert_eq!(
            cache_file_name("fnv1a64:00ffAA11bb22cc33:1234").as_deref(),
            Some("fnv1a64-00ffaa11bb22cc33-1234.json")
        );
    }

    #[test]
    fn anything_else_is_refused() {
        for bad in [
            "",
            "fnv1a64:00ff:12",
            "fnv1a64:00ffaa11bb22cc3g:12",
            "fnv1a64:00ffaa11bb22cc33:",
            "fnv1a64:00ffaa11bb22cc33:12:x",
            "fnv1a64:00ffaa11bb22cc33:../x",
            "sha1:00ffaa11bb22cc33:12",
            "../../etc/passwd",
        ] {
            assert_eq!(cache_file_name(bad), None, "{bad}");
        }
    }

    #[test]
    fn prune_drops_the_oldest_but_never_the_newest() {
        let dir = std::env::temp_dir().join(format!("pagewise-ocr-prune-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let names = ["a.json", "b.json", "c.json"];
        for (i, n) in names.iter().enumerate() {
            let p = dir.join(n);
            write_atomic(&p, &[b'x'; 100]).unwrap();
            let t = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000 + i as u64);
            std::fs::File::options()
                .write(true)
                .open(&p)
                .unwrap()
                .set_modified(t)
                .unwrap();
        }
        // The oldest is the one just written: it survives, the next oldest go.
        let keep = dir.join("a.json");
        prune(&dir, 150, &keep).unwrap();
        assert!(keep.exists());
        assert!(!dir.join("b.json").exists());
        assert!(!dir.join("c.json").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pagewise-ocr-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn set_mtime(p: &Path, secs: u64) {
        let t = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(secs);
        std::fs::File::options()
            .write(true)
            .open(p)
            .unwrap()
            .set_modified(t)
            .unwrap();
    }

    /// The OCR text of an unlocked encrypted PDF never reaches the disk, and
    /// what an older build left for it is removed by the next write.
    #[test]
    fn an_encrypted_documents_text_is_not_written_and_old_text_is_removed() {
        let dir = scratch("encrypted");
        let path = dir.join("fnv1a64-00ffaa11bb22cc33-12.json");
        write_entry(&dir, &path, r#"{"1":"old secret"}"#, None, false).unwrap();
        write_entry(&dir, &path, r#""page""#, Some("2"), false).unwrap();
        assert!(path.exists() && section_dir_for(&path).exists());

        write_entry(&dir, &path, r#"{"1":"secret"}"#, None, true).unwrap();
        assert!(!path.exists(), "base file removed");
        assert!(!section_dir_for(&path).exists(), "sections removed");
        write_entry(&dir, &path, r#""secret""#, Some("3"), true).unwrap();
        assert!(
            !path.exists() && !section_dir_for(&path).exists(),
            "a section write stores nothing either"
        );
        assert_eq!(read_merged_entry(&path).unwrap(), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Sections count toward the per-document cap; replacing a section counts
    /// only its new size.
    #[test]
    fn sections_are_capped_per_document() {
        let dir = scratch("cap");
        let path = dir.join("fnv1a64-00ffaa11bb22cc33-12.json");
        let third = format!("\"{}\"", "x".repeat(MAX_FILE_BYTES / 3));
        write_entry(&dir, &path, &third, Some("a"), false).unwrap();
        write_entry(&dir, &path, &third, Some("b"), false).unwrap();
        // Replacing "a" with the same size fits: the old copy is not counted.
        write_entry(&dir, &path, &third, Some("a"), false).unwrap();
        // A fourth third does not.
        let err = write_entry(&dir, &path, &third, Some("c"), false).unwrap_err();
        assert!(err.contains("too large"), "{err}");
        write_entry(&dir, &path, &third, Some("c"), false).unwrap_err();
        assert!(entry_size(&path) <= MAX_FILE_BYTES as u64);
        let merged: serde_json::Value =
            serde_json::from_str(&read_merged_entry(&path).unwrap().unwrap()).unwrap();
        assert!(
            merged.get("a").is_some() && merged.get("b").is_some() && merged.get("c").is_none()
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Set a directory's mtime. Windows opens a directory only with backup
    /// semantics (`FILE_FLAG_BACKUP_SEMANTICS`) and needs the attribute-write
    /// right asked for explicitly; a plain `File::open` is refused there.
    fn set_dir_mtime(dir: &Path, secs: u64) {
        let when = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(secs);
        #[cfg(windows)]
        let file = {
            use std::os::windows::fs::OpenOptionsExt;
            const FILE_WRITE_ATTRIBUTES: u32 = 0x0100;
            const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
            std::fs::OpenOptions::new()
                .access_mode(FILE_WRITE_ATTRIBUTES)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
                .open(dir)
                .unwrap()
        };
        #[cfg(not(windows))]
        let file = std::fs::File::open(dir).unwrap();
        file.set_modified(when).unwrap();
    }

    /// An entry's age is its newest part: a document whose base file is old
    /// but whose sections were just written is not pruned as the oldest.
    #[test]
    fn an_entry_is_as_recent_as_its_newest_section() {
        let dir = scratch("mtime");
        let busy = dir.join("busy.json");
        let idle = dir.join("idle.json");
        write_atomic(&busy, &[b'x'; 100]).unwrap();
        write_atomic(&idle, &[b'x'; 100]).unwrap();
        let sdir = section_dir_for(&busy);
        std::fs::create_dir_all(&sdir).unwrap();
        let section = sdir.join(section_file_name("7"));
        write_atomic(&section, &[b'y'; 100]).unwrap();
        set_mtime(&busy, 1_000);
        set_mtime(&idle, 2_000);
        set_dir_mtime(&sdir, 1_000);
        set_mtime(&section, 3_000);
        assert_eq!(
            entry_mtime(&busy),
            SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(3_000)
        );

        let keep = dir.join("new.json");
        write_atomic(&keep, b"{}").unwrap();
        set_mtime(&keep, 4_000);
        prune(&dir, 250, &keep).unwrap();
        assert!(!idle.exists(), "the idle document goes first");
        assert!(busy.exists() && section.exists(), "the busy one stays");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Reads take the cache lock: while a write holds it, a read waits rather
    /// than merging a half-replaced entry.
    #[test]
    fn a_read_waits_for_a_write_in_progress() {
        let dir = scratch("lock");
        let path = dir.join("doc.json");
        write_atomic(&path, br#"{"1":"a"}"#).unwrap();
        let guard = lock_ocr();
        let reader = {
            let path = path.clone();
            std::thread::spawn(move || read_merged_entry(&path))
        };
        std::thread::sleep(std::time::Duration::from_millis(150));
        assert!(!reader.is_finished(), "the read waits for the lock");
        write_atomic(&path, br#"{"1":"b"}"#).unwrap();
        drop(guard);
        assert_eq!(
            reader.join().unwrap().unwrap().as_deref(),
            Some(r#"{"1":"b"}"#)
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
