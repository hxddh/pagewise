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

fn entry_size(path: &Path) -> u64 {
    let mut size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let sdir = section_dir_for(path);
    if let Ok(rd) = std::fs::read_dir(&sdir) {
        for e in rd.filter_map(Result::ok) {
            if let Ok(m) = e.metadata() {
                if m.is_file() {
                    size += m.len();
                }
            }
        }
    }
    size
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

fn read_merged_entry(path: &Path) -> Result<Option<String>, String> {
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

/// Delete the least recently written files until the directory fits `budget`.
/// `keep` is never deleted: it is the file just written.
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
        let mtime = e
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let len = entry_size(&base);
        entries.push((mtime, len, base));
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

#[tauri::command]
pub async fn ocr_cache_read(app: AppHandle, identity: String) -> Result<Option<String>, String> {
    let path = cache_path(&app, &identity)?;
    tauri::async_runtime::spawn_blocking(move || read_merged_entry(&path))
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
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_ocr();
        std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create OCR cache: {e}"))?;
        if let Some(sec) = section {
            // O(1) incremental section write under `<key>.d/` — eliminates O(N²)
            // re-parse and full-file rewrite on every OCR batch (42.0).
            let val: serde_json::Value =
                serde_json::from_str(&json).map_err(|e| format!("Invalid OCR cache section JSON: {e}"))?;
            let wrapped = serde_json::json!({ "section": sec, "value": val });
            let payload = serde_json::to_vec(&wrapped)
                .map_err(|e| format!("Failed to encode OCR cache section: {e}"))?;
            let sdir = section_dir_for(&path);
            std::fs::create_dir_all(&sdir)
                .map_err(|e| format!("Failed to create OCR cache section dir: {e}"))?;
            let sfile = sdir.join(section_file_name(&sec));
            write_atomic(&sfile, &payload)
                .map_err(|e| format!("Failed to write OCR cache section: {e}"))?;
        } else {
            let sdir = section_dir_for(&path);
            let _ = std::fs::remove_dir_all(&sdir);
            write_atomic(&path, json.as_bytes())
                .map_err(|e| format!("Failed to write OCR cache: {e}"))?;
        }
        // Best-effort: a failed prune costs disk, not correctness.
        let _ = prune(&dir, MAX_DIR_BYTES, &path);
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))?
}

/// Size of the cache, in bytes and documents — for the settings panel.
#[tauri::command]
pub async fn ocr_cache_stats(app: AppHandle) -> Result<(u64, u64), String> {
    let dir = cache_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return Ok((0, 0));
        };
        let mut seen = std::collections::HashSet::new();
        let (mut bytes, mut docs) = (0u64, 0u64);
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

#[tauri::command]
pub async fn ocr_cache_clear(app: AppHandle) -> Result<(), String> {
    let dir = cache_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_ocr();
        match std::fs::remove_dir_all(&dir) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("Failed to clear OCR cache: {e}")),
        }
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
}
