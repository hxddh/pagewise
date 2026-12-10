//! Persistent, gzip-compressed document index & cross-library search (42.0).
//!
//! Uses only crates already locked in `Cargo.lock` (`flate2`, `serde_json`,
//! `fs_atomic`):
//! - Reopening a previously parsed PDF whose `(mtime, size)` stamp has not
//!   changed skips all 5–7 `lopdf` parses and loads in <10 ms.
//! - Stores a compact cross-library text summary so the Library drawer can
//!   search across all previously opened documents locally without reopening
//!   each PDF.
//!
//! Since 43: snapshots are owner-only, never hold an encrypted document's text,
//! are cleared with "clear the text already read", are least recently *used*
//! first, carry the app and extractor versions, and the library search only
//! shows documents that are still there, unchanged and granted.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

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
/// At most this many snapshots, most recently used first, are scanned by one
/// library search — and never for longer than `SEARCH_BUDGET`. The directory
/// is capped at 128 MiB, which is a few hundred typical documents.
const MAX_SEARCH_DOCS: usize = 512;
const SEARCH_BUDGET: Duration = Duration::from_millis(1500);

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySearchHit {
    pub path: String,
    pub title: String,
    pub page: u32,
    pub snippet: String,
    pub score: f64,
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

/// Mark a snapshot as just used, so pruning and the search window are least
/// recently *used* rather than least recently written.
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

/// Scripts matched as character bigrams (or the character alone) rather than
/// as space-separated words: Han, kana and Hangul.
fn is_cjk(ch: char) -> bool {
    matches!(ch,
        '\u{3040}'..='\u{30ff}'   // Hiragana, Katakana
        | '\u{31f0}'..='\u{31ff}' // Katakana phonetic extensions
        | '\u{3400}'..='\u{4dbf}' // CJK Extension A
        | '\u{4e00}'..='\u{9fff}' // CJK Unified Ideographs
        | '\u{f900}'..='\u{faff}' // CJK Compatibility Ideographs
        | '\u{ff66}'..='\u{ff9f}' // Halfwidth Katakana
        | '\u{1100}'..='\u{11ff}' // Hangul Jamo
        | '\u{3130}'..='\u{318f}' // Hangul Compatibility Jamo
        | '\u{ac00}'..='\u{d7af}' // Hangul Syllables
        | '\u{20000}'..='\u{2ebef}' // CJK Extensions B–F
    )
}

/// Tokenize a query into lowercase words (any script's letters and digits, two
/// characters or more) and CJK/kana/Hangul bigrams (or the single character)
/// for cross-library scoring.
fn query_terms(query: &str) -> Vec<String> {
    let lower = query.trim().to_lowercase();
    let mut terms: Vec<String> = Vec::new();
    let mut word = String::new();
    let mut cjk: Vec<char> = Vec::new();
    let flush_word = |buf: &mut String, out: &mut Vec<String>| {
        if buf.chars().count() >= 2 {
            out.push(std::mem::take(buf));
        } else {
            buf.clear();
        }
    };
    let flush_cjk = |buf: &mut Vec<char>, out: &mut Vec<String>| {
        if buf.len() == 1 {
            out.push(buf[0].to_string());
        } else if buf.len() >= 2 {
            for w in buf.windows(2) {
                out.push(w.iter().collect());
            }
        }
        buf.clear();
    };
    for ch in lower.chars() {
        if is_cjk(ch) {
            flush_word(&mut word, &mut terms);
            cjk.push(ch);
        } else if ch.is_alphanumeric() {
            flush_cjk(&mut cjk, &mut terms);
            word.push(ch);
        } else {
            flush_word(&mut word, &mut terms);
            flush_cjk(&mut cjk, &mut terms);
        }
    }
    flush_word(&mut word, &mut terms);
    flush_cjk(&mut cjk, &mut terms);
    terms.sort();
    terms.dedup();
    terms
}

/// Lowercase `text` and remember, for every byte of the lowercase string, the
/// byte offset in `text` of the character it came from. Lowercasing can change
/// a character's length (`İ` → `i̇`, the Kelvin sign → `k`), so offsets found in
/// the lowercase text are not offsets in the original.
fn lowercase_with_map(text: &str) -> (String, Vec<usize>) {
    let mut lower = String::with_capacity(text.len());
    let mut map = Vec::with_capacity(text.len() + 1);
    for (offset, ch) in text.char_indices() {
        for lc in ch.to_lowercase() {
            let before = lower.len();
            lower.push(lc);
            map.extend(std::iter::repeat_n(offset, lower.len() - before));
        }
    }
    map.push(text.len());
    (lower, map)
}

/// About this many characters of context before and after a match.
const SNIPPET_BEFORE_CHARS: usize = 48;
const SNIPPET_AFTER_CHARS: usize = 96;

fn snippet_around(text: &str, needle: &str) -> String {
    let (lower, map) = lowercase_with_map(text);
    let (start_byte, end_byte) = match lower.find(needle) {
        // The match ends where the next original character begins.
        Some(pos) => {
            let last = pos + needle.len();
            let end = if last >= lower.len() {
                text.len()
            } else {
                // Round up to the start of the next original character.
                let orig = map[last];
                if last > 0 && map[last - 1] == orig {
                    text[orig..]
                        .chars()
                        .next()
                        .map_or(text.len(), |c| orig + c.len_utf8())
                } else {
                    orig
                }
            };
            (map[pos], end)
        }
        None => (0, 0),
    };
    // Widen by characters, not bytes, so a window never splits one.
    let start = text[..start_byte]
        .char_indices()
        .rev()
        .nth(SNIPPET_BEFORE_CHARS.saturating_sub(1))
        .map_or(0, |(i, _)| i);
    let end = text[end_byte..]
        .char_indices()
        .nth(SNIPPET_AFTER_CHARS)
        .map_or(text.len(), |(i, _)| end_byte + i);
    let raw = text[start..end]
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let prefix = if start > 0 { "…" } else { "" };
    let suffix = if end < text.len() { "…" } else { "" };
    format!("{prefix}{raw}{suffix}")
}

/// Search across all indexed documents in `dir` without opening PDFs.
///
/// `visible(path, stamp)` decides whether a snapshot may be shown at all: the
/// command passes a check that the file is still there, unchanged since the
/// snapshot, and readable under the current grants — a deleted, moved,
/// rewritten or no-longer-granted document never contributes a snippet.
pub fn search_library_dir(
    dir: &Path,
    query: &str,
    limit: usize,
    visible: &dyn Fn(&str, &str) -> bool,
) -> Vec<LibrarySearchHit> {
    let trimmed = query.trim();
    if trimmed.is_empty() || limit == 0 {
        return Vec::new();
    }
    let started = Instant::now();
    let exact_lower = trimmed.to_lowercase();
    let terms = query_terms(trimmed);
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<(u128, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let p = e.path();
            if !p.file_name()?.to_str()?.ends_with(".json.gz") {
                return None;
            }
            Some((mtime_nanos(&e.metadata().ok()?), p))
        })
        .collect();
    // Most recently used first (a cache hit refreshes the time).
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    files.truncate(MAX_SEARCH_DOCS);

    let mut hits: Vec<LibrarySearchHit> = Vec::new();
    for (_, file_path) in files {
        if started.elapsed() > SEARCH_BUDGET {
            break;
        }
        let Some(json) = read_snapshot_json(&file_path) else {
            continue;
        };
        let Ok(header) = serde_json::from_slice::<PersistedHeader>(&json) else {
            continue;
        };
        if !header.is_current() {
            let _guard = lock_index();
            let _ = std::fs::remove_file(&file_path);
            continue;
        }
        if crate::doc_check::has_unlocked_session(Path::new(&header.path))
            || !visible(&header.path, &header.stamp)
        {
            continue;
        }
        let Ok(doc) = serde_json::from_slice::<PersistedDoc>(&json) else {
            continue;
        };
        let title = doc
            .model
            .title
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| {
                Path::new(&doc.path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&doc.path)
                    .to_string()
            });
        let mut best_for_doc: Vec<LibrarySearchHit> = Vec::new();
        for page in &doc.model.pages {
            if page.text.trim().is_empty() {
                continue;
            }
            let lower = page.text.to_lowercase();
            let mut score = 0.0f64;
            let mut matched_needle: Option<&str> = None;
            if lower.contains(&exact_lower) {
                score += 6.0;
                matched_needle = Some(&exact_lower);
            }
            let mut term_hits = 0usize;
            for t in &terms {
                if lower.contains(t.as_str()) {
                    term_hits += 1;
                    if matched_needle.is_none() {
                        matched_needle = Some(t.as_str());
                    }
                }
            }
            if term_hits > 0 {
                let coverage = term_hits as f64 / terms.len().max(1) as f64;
                score += coverage * 4.0 + (term_hits as f64).min(6.0) * 0.4;
            }
            // Boost when an outline heading on this page matches.
            if doc
                .model
                .outline
                .iter()
                .any(|h| h.page == page.page && h.title.to_lowercase().contains(&exact_lower))
            {
                score += 3.0;
            }
            if score >= 2.0 {
                best_for_doc.push(LibrarySearchHit {
                    path: doc.path.clone(),
                    title: title.clone(),
                    page: page.page,
                    snippet: snippet_around(&page.text, matched_needle.unwrap_or(&exact_lower)),
                    score,
                });
            }
        }
        best_for_doc.sort_by(|a, b| {
            b.score
                .total_cmp(&a.score)
                .then_with(|| a.page.cmp(&b.page))
        });
        hits.extend(best_for_doc.into_iter().take(3));
    }
    hits.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.page.cmp(&b.page))
    });
    hits.truncate(limit);
    hits
}

pub fn app_index_dir(app: &AppHandle) -> Option<PathBuf> {
    index_dir(app).ok()
}

/// Whether a snapshot of `path` taken at `stamp` may be shown now: the file is
/// still at that canonical path, unchanged since, and granted.
fn snapshot_visible(can_read: impl Fn(&Path) -> bool, path: &str, stamp: &str) -> bool {
    let stored = Path::new(path);
    let Ok(canon) = std::fs::canonicalize(stored) else {
        return false;
    };
    if canon != stored {
        return false;
    }
    let current = std::fs::metadata(&canon)
        .ok()
        .and_then(|m| crate::doc_check::stamp_of_meta(&m).ok());
    current.as_deref() == Some(stamp) && can_read(&canon)
}

#[tauri::command]
pub async fn library_search_cmd(
    app: AppHandle,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<LibrarySearchHit>, String> {
    let dir = index_dir(&app)?;
    let max_hits = limit.unwrap_or(24).clamp(1, 60);
    tauri::async_runtime::spawn_blocking(move || {
        let allowed = app.state::<crate::grants::AllowedPaths>();
        let can_read = |p: &Path| allowed.can_read(p).unwrap_or(false);
        let visible = |path: &str, stamp: &str| snapshot_visible(can_read, path, stamp);
        search_library_dir(&dir, &query, max_hits, &visible)
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inspect::{Heading, Page};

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

    fn everything(_: &str, _: &str) -> bool {
        true
    }

    #[test]
    fn roundtrip_and_cross_library_search() {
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

        let hits = search_library_dir(&idx, "Indemnification", 10, &everything);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].page, 2);
        assert_eq!(hits[0].title, "Master Services Agreement");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn excludes_session_unlocked_pdfs_from_persistence_and_search() {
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
        assert!(search_library_dir(&idx, "acquisition", 10, &everything).is_empty());

        // Saving while unlocked purges rather than persists.
        save_cached_model(&idx, &secret, &stamp, &model, false);
        crate::doc_check::remove_session_password(Path::new(&secret));
        assert!(load_cached_model(&idx, &secret, &stamp).is_none());
        assert!(search_library_dir(&idx, "acquisition", 10, &everything).is_empty());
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
        assert!(search_library_dir(&idx, "alpha", 10, &everything).is_empty());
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

    #[test]
    fn library_search_hides_deleted_changed_and_ungranted_documents() {
        let dir = test_dir("visible");
        let idx = dir.join("idx");
        let (kept, sk) = plain_pdf(&dir, "kept.pdf");
        let (gone, sg) = plain_pdf(&dir, "gone.pdf");
        let (changed, sc) = plain_pdf(&dir, "changed.pdf");
        let (ungranted, su) = plain_pdf(&dir, "ungranted.pdf");
        for (p, s) in [
            (&kept, &sk),
            (&gone, &sg),
            (&changed, &sc),
            (&ungranted, &su),
        ] {
            save_cached_model(
                &idx,
                p,
                s,
                &sample_model("Doc", vec![("the zebra clause", 1)]),
                false,
            );
        }
        std::fs::remove_file(&gone).unwrap();
        std::fs::write(&changed, b"%PDF-1.4\n% rewritten and longer\n%%EOF\n").unwrap();
        let ungranted_c = ungranted.clone();
        let visible = move |path: &str, stamp: &str| {
            snapshot_visible(|p: &Path| p != Path::new(&ungranted_c), path, stamp)
        };
        let hits = search_library_dir(&idx, "zebra", 10, &visible);
        let paths: Vec<&str> = hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(paths, vec![kept.as_str()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn snippets_stay_aligned_when_lowercasing_changes_lengths() {
        // `İ` lowercases to two characters (3 bytes) and the Kelvin sign to `k`
        // (1 byte from 3): byte offsets from the lowercase text drift.
        let text = format!(
            "{}İİİ \u{212a}elvin target word here and more",
            "İ".repeat(30)
        );
        let s = snippet_around(&text, "target");
        assert!(s.contains("target word"), "{s}");
        let s = snippet_around("\u{212a}\u{212a}\u{212a} TARGET", "target");
        assert!(s.ends_with("TARGET"), "{s}");
        // Never panics on a needle at the very end or start.
        assert_eq!(snippet_around("İ", "i̇"), "İ");
    }

    #[test]
    fn query_terms_tokenise_every_script() {
        let t = query_terms("Größe café 東京都 ひらがな 한국어");
        for want in ["größe", "café", "東京", "京都", "ひら", "한국", "국어"] {
            assert!(t.iter().any(|x| x == want), "{want} in {t:?}");
        }
        assert_eq!(query_terms("Ελληνικά"), vec!["ελληνικά".to_string()]);
        assert!(query_terms("a").is_empty());
    }
}
