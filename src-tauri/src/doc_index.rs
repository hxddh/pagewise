//! Persistent, gzip-compressed document index & cross-library search (42.0).
//!
//! Uses only crates already locked in `Cargo.lock` (`flate2`, `serde_json`,
//! `fs_atomic`):
//! - Reopening a previously parsed PDF whose `(mtime, size)` stamp has not
//!   changed skips all 5–7 `lopdf` parses and loads in <10 ms.
//! - Stores a compact cross-library text summary so the Library drawer can
//!   search across all previously opened documents locally without reopening
//!   each PDF.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;
use std::sync::{LazyLock, Mutex};
use std::time::UNIX_EPOCH;

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::inspect::DocumentModel;

const SCHEMA_VERSION: u32 = 1;
const MAX_INDEX_DIR_BYTES: u64 = 128 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
const MAX_SEARCH_DOCS: usize = 64;

static INDEX_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Serialize, Deserialize)]
struct PersistedDoc {
    version: u32,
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

/// Read a cached `DocumentModel` when `(path, stamp)` matches on disk.
/// Never reads persistent snapshots for session-unlocked encrypted PDFs.
pub fn load_cached_model(dir: &Path, path_key: &str, expected_stamp: &str) -> Option<DocumentModel> {
    if crate::doc_check::has_unlocked_session(Path::new(path_key)) {
        return None;
    }
    let file_path = entry_path(dir, path_key);
    let raw = std::fs::read(&file_path).ok()?;
    let mut decoder = GzDecoder::new(&raw[..]);
    let mut json = Vec::new();
    decoder
        .by_ref()
        .take((MAX_SNAPSHOT_BYTES + 1) as u64)
        .read_to_end(&mut json)
        .ok()?;
    if json.len() > MAX_SNAPSHOT_BYTES {
        return None;
    }
    let persisted: PersistedDoc = serde_json::from_slice(&json).ok()?;
    if persisted.version != SCHEMA_VERSION
        || persisted.path != path_key
        || persisted.stamp != expected_stamp
    {
        return None;
    }
    Some(persisted.model)
}

/// Remove any persisted snapshot for `path_key` (e.g., when a PDF is unlocked
/// with a session password so unencrypted text cannot linger on disk).
pub fn remove_cached_model(dir: &Path, path_key: &str) {
    let _guard = lock_index();
    let dest = entry_path(dir, path_key);
    let _ = std::fs::remove_file(dest);
}

/// Persist a parsed `DocumentModel` compressed atomically, pruning oldest entries
/// above `MAX_INDEX_DIR_BYTES`. Never persists session-unlocked encrypted PDFs.
pub fn save_cached_model(dir: &Path, path_key: &str, stamp: &str, model: &DocumentModel) {
    if crate::doc_check::has_unlocked_session(Path::new(path_key)) {
        remove_cached_model(dir, path_key);
        return;
    }
    let _guard = lock_index();
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let persisted = PersistedDoc {
        version: SCHEMA_VERSION,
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
    let dest = entry_path(dir, path_key);
    let _ = crate::fs_atomic::write_atomic_bytes(&dest, &gz, &TMP_SEQ, 3u64 << 40, false);
    let _ = prune_dir(dir, MAX_INDEX_DIR_BYTES, &dest);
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
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            Some((mtime, meta.len(), path))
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

/// Tokenize a query into lowercase ASCII words and CJK 2-grams/1-grams for
/// fast cross-library scoring.
fn query_terms(query: &str) -> Vec<String> {
    let lower = query.trim().to_lowercase();
    let mut terms: Vec<String> = Vec::new();
    let mut ascii = String::new();
    let mut cjk: Vec<char> = Vec::new();
    let flush_ascii = |buf: &mut String, out: &mut Vec<String>| {
        if buf.len() >= 2 {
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
        if ch.is_ascii_alphanumeric() {
            flush_cjk(&mut cjk, &mut terms);
            ascii.push(ch);
        } else if ('\u{4e00}'..='\u{9fff}').contains(&ch) {
            flush_ascii(&mut ascii, &mut terms);
            cjk.push(ch);
        } else {
            flush_ascii(&mut ascii, &mut terms);
            flush_cjk(&mut cjk, &mut terms);
        }
    }
    flush_ascii(&mut ascii, &mut terms);
    flush_cjk(&mut cjk, &mut terms);
    terms.sort();
    terms.dedup();
    terms
}

fn snippet_around(text: &str, needle: &str) -> String {
    let lower = text.to_lowercase();
    let pos = lower.find(needle).unwrap_or(0);
    // Align to char boundaries cleanly.
    let mut start = pos.saturating_sub(48);
    while start > 0 && !text.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = (pos + needle.len() + 96).min(text.len());
    while end < text.len() && !text.is_char_boundary(end) {
        end += 1;
    }
    let raw = text[start..end].split_whitespace().collect::<Vec<_>>().join(" ");
    let prefix = if start > 0 { "…" } else { "" };
    let suffix = if end < text.len() { "…" } else { "" };
    format!("{prefix}{raw}{suffix}")
}

/// Search across all indexed documents in `dir` without opening PDFs.
pub fn search_library_dir(dir: &Path, query: &str, limit: usize) -> Vec<LibrarySearchHit> {
    let trimmed = query.trim();
    if trimmed.is_empty() || limit == 0 {
        return Vec::new();
    }
    let exact_lower = trimmed.to_lowercase();
    let terms = query_terms(trimmed);
    if terms.is_empty() && exact_lower.is_empty() {
        return Vec::new();
    }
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
            let mtime = e
                .metadata()
                .ok()?
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            Some((mtime, p))
        })
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    files.truncate(MAX_SEARCH_DOCS);

    let mut hits: Vec<LibrarySearchHit> = Vec::new();
    for (_, file_path) in files {
        let Ok(raw) = std::fs::read(&file_path) else {
            continue;
        };
        let mut decoder = GzDecoder::new(&raw[..]);
        let mut json = Vec::new();
        if decoder
            .by_ref()
            .take((MAX_SNAPSHOT_BYTES + 1) as u64)
            .read_to_end(&mut json)
            .is_err()
            || json.len() > MAX_SNAPSHOT_BYTES
        {
            continue;
        }
        let Ok(doc) = serde_json::from_slice::<PersistedDoc>(&json) else {
            continue;
        };
        if doc.version != SCHEMA_VERSION {
            continue;
        }
        if crate::doc_check::has_unlocked_session(Path::new(&doc.path)) {
            continue;
        }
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
            if doc.model.outline.iter().any(|h| {
                h.page == page.page && h.title.to_lowercase().contains(&exact_lower)
            }) {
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
        best_for_doc.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.page.cmp(&b.page)));
        hits.extend(best_for_doc.into_iter().take(3));
    }
    hits.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.page.cmp(&b.page)));
    hits.truncate(limit);
    hits
}

pub fn app_index_dir(app: &AppHandle) -> Option<PathBuf> {
    index_dir(app).ok()
}

#[tauri::command]
pub async fn library_search_cmd(
    app: AppHandle,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<LibrarySearchHit>, String> {
    let dir = index_dir(&app)?;
    let max_hits = limit.unwrap_or(24).clamp(1, 60);
    tauri::async_runtime::spawn_blocking(move || search_library_dir(&dir, &query, max_hits))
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
                })
                .collect(),
            links: Vec::new(),
            figures: Vec::new(),
        }
    }

    #[test]
    fn roundtrip_and_cross_library_search() {
        let dir = std::env::temp_dir().join(format!("pagewise-doc-index-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let model = sample_model(
            "Master Services Agreement",
            vec![
                ("Effective Date: January 1, 2026.", 1),
                ("Section 8 Indemnification: Seller shall indemnify Buyer up to $500,000.", 2),
            ],
        );
        save_cached_model(&dir, "/tmp/msa.pdf", "12345:100", &model);
        let loaded = load_cached_model(&dir, "/tmp/msa.pdf", "12345:100").expect("cached hit");
        assert_eq!(loaded.page_count, 2);
        assert!(load_cached_model(&dir, "/tmp/msa.pdf", "99999:100").is_none(), "stale stamp must miss");

        let hits = search_library_dir(&dir, "Indemnification", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].page, 2);
        assert_eq!(hits[0].title, "Master Services Agreement");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn excludes_session_unlocked_pdfs_from_persistence_and_search() {
        let dir = std::env::temp_dir().join(format!("pagewise-doc-index-unlocked-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let secret_path = dir.join("secret-board-pack.pdf");
        let _ = std::fs::create_dir_all(&dir);
        let secret_str = secret_path.to_str().unwrap();
        let model = sample_model(
            "Confidential Board Pack",
            vec![("Top-secret acquisition price is $99,000,000.", 1)],
        );

        // Pre-seed a stale snapshot, then mark the document as session-unlocked.
        save_cached_model(&dir, secret_str, "111:222", &model);
        crate::doc_check::set_session_password(&secret_path, "secret".to_string());

        assert!(
            load_cached_model(&dir, secret_str, "111:222").is_none(),
            "session-unlocked document must never load persistent snapshot"
        );
        assert!(
            search_library_dir(&dir, "acquisition", 10).is_empty(),
            "session-unlocked document must not leak via cross-library search"
        );

        // Saving while unlocked must purge any existing snapshot rather than persist.
        save_cached_model(&dir, secret_str, "111:222", &model);
        crate::doc_check::remove_session_password(&secret_path);
        assert!(
            load_cached_model(&dir, secret_str, "111:222").is_none(),
            "unlocked save must not leave an unencrypted snapshot on disk after session ends"
        );
        assert!(
            search_library_dir(&dir, "acquisition", 10).is_empty(),
            "after session ends, unlocked PDF must not be searchable"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
