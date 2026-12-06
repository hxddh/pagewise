//! What a file is, and whether PageWise can open it (24.0).
//!
//! Until 24.0 a file was what its extension said. A DOCX or a HEIC photo
//! dropped on the window was silently not granted, a TIFF passed every check
//! and then showed nothing on Windows (WebView2 cannot decode it), a 300 MB
//! PDF "opened" and then failed on every page preview, and an encrypted or
//! damaged PDF reached the reader as the extractor's own English sentence.
//!
//! Now the first bytes decide what a file is, its size is checked before
//! anything reads it whole, and every refusal is a stable code the front end
//! turns into a translated message with a next step (`src/lib/open-error.ts`).
//! The code leads the message, `"<code>: <detail>"`, so logs keep the detail.

use std::collections::HashMap;
use std::fmt::Display;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::Serialize;

/// Session-only passwords for user-encrypted PDFs unlocked by the reader (26.0).
/// Kept strictly in process memory — never written to disk or the OS keychain —
/// and cleared as soon as the document closes.
static SESSION_PASSWORDS: LazyLock<Mutex<HashMap<PathBuf, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = path.to_str() {
            if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
                return PathBuf::from(format!(r"\\{rest}"));
            }
            if let Some(rest) = s.strip_prefix(r"\\?\") {
                return PathBuf::from(rest);
            }
        }
    }
    path
}

/// Canonical cache/session key normalized across Windows `\\?\` verbatim paths
/// so closing a deleted/unmounted file (`canonicalize` fallback) still matches
/// and purges in-memory passwords and decrypted buffers (28.0).
pub fn clean_path_key(path: &Path) -> PathBuf {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    strip_verbatim_prefix(resolved)
}

fn canon_key(path: &Path) -> PathBuf {
    clean_path_key(path)
}

#[allow(dead_code)]
pub fn set_session_password(path: &Path, password: String) {
    if let Ok(mut map) = SESSION_PASSWORDS.lock() {
        map.insert(canon_key(path), password);
    }
}

pub fn session_password(path: &Path) -> Option<String> {
    SESSION_PASSWORDS
        .lock()
        .ok()
        .and_then(|map| map.get(&canon_key(path)).cloned())
}

pub fn has_unlocked_session(path: &Path) -> bool {
    SESSION_PASSWORDS
        .lock()
        .ok()
        .is_some_and(|map| map.contains_key(&canon_key(path)))
}

#[allow(dead_code)]
pub fn remove_session_password(path: &Path) {
    if let Ok(mut map) = SESSION_PASSWORDS.lock() {
        map.remove(&canon_key(path));
    }
}

#[allow(dead_code)]
pub fn clear_session_passwords() {
    if let Ok(mut map) = SESSION_PASSWORDS.lock() {
        map.clear();
    }
}

/// The largest file PageWise opens. The page previews read the whole file
/// through `read_file_bytes`, so a larger one would open and then fail on
/// every page; refusing it up front is the honest version of that.
pub const MAX_DOCUMENT_BYTES: u64 = 256 * 1024 * 1024;

/// A PDF that needs a password to open (a user password; owner-only
/// "protected" PDFs open, pdf-inspector tries the empty password).
pub const PDF_ENCRYPTED: &str = "pdf-encrypted";
/// A PDF whose structure cannot be read: truncated, no xref, no pages.
pub const PDF_DAMAGED: &str = "pdf-damaged";
/// Larger than `MAX_DOCUMENT_BYTES`. Detail: `"<len> bytes; max <max>"`.
pub const FILE_TOO_LARGE: &str = "file-too-large";
/// Neither a PDF nor an image this platform's webview can show.
pub const UNSUPPORTED_TYPE: &str = "unsupported-type";
/// The file on disk was modified since the frontend opened its snapshot (30.0).
pub const PDF_CHANGED: &str = "pdf-changed";

/// Nanosecond modification-time + byte-length stamp (`"<secs>.<nanos:09>:<len>"`,
/// or `"-<secs>.<nanos:09>:<len>"` for pre-1970 timestamps).
pub fn stamp_of_meta(meta: &std::fs::Metadata) -> Result<String, String> {
    let modified = meta
        .modified()
        .map_err(|e| format!("Failed to read file metadata: {e}"))?;
    Ok(match modified.duration_since(std::time::UNIX_EPOCH) {
        Ok(mtime) => format!("{}.{:09}:{}", mtime.as_secs(), mtime.subsec_nanos(), meta.len()),
        Err(err) => {
            let before = err.duration();
            format!("-{}.{:09}:{}", before.as_secs(), before.subsec_nanos(), meta.len())
        }
    })
}

/// What a document *is*, as opposed to where it is or when it changed (v31.2): a fingerprint of its
/// whole content and its length, so a rename or a move keeps it and any edit — a redaction in the
/// middle of a scan that keeps its size included — changes it. Until v31.2 only the first and last
/// 64 KiB were hashed, and such an edit kept serving the words read from the old version.
///
/// FNV-1a over 64-bit words, each folded so its high bits reach the low ones: a fingerprint, not a
/// signature (nothing checks it against anything a third party could forge), and memory-bound at
/// the 256 MiB document cap.
pub fn content_identity(mut reader: impl Read, len: u64) -> std::io::Result<String> {
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut buf = vec![0u8; 1 << 20];
    loop {
        // Fill the buffer before hashing it, so words never straddle two reads.
        let mut filled = 0;
        while filled < buf.len() {
            match reader.read(&mut buf[filled..])? {
                0 => break,
                n => filled += n,
            }
        }
        let mut words = buf[..filled].chunks_exact(8);
        for w in &mut words {
            hash = (hash ^ u64::from_le_bytes(w.try_into().unwrap_or([0; 8]))).wrapping_mul(PRIME);
            hash ^= hash >> 32;
        }
        for b in words.remainder() {
            hash = (hash ^ u64::from(*b)).wrapping_mul(PRIME);
        }
        if filled < buf.len() {
            break;
        }
    }
    hash = (hash ^ len).wrapping_mul(PRIME);
    Ok(format!("fnv1a64:{hash:016x}:{len}"))
}

pub fn coded(code: &str, detail: impl Display) -> String {
    format!("{code}: {detail}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DocumentKind {
    Pdf,
    Image,
}

/// How far into a file the PDF header may sit. pdf.js accepts `%PDF-` within
/// the first 1,024 bytes (some generators prepend junk), so this does too.
const HEAD_BYTES: usize = 1024;

fn is_bmp(head: &[u8]) -> bool {
    if head.len() < 26 || &head[0..2] != b"BM" || head[6..10] != [0, 0, 0, 0] {
        return false;
    }
    let data_offset = u32::from_le_bytes([head[10], head[11], head[12], head[13]]);
    let dib_size = u32::from_le_bytes([head[14], head[15], head[16], head[17]]);
    matches!(dib_size, 12 | 40 | 52 | 56 | 64 | 108 | 124) && data_offset >= 14 + dib_size
}

/// What the first bytes say a file is, among the formats PageWise opens.
/// `None` for anything else — DOCX (a ZIP), HEIC, and TIFF where the webview
/// cannot decode it.
pub fn sniff(head: &[u8]) -> Option<DocumentKind> {
    if head.starts_with(b"II*\0") || head.starts_with(b"MM\0*") {
        return TIFF_DECODES.then_some(DocumentKind::Image);
    }
    let image = head.starts_with(b"\x89PNG\r\n\x1a\n")
        || head.starts_with(b"\xFF\xD8\xFF")
        || head.starts_with(b"GIF87a")
        || head.starts_with(b"GIF89a")
        || (head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WEBP")
        || is_bmp(head);
    if image {
        return Some(DocumentKind::Image);
    }
    if head.windows(5).any(|w| w == b"%PDF-") {
        return Some(DocumentKind::Pdf);
    }
    None
}

/// Whether the webview can show a TIFF: WebKit on macOS can; WebView2 on
/// Windows and WebKitGTK on Linux cannot, so there it is refused at the door
/// rather than opened as a blank page.
const TIFF_DECODES: bool = cfg!(target_os = "macos");

/// The first bytes of a file, enough for `sniff`.
pub fn read_head(path: &Path) -> std::io::Result<Vec<u8>> {
    let mut head = Vec::with_capacity(HEAD_BYTES);
    std::fs::File::open(path)?
        .take(HEAD_BYTES as u64)
        .read_to_end(&mut head)?;
    Ok(head)
}

/// Whether a file is a document PageWise opens, by its content.
pub fn is_document_file(path: &Path) -> bool {
    path.is_file() && read_head(path).map(|h| sniff(&h).is_some()).unwrap_or(false)
}

/// Refuse a file larger than `MAX_DOCUMENT_BYTES`, from its metadata alone.
pub fn check_size(path: &Path) -> Result<(), String> {
    let len = std::fs::metadata(path)
        .map_err(|e| format!("Read failed: {e}"))?
        .len();
    if len > MAX_DOCUMENT_BYTES {
        return Err(coded(
            FILE_TOO_LARGE,
            format!("{len} bytes; max {MAX_DOCUMENT_BYTES}"),
        ));
    }
    Ok(())
}

/// What a file is, checked before it is opened: its size, then its content.
pub fn check_document(path: &Path) -> Result<DocumentKind, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Read failed: {e}"))?;
    if !meta.is_file() {
        return Err(coded(UNSUPPORTED_TYPE, "not a PDF or a supported image"));
    }
    let len = meta.len();
    if len > MAX_DOCUMENT_BYTES {
        return Err(coded(
            FILE_TOO_LARGE,
            format!("{len} bytes; max {MAX_DOCUMENT_BYTES}"),
        ));
    }
    let head = read_head(path).map_err(|e| format!("Read failed: {e}"))?;
    sniff(&head).ok_or_else(|| coded(UNSUPPORTED_TYPE, "not a PDF or a supported image"))
}

/// The extractor's error as a coded message. I/O failures keep their own
/// text: they are about the disk, not the file's contents.
pub fn pdf_error(e: &pdf_inspector::PdfError) -> String {
    use pdf_inspector::PdfError;
    match e {
        PdfError::Encrypted => coded(PDF_ENCRYPTED, e),
        PdfError::Io(_) => format!("PDF read failed: {e}"),
        PdfError::Parse(_) | PdfError::InvalidStructure => coded(PDF_DAMAGED, e),
        // No PDF header at all (a ZIP named .pdf, an empty file): what
        // `check_document` says of the same file before it gets here.
        PdfError::NotAPdf(_) => coded(UNSUPPORTED_TYPE, e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// A reader that hands out at most `step` bytes a call, as a file or a pipe may.
    struct Trickle<'a>(&'a [u8], usize);
    impl Read for Trickle<'_> {
        fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
            let n = self.0.len().min(self.1).min(out.len());
            out[..n].copy_from_slice(&self.0[..n]);
            self.0 = &self.0[n..];
            Ok(n)
        }
    }

    #[test]
    fn an_edit_in_the_middle_changes_the_fingerprint() {
        // A 1.4 MB image whose middle is blacked out keeps its size, head and tail (v31.2).
        let original: Vec<u8> = (0..1_440_054u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8).collect();
        let mut redacted = original.clone();
        redacted[600_000..700_000].fill(0);
        let id = |b: &[u8]| content_identity(b, b.len() as u64).unwrap();
        assert_ne!(id(&original), id(&redacted));
        // The same bytes, however they are read, are the same document.
        assert_eq!(id(&original), content_identity(Trickle(&original, 4097), original.len() as u64).unwrap());
        assert!(id(&original).ends_with(":1440054"));
    }

    fn temp_file(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pagewise-doc-check-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::File::create(&path).unwrap().write_all(bytes).unwrap();
        path
    }

    #[test]
    fn the_content_decides_not_the_extension() {
        assert_eq!(sniff(b"%PDF-1.7\n"), Some(DocumentKind::Pdf));
        // Junk before the header, as pdf.js tolerates.
        assert_eq!(sniff(b"\r\n\r\n%PDF-1.4\n"), Some(DocumentKind::Pdf));
        assert_eq!(sniff(b"\x89PNG\r\n\x1a\n\0\0"), Some(DocumentKind::Image));
        assert_eq!(sniff(b"\xFF\xD8\xFF\xE0"), Some(DocumentKind::Image));
        assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 "), Some(DocumentKind::Image));
        // A PDF named .png is a PDF; a JPEG named .pdf is an image.
        let pdf = temp_file("really-a-pdf.png", b"%PDF-1.4\n%%EOF\n");
        assert_eq!(check_document(&pdf), Ok(DocumentKind::Pdf));
        let jpeg = temp_file("really-a-jpeg.pdf", b"\xFF\xD8\xFF\xE0\0\x10JFIF");
        assert_eq!(check_document(&jpeg), Ok(DocumentKind::Image));
    }

    #[test]
    fn an_unsupported_type_is_refused_with_its_code() {
        // DOCX is a ZIP; HEIC is an ISO-BMFF `ftyp` box.
        let docx = temp_file("report.docx", b"PK\x03\x04\x14\0\x06\0[Content_Types].xml");
        let heic = temp_file("photo.pdf", b"\0\0\0\x18ftypheic\0\0\0\0mif1heic");
        for path in [&docx, &heic] {
            let err = check_document(path).unwrap_err();
            assert!(err.starts_with(UNSUPPORTED_TYPE), "{err}");
            assert!(!is_document_file(path));
        }
        // TIFF only where the webview can draw it.
        assert_eq!(sniff(b"II*\0\x08\0\0\0").is_some(), cfg!(target_os = "macos"));
        // Text files starting with "BM" must not be misread as BMP images.
        assert_eq!(sniff(b"BM25 algorithm notes and equations\n"), None);
        assert_eq!(sniff(b"BMW maintenance schedule 2026\n"), None);
        // Valid 26-byte BMP header (BITMAPFILEHEADER + 40-byte BITMAPINFOHEADER, offset 54).
        let mut bmp = [0u8; 26];
        bmp[0..2].copy_from_slice(b"BM");
        bmp[10..14].copy_from_slice(&54u32.to_le_bytes());
        bmp[14..18].copy_from_slice(&40u32.to_le_bytes());
        assert_eq!(sniff(&bmp), Some(DocumentKind::Image));
        // An image whose EXIF/tEXt metadata happens to contain "%PDF-" stays an Image.
        assert_eq!(sniff(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR%PDF-1.5"), Some(DocumentKind::Image));
        assert_eq!(sniff(b"\xFF\xD8\xFF\xE1\0\x10Exif\0\0%PDF-1.7"), Some(DocumentKind::Image));
    }

    #[test]
    fn an_oversize_file_is_refused_before_it_is_read() {
        // Sparse: the length is what is checked, nothing is written.
        let path = temp_file("huge.pdf", b"%PDF-1.4\n");
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(MAX_DOCUMENT_BYTES + 1)
            .unwrap();
        let err = check_document(&path).unwrap_err();
        assert_eq!(
            err,
            format!(
                "{FILE_TOO_LARGE}: {} bytes; max {MAX_DOCUMENT_BYTES}",
                MAX_DOCUMENT_BYTES + 1
            )
        );
        let _ = std::fs::remove_file(&path);
    }
}
