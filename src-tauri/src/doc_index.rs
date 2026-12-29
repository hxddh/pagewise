//! Persistent, gzip-compressed document index (42.0).
//!
//! Uses only crates already locked in `Cargo.lock` (`flate2`, `serde_json`,
//! `fs_atomic`):
//! - Reopening a previously parsed PDF whose `(mtime, size)` stamp has not
//!   changed skips all 5–7 `lopdf` parses and loads in <10 ms.
//!
//! Since 43: snapshots are owner-only, never hold an encrypted document's text,
//! are cleared with "clear the text already read", are least recently *used*
//! first, and carry the app and extractor versions. Since 49 each is read for
//! its own document only: the search across them is gone.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::inspect::DocumentModel;

/// Bumped in 43: snapshots now carry the app and extractor versions, and every
/// snapshot written before could hold text of an encrypted PDF (the save raced
/// a close) with world-readable permissions — they are all dropped on read.
const SCHEMA_VERSION: u32 = 2;
/// A snapshot is what one build's extractor made of a file: text cleanup,
/// outline synthesis and hidden-text flags change between releases, and a
/// stamp match alone would keep serving the old answer forever.
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
/// The extractor that produced the model. Cargo exposes no dependency
/// versions to the crate, so this is kept by hand; a test checks it against
/// `Cargo.lock` so a bump cannot forget it.
pub const EXTRACTOR_VERSION: &str = "pdf-inspector 1.27.2";
const MAX_INDEX_DIR_BYTES: u64 = 128 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
static INDEX_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Everything in a snapshot but the model, read first so a stale snapshot is
/// recognised without building its model.
#[derive(Debug, Deserialize)]
struct PersistedHeader {
    version: u32,
    #[serde(default)]
    app_version: String,
    #[serde(default)]
    extractor: String,
    path: String,
    stamp: String,
}

impl PersistedHeader {
    fn is_current(&self) -> bool {
        self.version == SCHEMA_VERSION
            && self.app_version == APP_VERSION
            && self.extractor == EXTRACTOR_VERSION
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct PersistedDoc {
    version: u32,
    app_version: String,
    extractor: String,
    path: String,
    stamp: String,
    model: DocumentModel,
}

fn lock_index() -> std::sync::MutexGuard<'static, ()> {
    INDEX_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

fn index_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("doc-index"))
        .map_err(|e| format!("No app data dir: {e}"))
}

fn entry_path(dir: &Path, path_key: &str) -> PathBuf {
    dir.join(format!("doc-{:016x}.json.gz", fnv1a64(path_key.as_bytes())))
}

/// Create the index directory readable by its owner only: the snapshots are
/// the full text of the reader's documents.
fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Decompress a snapshot file into JSON bytes, bounded.
fn read_snapshot_json(file_path: &Path) -> Option<Vec<u8>> {
    let raw = std::fs::read(file_path).ok()?;
    let mut decoder = GzDecoder::new(&raw[..]);
    let mut json = Vec::new();
    decoder
        .by_ref()
        .take((MAX_SNAPSHOT_BYTES + 1) as u64)
        .read_to_end(&mut json)
        .ok()?;
    (json.len() <= MAX_SNAPSHOT_BYTES).then_some(json)
}

/// Mark a snapshot as just used, so pruning is least recently *used*
/// rather than least recently written.
fn touch(file_path: &Path) {
    if let Ok(f) = std::fs::File::options().write(true).open(file_path) {
        let _ = f.set_modified(SystemTime::now());
    }
}

fn mtime_nanos(meta: &std::fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos())
}

/// Read a cached `DocumentModel` when `(path, stamp)` matches on disk.
///
/// Never serves a snapshot for a document unlocked with a session password,
/// nor for a file whose bytes declare PDF encryption (whatever the session
/// state says). A snapshot from another schema, app or extractor version is a
/// miss and is deleted. A hit refreshes the snapshot's modification time.
pub fn load_cached_model(
    dir: &Path,
    path_key: &str,
    expected_stamp: &str,
) -> Option<DocumentModel> {
    let path = Path::new(path_key);
    if crate::doc_check::has_unlocked_session(path) || crate::doc_check::is_encrypted_file(path) {
        return None;
    }
    let file_path = entry_path(dir, path_key);
    let json = read_snapshot_json(&file_path)?;
    let header: PersistedHeader = serde_json::from_slice(&json).ok()?;
    if !header.is_current() {
        let _guard = lock_index();
        let _ = std::fs::remove_file(&file_path);
        return None;
    }
    if header.path != path_key || header.stamp != expected_stamp {
        return None;
    }
    let persisted: PersistedDoc = serde_json::from_slice(&json).ok()?;
    touch(&file_path);
    Some(persisted.model)
}

/// Remove any persisted snapshot for `path_key` (e.g., when a PDF is unlocked
/// with a session password so unencrypted text cannot linger on disk).
pub fn remove_cached_model(dir: &Path, path_key: &str) {
    let _guard = lock_index();
    let dest = entry_path(dir, path_key);
    let _ = std::fs::remove_file(dest);
}

/// Persist a parsed `DocumentModel` compressed atomically (owner-only), pruning
/// least recently used entries above `MAX_INDEX_DIR_BYTES`.
///
/// Never persists a model of an encrypted document: not when the caller saw it
/// unlocked before the parse (`was_unlocked`), not when it is unlocked now, and
/// not when the file's own bytes declare encryption — a close that clears the
/// session between the parse and this call must not let the decrypted text
/// through. Any snapshot already there for the path is removed instead.
pub fn save_cached_model(
    dir: &Path,
    path_key: &str,
    stamp: &str,
    model: &DocumentModel,
    was_unlocked: bool,
) {
    let path = Path::new(path_key);
    if was_unlocked
        || crate::doc_check::has_unlocked_session(path)
        || crate::doc_check::is_encrypted_file(path)
    {
        remove_cached_model(dir, path_key);
        return;
    }
    let persisted = PersistedDoc {
        version: SCHEMA_VERSION,
        app_version: APP_VERSION.to_string(),
        extractor: EXTRACTOR_VERSION.to_string(),
        path: path_key.to_string(),
        stamp: stamp.to_string(),
        model: model.clone(),
    };
    let Ok(json) = serde_json::to_vec(&persisted) else {
        return;
    };
    if json.len() > MAX_SNAPSHOT_BYTES {
        return;
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    if encoder.write_all(&json).is_err() {
        return;
    }
    let Ok(gz) = encoder.finish() else {
        return;
    };
    let _guard = lock_index();
    if ensure_private_dir(dir).is_err() {
        return;
    }
    // Checked again under the lock: an unlock may have run meanwhile.
    if crate::doc_check::has_unlocked_session(path) {
        return;
    }
    let dest = entry_path(dir, path_key);
    let _ = crate::fs_atomic::write_atomic_bytes(&dest, &gz, &TMP_SEQ, 3u64 << 40, true);
    let _ = prune_dir(dir, MAX_INDEX_DIR_BYTES, &dest);
}

/// Delete every snapshot: part of "clear the text already read" in Settings.
pub fn clear_index_dir(dir: &Path) -> std::io::Result<()> {
    let _guard = lock_index();
    match std::fs::remove_dir_all(dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// Bytes the snapshots take on disk, for the settings panel.
pub fn index_dir_bytes(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(Result::ok)
                .filter_map(|e| e.metadata().ok())
                .filter(std::fs::Metadata::is_file)
                .map(|m| m.len())
                .sum()
        })
        .unwrap_or(0)
}

fn prune_dir(dir: &Path, budget: u64, keep: &Path) -> std::io::Result<()> {
    let mut files: Vec<(u128, u64, PathBuf)> = std::fs::read_dir(dir)?
        .filter_map(Result::ok)
        .filter_map(|e| {
            let path = e.path();
            let name = path.file_name()?.to_str()?;
            if !name.ends_with(".json.gz") {
                return None;
            }
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            Some((mtime_nanos(&meta), meta.len(), path))
        })
        .collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    files.sort_by_key(|f| f.0);
    for (_, len, path) in files {
        if total <= budget {
            break;
        }
        if path == keep {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
        }
    }
    Ok(())
}

pub fn app_index_dir(app: &AppHandle) -> Option<PathBuf> {
    index_dir(app).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inspect::{Heading, Page};
    use std::time::Duration;

    fn sample_model(title: &str, pages: Vec<(&str, u32)>) -> DocumentModel {
        DocumentModel {
            page_count: pages.len() as u32,
            title: Some(title.to_string()),
            outline: vec![Heading {
                title: "Indemnification".to_string(),
                level: 1,
                page: 2,
            }],
            structure_outline: Vec::new(),
            pages: pages
                .into_iter()
                .map(|(text, page)| Page {
                    page,
                    text: text.to_string(),
                    needs_vision: false,
                    has_table: false,
                    hidden_text_chars: 0,
                    viewer_text: false,
                })
                .collect(),
            links: Vec::new(),
            figures: Vec::new(),
        }
    }

    fn test_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("pagewise-doc-index-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A real, unencrypted file to stand for a document, with its stamp.
    fn plain_pdf(dir: &Path, name: &str) -> (String, String) {
        let p = dir.join(name);
        std::fs::write(
            &p,
            b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n",
        )
        .unwrap();
        let canon = std::fs::canonicalize(&p).unwrap();
        let stamp = crate::doc_check::stamp_of_meta(&std::fs::metadata(&canon).unwrap()).unwrap();
        (canon.to_str().unwrap().to_string(), stamp)
    }

    #[test]
    fn a_snapshot_round_trips_and_a_stale_stamp_misses() {
        let dir = test_dir("roundtrip");
        let idx = dir.join("idx");
        let (doc, stamp) = plain_pdf(&dir, "msa.pdf");
        let model = sample_model(
            "Master Services Agreement",
            vec![
                ("Effective Date: January 1, 2026.", 1),
                (
                    "Section 8 Indemnification: Seller shall indemnify Buyer up to $500,000.",
                    2,
                ),
            ],
        );
        save_cached_model(&idx, &doc, &stamp, &model, false);
        let loaded = load_cached_model(&idx, &doc, &stamp).expect("cached hit");
        assert_eq!(loaded.page_count, 2);
        assert!(
            load_cached_model(&idx, &doc, "99999:100").is_none(),
            "stale stamp must miss"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn excludes_session_unlocked_pdfs_from_persistence() {
        let dir = test_dir("unlocked");
        let idx = dir.join("idx");
        let (secret, stamp) = plain_pdf(&dir, "secret-board-pack.pdf");
        let model = sample_model(
            "Confidential Board Pack",
            vec![("Top-secret acquisition price is $99,000,000.", 1)],
        );
        save_cached_model(&idx, &secret, &stamp, &model, false);
        crate::doc_check::set_session_password(Path::new(&secret), "secret".to_string());
        assert!(load_cached_model(&idx, &secret, &stamp).is_none());

        // Saving while unlocked purges rather than persists.
        save_cached_model(&idx, &secret, &stamp, &model, false);
        crate::doc_check::remove_session_password(Path::new(&secret));
        assert!(load_cached_model(&idx, &secret, &stamp).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The v42 race: the parse ran unlocked, the document was closed (session
    /// cleared) before the save. The save must still refuse, because the caller
    /// saw it unlocked and because the file itself declares encryption.
    #[test]
    fn a_save_after_close_never_persists_an_encrypted_document() {
        let dir = test_dir("race");
        let idx = dir.join("idx");
        let model = sample_model("Secret", vec![("decrypted words", 1)]);
        let (plain, stamp) = plain_pdf(&dir, "plain.pdf");
        // Unlocked before the parse, closed since: nothing is written.
        save_cached_model(&idx, &plain, &stamp, &model, true);
        assert!(!entry_path(&idx, &plain).exists());

        // The bytes say encrypted, whatever the session state says.
        let enc = dir.join("enc.pdf");
        std::fs::copy(fixture("encrypted.pdf"), &enc).unwrap();
        let enc = std::fs::canonicalize(&enc).unwrap();
        let enc_key = enc.to_str().unwrap();
        let enc_stamp = crate::doc_check::stamp_of_meta(&std::fs::metadata(&enc).unwrap()).unwrap();
        save_cached_model(&idx, enc_key, &enc_stamp, &model, false);
        assert!(!entry_path(&idx, enc_key).exists());
        // Even a snapshot planted by an older build is never served for it.
        plant(&idx, enc_key, &enc_stamp, &model);
        assert!(load_cached_model(&idx, enc_key, &enc_stamp).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name)
    }

    /// Write a current-version snapshot directly, bypassing every check.
    fn plant(idx: &Path, path: &str, stamp: &str, model: &DocumentModel) {
        std::fs::create_dir_all(idx).unwrap();
        let doc = PersistedDoc {
            version: SCHEMA_VERSION,
            app_version: APP_VERSION.into(),
            extractor: EXTRACTOR_VERSION.into(),
            path: path.into(),
            stamp: stamp.into(),
            model: model.clone(),
        };
        let mut enc = GzEncoder::new(Vec::new(), Compression::fast());
        enc.write_all(&serde_json::to_vec(&doc).unwrap()).unwrap();
        std::fs::write(entry_path(idx, path), enc.finish().unwrap()).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn snapshots_are_owner_only_and_cleared_with_the_ocr_text() {
        use std::os::unix::fs::PermissionsExt;
        let dir = test_dir("private");
        let idx = dir.join("idx");
        let (doc, stamp) = plain_pdf(&dir, "a.pdf");
        save_cached_model(
            &idx,
            &doc,
            &stamp,
            &sample_model("A", vec![("alpha", 1)]),
            false,
        );
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&idx), 0o700);
        assert_eq!(mode(&entry_path(&idx, &doc)), 0o600);
        assert!(index_dir_bytes(&idx) > 0);
        clear_index_dir(&idx).unwrap();
        assert!(!idx.exists());
        clear_index_dir(&idx).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_cache_hit_makes_a_snapshot_most_recently_used() {
        let dir = test_dir("lru");
        let idx = dir.join("idx");
        let (a, sa) = plain_pdf(&dir, "a.pdf");
        let (b, sb) = plain_pdf(&dir, "b.pdf");
        save_cached_model(&idx, &a, &sa, &sample_model("A", vec![("alpha", 1)]), false);
        save_cached_model(&idx, &b, &sb, &sample_model("B", vec![("beta", 1)]), false);
        let old = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000);
        for p in [entry_path(&idx, &a), entry_path(&idx, &b)] {
            std::fs::File::options()
                .write(true)
                .open(&p)
                .unwrap()
                .set_modified(old)
                .unwrap();
        }
        std::fs::File::options()
            .write(true)
            .open(entry_path(&idx, &b))
            .unwrap()
            .set_modified(old + Duration::from_secs(10))
            .unwrap();
        // `a` was written first and is older; using it makes it the newest.
        assert!(load_cached_model(&idx, &a, &sa).is_some());
        // A budget one byte short of both snapshots evicts exactly one. (Sizing it
        // from `b` alone flaked: the two compressed files can differ by a byte or
        // two, since each header carries its own path and stamp.)
        let size_a = std::fs::metadata(entry_path(&idx, &a)).unwrap().len();
        let size_b = std::fs::metadata(entry_path(&idx, &b)).unwrap().len();
        prune_dir(&idx, size_a + size_b - 1, &PathBuf::new()).unwrap();
        assert!(
            entry_path(&idx, &a).exists(),
            "the recently used snapshot survives"
        );
        assert!(
            !entry_path(&idx, &b).exists(),
            "the least recently used goes"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshots_from_another_version_miss_and_are_deleted() {
        let dir = test_dir("version");
        let idx = dir.join("idx");
        let (doc, stamp) = plain_pdf(&dir, "a.pdf");
        std::fs::create_dir_all(&idx).unwrap();
        let old = serde_json::json!({
            "version": 1, "path": doc, "stamp": stamp,
            "model": sample_model("A", vec![("alpha", 1)]),
        });
        let mut enc = GzEncoder::new(Vec::new(), Compression::fast());
        enc.write_all(old.to_string().as_bytes()).unwrap();
        std::fs::write(entry_path(&idx, &doc), enc.finish().unwrap()).unwrap();
        assert!(load_cached_model(&idx, &doc, &stamp).is_none());
        assert!(!entry_path(&idx, &doc).exists());

        // Same schema, another app version: also a miss.
        plant(&idx, &doc, &stamp, &sample_model("A", vec![("alpha", 1)]));
        let raw = read_snapshot_json(&entry_path(&idx, &doc)).unwrap();
        let mut v: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        v["app_version"] = "0.0.1".into();
        let mut enc = GzEncoder::new(Vec::new(), Compression::fast());
        enc.write_all(v.to_string().as_bytes()).unwrap();
        std::fs::write(entry_path(&idx, &doc), enc.finish().unwrap()).unwrap();
        assert!(load_cached_model(&idx, &doc, &stamp).is_none());
        assert!(!entry_path(&idx, &doc).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_extractor_version_matches_cargo_lock() {
        let lock =
            std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.lock"))
                .unwrap()
                // A Windows checkout may carry CRLF line endings.
                .replace("\r\n", "\n");
        let at = lock
            .find("name = \"pdf-inspector\"\nversion = \"")
            .expect("pdf-inspector in Cargo.lock");
        let rest = &lock[at + "name = \"pdf-inspector\"\nversion = \"".len()..];
        let version = &rest[..rest.find('"').unwrap()];
        assert_eq!(EXTRACTOR_VERSION, format!("pdf-inspector {version}"));
    }
}
