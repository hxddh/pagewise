//! Tests for three 39.0 changes in `lib.rs`: local OCR survives a panic, file
//! bytes are streamed rather than copied whole, and a big generated document
//! and hostile ones open (or fail) within bounds. Since 43 also: a failed OCR
//! load is remembered, background batches yield between chunks, and the main
//! webview only navigates within the app.

use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize};
use std::time::{Duration, Instant};

// ---- local OCR survives a panic ------------------------------------------

struct FakeEngine(usize);

#[test]
fn a_panicking_recognition_is_an_error_and_the_engine_is_reloaded() {
    let cell: OcrEngineCell<FakeEngine> = OcrEngineCell::default();
    let loads = AtomicUsize::new(0);
    let load = || Ok(FakeEngine(loads.fetch_add(1, Ordering::SeqCst)));
    assert_eq!(with_ocr_engine(&cell, None, load, |e| Ok(e.0)), Ok(0));
    let err = with_ocr_engine(&cell, None, load, |_| -> Result<usize, String> {
        panic!("onnx said no")
    })
    .unwrap_err();
    assert!(err.contains("restarts"), "{err}");
    // The next page gets a fresh engine, not a dead one, and keeps it.
    assert_eq!(with_ocr_engine(&cell, None, load, |e| Ok(e.0)), Ok(1));
    assert_eq!(with_ocr_engine(&cell, None, load, |e| Ok(e.0)), Ok(1));
}

#[test]
fn a_poisoned_engine_lock_is_recovered_by_reloading() {
    let cell: Arc<OcrEngineCell<FakeEngine>> = Arc::new(OcrEngineCell::default());
    let loads = Arc::new(AtomicUsize::new(0));
    let load = {
        let loads = Arc::clone(&loads);
        move || Ok(FakeEngine(loads.fetch_add(1, Ordering::SeqCst)))
    };
    assert_eq!(with_ocr_engine(&cell, None, &load, |e| Ok(e.0)), Ok(0));
    // A thread that panics while holding the lock, outside any catch.
    let poisoner = Arc::clone(&cell);
    let _ = std::thread::spawn(move || {
        let _guard = poisoner.slot.lock().unwrap();
        panic!("poison the lock");
    })
    .join();
    assert!(cell.slot.is_poisoned());
    assert_eq!(with_ocr_engine(&cell, None, &load, |e| Ok(e.0)), Ok(1));
    assert!(!cell.slot.is_poisoned());
}

#[test]
fn a_failed_load_is_remembered_until_the_backoff_passes() {
    let cell: OcrEngineCell<FakeEngine> = OcrEngineCell::with_backoff(Duration::from_millis(200));
    let healthy = AtomicBool::new(true);
    let loads = AtomicUsize::new(0);
    let load = || {
        loads.fetch_add(1, Ordering::SeqCst);
        if healthy.load(Ordering::SeqCst) {
            Ok(FakeEngine(7))
        } else {
            Err("runtime missing".to_string())
        }
    };
    assert_eq!(with_ocr_engine(&cell, None, load, |e| Ok(e.0)), Ok(7));
    let _ = with_ocr_engine(&cell, None, load, |_| -> Result<usize, String> {
        panic!("boom")
    });
    healthy.store(false, Ordering::SeqCst);
    assert_eq!(
        with_ocr_engine(&cell, None, load, |e| Ok(e.0)),
        Err("runtime missing".to_string())
    );
    let after_failure = loads.load(Ordering::SeqCst);
    // Within the backoff: the failure is answered without loading again.
    for _ in 0..5 {
        assert_eq!(
            with_ocr_engine(&cell, None, load, |e| Ok(e.0)),
            Err("runtime missing".to_string())
        );
    }
    assert_eq!(
        loads.load(Ordering::SeqCst),
        after_failure,
        "no reload attempts inside the backoff"
    );
    healthy.store(true, Ordering::SeqCst);
    std::thread::sleep(Duration::from_millis(250));
    assert_eq!(with_ocr_engine(&cell, None, load, |e| Ok(e.0)), Ok(7));
}

#[test]
fn a_failed_load_is_retried_at_once_when_the_assets_change() {
    let cell: OcrEngineCell<FakeEngine> = OcrEngineCell::default();
    let healthy = AtomicBool::new(false);
    let load = || {
        if healthy.load(Ordering::SeqCst) {
            Ok(FakeEngine(3))
        } else {
            Err("missing".to_string())
        }
    };
    assert!(with_ocr_engine(&cell, Some("v1"), load, |e| Ok(e.0)).is_err());
    healthy.store(true, Ordering::SeqCst);
    assert!(
        with_ocr_engine(&cell, Some("v1"), load, |e| Ok(e.0)).is_err(),
        "same assets: still backing off"
    );
    assert_eq!(
        with_ocr_engine(&cell, Some("v2"), load, |e| Ok(e.0)),
        Ok(3),
        "new assets: loaded"
    );
}

/// A background batch runs chunk by chunk; an interactive request that
/// arrives while the first chunk holds the engine runs before the second.
#[test]
fn an_interactive_request_preempts_a_background_batch_between_chunks() {
    let cell: Arc<OcrEngineCell<FakeEngine>> = Arc::new(OcrEngineCell::default());
    let waiters = Arc::new(AtomicUsize::new(0));
    let order = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let background = {
        let (cell, waiters, order) = (Arc::clone(&cell), Arc::clone(&waiters), Arc::clone(&order));
        std::thread::spawn(move || {
            let queued = Arc::clone(&waiters);
            in_background_chunks(&[1, 2, 3, 4], 2, |part| {
                with_engine_queued(
                    &cell,
                    &waiters,
                    false,
                    None,
                    || Ok(FakeEngine(0)),
                    |_| {
                        order.lock().unwrap().push(format!("bg{part:?}"));
                        if part[0] == 1 {
                            // Hold the engine until the interactive request is queued.
                            let until = Instant::now() + Duration::from_secs(5);
                            while queued.load(Ordering::SeqCst) == 0 && Instant::now() < until {
                                std::thread::sleep(Duration::from_millis(2));
                            }
                        }
                        Ok(part.to_vec())
                    },
                )
            })
        })
    };
    // Let the background batch take the engine first.
    let until = Instant::now() + Duration::from_secs(5);
    while order.lock().unwrap().is_empty() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(2));
    }
    let result = with_engine_queued(
        &cell,
        &waiters,
        true,
        None,
        || Ok(FakeEngine(0)),
        |_| {
            order.lock().unwrap().push("interactive".to_string());
            Ok(())
        },
    );
    assert_eq!(result, Ok(()));
    let pages = background.join().unwrap().unwrap();
    assert_eq!(pages, vec![1, 2, 3, 4]);
    let order = order.lock().unwrap().clone();
    assert_eq!(order, vec!["bg[1, 2]", "interactive", "bg[3, 4]"]);
}

// ---- the main webview stays on the app ------------------------------------

#[test]
fn navigation_stays_in_the_app_and_web_links_open_outside() {
    let u = |s: &str| tauri::Url::parse(s).unwrap();
    let dev = u("http://localhost:1420");
    assert_eq!(
        navigation_decision(&u("tauri://localhost/index.html"), None),
        Navigation::Allow
    );
    assert_eq!(
        navigation_decision(&u("http://tauri.localhost/"), None),
        Navigation::Allow
    );
    assert_eq!(
        navigation_decision(&u("https://tauri.localhost/x"), None),
        Navigation::Allow
    );
    assert_eq!(
        navigation_decision(&u("about:blank"), None),
        Navigation::Allow
    );
    assert_eq!(
        navigation_decision(&u("http://localhost:1420/#/x"), Some(&dev)),
        Navigation::Allow
    );
    // Without a dev server (release), localhost is just another web page.
    assert_eq!(
        navigation_decision(&u("http://localhost:1420/"), None),
        Navigation::OpenExternal
    );
    assert_eq!(
        navigation_decision(&u("https://example.com/paper"), Some(&dev)),
        Navigation::OpenExternal
    );
    assert_eq!(
        navigation_decision(&u("https://tauri.localhost.evil.example/"), None),
        Navigation::OpenExternal
    );
    assert_eq!(
        navigation_decision(&u("file:///etc/passwd"), None),
        Navigation::Deny
    );
    assert_eq!(
        navigation_decision(&u("javascript:alert(1)"), None),
        Navigation::Deny
    );
    assert_eq!(
        navigation_decision(&u("tauri://evil/"), None),
        Navigation::Deny
    );
}

// ---- file bytes are streamed, not copied whole ---------------------------

fn collect(
    bytes: FileBytes,
    cancel_after: Option<usize>,
) -> (Result<u64, String>, Vec<tauri::ipc::InvokeResponseBody>) {
    let sent = std::cell::RefCell::new(Vec::new());
    let result = send_file_bytes(
        bytes,
        || cancel_after.is_some_and(|n| sent.borrow().len() > n),
        |body| {
            sent.borrow_mut().push(body);
            Ok(())
        },
    );
    (result, sent.into_inner())
}

#[test]
fn a_shared_buffer_goes_out_as_a_header_and_slices() {
    use tauri::ipc::InvokeResponseBody;
    let data: Vec<u8> = (0..(SEND_CHUNK_BYTES * 2 + 10))
        .map(|i| (i % 251) as u8)
        .collect();
    let (result, sent) = collect(FileBytes::Shared(Arc::new(data.clone())), None);
    assert_eq!(result, Ok(data.len() as u64));
    assert!(
        matches!(&sent[0], InvokeResponseBody::Json(h) if h == &format!("{{\"len\":{}}}", data.len()))
    );
    let mut joined = Vec::new();
    for body in &sent[1..] {
        let InvokeResponseBody::Raw(b) = body else {
            panic!("bytes expected")
        };
        assert!(b.len() <= SEND_CHUNK_BYTES);
        joined.extend_from_slice(b);
    }
    assert_eq!(sent.len(), 4);
    assert_eq!(joined, data);
}

#[test]
fn an_owned_buffer_is_moved_when_small_chunked_when_large_and_empty_sends_only_header() {
    use tauri::ipc::InvokeResponseBody;
    let small = vec![7u8; SEND_CHUNK_BYTES];
    let ptr = small.as_ptr();
    let (result, sent) = collect(FileBytes::Owned(small), None);
    assert_eq!(result, Ok(SEND_CHUNK_BYTES as u64));
    assert_eq!(sent.len(), 2);
    let InvokeResponseBody::Raw(b) = &sent[1] else {
        panic!("bytes expected")
    };
    assert_eq!(b.as_ptr(), ptr, "small owned buffer moved, not copied");

    let large = vec![9u8; SEND_CHUNK_BYTES * 3];
    let (result, sent) = collect(FileBytes::Owned(large.clone()), None);
    assert_eq!(result, Ok(large.len() as u64));
    assert_eq!(sent.len(), 4, "header + three 4 MiB slices");
    let mut joined = Vec::new();
    for body in &sent[1..] {
        let InvokeResponseBody::Raw(chunk) = body else {
            panic!("bytes expected")
        };
        assert!(chunk.len() <= SEND_CHUNK_BYTES);
        joined.extend_from_slice(chunk);
    }
    assert_eq!(joined, large);

    let (result, sent) = collect(FileBytes::Owned(Vec::new()), None);
    assert_eq!((result, sent.len()), (Ok(0), 1));
}

#[test]
fn a_cancelled_read_stops_between_slices() {
    let data = vec![1u8; SEND_CHUNK_BYTES * 4];
    let (result, sent) = collect(FileBytes::Shared(Arc::new(data)), Some(1));
    assert_eq!(result, Err("Read cancelled".to_string()));
    assert_eq!(sent.len(), 2, "the header and one slice");
}

// ---- a big generated document and hostile ones ---------------------------

/// A text PDF of `pages` pages, each with a heading and 40 lines, plus
/// `pad_bytes` of uncompressed image data per page (0 for none).
fn generated_pdf(pages: u32, pad_bytes: usize) -> Vec<u8> {
    use lopdf::{dictionary, Document, Object, Stream};
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
    });
    let mut kids = Vec::new();
    for n in 1..=pages {
        let mut content = format!("BT /F1 18 Tf 72 740 Td (Chapter {n}) Tj ET\n");
        for line in 0..40 {
            let y = 710 - line * 15;
            content.push_str(&format!(
                "BT /F1 10 Tf 72 {y} Td (Line {line} of page {n}: the quick brown fox jumps over the lazy dog, again.) Tj ET\n"
            ));
        }
        let mut resources = dictionary! { "Font" => dictionary! { "F1" => font_id } };
        if pad_bytes > 0 {
            let side = ((pad_bytes / 3) as f64).sqrt() as i64;
            let image = Stream::new(
                dictionary! {
                    "Type" => "XObject", "Subtype" => "Image", "Width" => side, "Height" => side,
                    "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8,
                },
                vec![(n % 255) as u8; (side * side * 3) as usize],
            );
            let image_id = doc.add_object(image);
            resources.set("XObject", dictionary! { "Im1" => image_id });
            content.push_str("q 100 0 0 100 400 50 cm /Im1 Do Q\n");
        }
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.into_bytes()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => content_id,
            "Resources" => resources,
        });
        kids.push(Object::Reference(page_id));
    }
    doc.objects.insert(
        pages_id,
        Object::Dictionary(
            dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => pages as i64 },
        ),
    );
    let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog_id);
    let mut out = Vec::new();
    doc.save_to(&mut out).expect("save generated PDF");
    out
}

struct TempPdfGuard(PathBuf);

impl Drop for TempPdfGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        if let Some(parent) = self.0.parent() {
            let _ = std::fs::remove_dir(parent);
        }
    }
}

fn temp_pdf(name: &str, bytes: &[u8]) -> TempPdfGuard {
    let dir = std::env::temp_dir().join(format!("pagewise-big-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    TempPdfGuard(std::fs::canonicalize(path).unwrap())
}

#[cfg(target_os = "linux")]
fn current_rss_bytes() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let kb: u64 = status
        .lines()
        .find_map(|l| l.strip_prefix("VmRSS:"))?
        .split_whitespace()
        .next()?
        .parse()
        .ok()?;
    Some(kb * 1024)
}

/// Open a generated document the way the app does — parse, then hand back its
/// bytes — holding the parse to a time budget and RSS growth bound.
fn open_and_read(name: &str, bytes: &[u8], budget: Duration) -> (u32, Duration) {
    let guard = temp_pdf(name, bytes);
    let path = &guard.0;
    let path_str = path.to_str().unwrap().to_string();
    #[cfg(target_os = "linux")]
    let rss_before = current_rss_bytes();
    let started = Instant::now();
    let model = run_blocking_pdf(|| inspect::open_document(&path_str)).expect("the document opens");
    let took = started.elapsed();
    assert!(
        took < budget,
        "{name}: parse took {took:?}, budget {budget:?}"
    );
    // The bytes handed back are the parser's own buffer, not a copy of it.
    let cancel = Arc::new(AtomicU64::new(0));
    let FileBytes::Shared(handed) = file_bytes(path, None, &cancel, None, 0).unwrap() else {
        panic!("a parsed PDF is served from the cache")
    };
    assert_eq!(handed.len(), bytes.len());
    assert!(Arc::ptr_eq(
        &handed,
        &inspect::cached_pdf_arc(path).unwrap()
    ));
    #[cfg(target_os = "linux")]
    if let (Some(before), Some(after)) = (rss_before, current_rss_bytes()) {
        let delta_mb = after.saturating_sub(before) / (1024 * 1024);
        let max_mb = ((bytes.len() as u64 * 6) / (1024 * 1024)).max(512);
        assert!(
            delta_mb <= max_mb,
            "{name}: RSS grew by {delta_mb} MiB (budget {max_mb} MiB)"
        );
    }
    drop(handed);
    inspect::evict_cached_pdf(path);
    (model.page_count, took)
}

#[test]
fn a_thousand_page_document_opens_within_budget() {
    let _cache = inspect::tests::exclusive_cache();
    let bytes = generated_pdf(1_000, 0);
    // A debug build on a CI runner; a release build is several times faster.
    let (pages, took) = open_and_read("thousand.pdf", &bytes, Duration::from_secs(60));
    assert_eq!(pages, 1_000);
    eprintln!("1,000 pages, {} KB: parsed in {took:?}", bytes.len() / 1024);
}

/// The review's 200 MB case: 1,000 pages each carrying ~200 KB of image.
/// Ignored by default — it writes 200 MB to the temp directory; run it with
/// `cargo test -- --ignored two_hundred_megabytes`.
#[test]
#[ignore]
fn two_hundred_megabytes_open_within_budget() {
    let _cache = inspect::tests::exclusive_cache();
    let bytes = generated_pdf(1_000, 200 * 1024);
    assert!(bytes.len() > 190 * 1024 * 1024, "{} bytes", bytes.len());
    let (pages, took) = open_and_read("two-hundred.pdf", &bytes, Duration::from_secs(180));
    assert_eq!(pages, 1_000);
    eprintln!(
        "1,000 pages, {} MB: parsed in {took:?}",
        bytes.len() / (1024 * 1024)
    );
}

#[test]
fn hostile_documents_fail_cleanly_not_with_a_panic() {
    let _cache = inspect::tests::shared_cache();
    let whole = generated_pdf(50, 0);
    // Truncated mid-file: no xref, no trailer, half a content stream.
    let truncated = whole[..whole.len() / 2].to_vec();
    // A page tree whose only kid is the tree itself.
    let cycle = b"%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [2 0 R] /Count 1 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n".to_vec();
    // A content stream whose /Length claims a gigabyte.
    let mut lying = b"%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length 1073741824 >>\nstream\nBT /F1 12 Tf (x) Tj ET\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n".to_vec();
    lying.extend_from_slice(&[0u8; 64]);
    for (name, bytes) in [
        ("truncated.pdf", truncated),
        ("cycle.pdf", cycle),
        ("lying.pdf", lying),
    ] {
        let guard = temp_pdf(name, &bytes);
        let path = &guard.0;
        let path_str = path.to_str().unwrap().to_string();
        let started = Instant::now();
        // A panic escaping `run_blocking_pdf` would be the failure.
        let outcome =
            std::panic::catch_unwind(|| run_blocking_pdf(|| inspect::open_document(&path_str)));
        let outcome =
            outcome.unwrap_or_else(|_| panic!("{name} panicked through run_blocking_pdf"));
        match outcome {
            Err(e) => assert!(e.starts_with("pdf-"), "{name}: an uncoded error: {e}"),
            // Recovering what a damaged file still holds is fine too, as long as it is bounded.
            Ok(model) => assert!(model.page_count <= 50, "{name}: {} pages", model.page_count),
        }
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "{name} took {:?}",
            started.elapsed()
        );
        inspect::evict_cached_pdf(path);
    }
}

/// `byte` repeated `mib` times over, deflated.
fn deflated(byte: &[u8], mib: usize) -> Vec<u8> {
    use std::io::Write;
    let mut out = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
    let block = byte.repeat((1024 * 1024) / byte.len());
    for _ in 0..mib {
        out.write_all(&block).unwrap();
    }
    out.finish().unwrap()
}

#[test]
fn a_stream_only_called_an_image_is_still_measured() {
    let object = |dict: &str, data: &[u8]| {
        let head = format!("<< {dict} /Filter /FlateDecode >>\nstream\n");
        [head.as_bytes(), data, b"\nendstream\n"].concat()
    };
    let bomb = deflated(b"\0", inspect::MAX_INFLATED_BYTES / (1024 * 1024) + 2);
    for dict in ["% /Image\n", "/Subtype /Image", "/Type /EmbeddedFile"] {
        let bytes = [b"%PDF-1.5\n".to_vec(), object(dict, &bomb)].concat();
        assert!(inspect::check_raw_streams(&bytes, None).is_err(), "{dict}");
    }
    // Many large scans in a damaged file are no reason to refuse it.
    let scan = object("/Subtype /Image", &deflated(b"\0", 210));
    let scans = [b"%PDF-1.5\n".to_vec(), scan.repeat(5)].concat();
    assert_eq!(inspect::check_raw_streams(&scans, None), Ok(()));
}

/// One page with `contents` as its content stream, and `extra` as object 6, the
/// form or image `/X`, or the map of the page's font when it is no XObject.
fn page_with(contents: (&str, &[u8]), extra: Option<(&str, &[u8])>, xref: bool) -> Vec<u8> {
    let mut out = b"%PDF-1.5\n".to_vec();
    let mut offsets = Vec::new();
    let mut object = |body: &[u8]| {
        offsets.push(out.len());
        out.extend(format!("{} 0 obj\n", offsets.len()).bytes());
        out.extend(body);
        out.extend(b"\nendobj\n");
    };
    let stream = |(dict, data): (&str, &[u8])| {
        let mut body = format!("<< /Length {} {dict} >>\nstream\n", data.len()).into_bytes();
        body.extend(data);
        body.extend(b"\nendstream");
        body
    };
    object(b"<< /Type /Catalog /Pages 2 0 R >>");
    object(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    object(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /X 6 0 R >> >> >>");
    object(&stream(contents));
    let map = extra.is_some_and(|(dict, _)| !dict.contains("/Subtype"));
    let map = if map { "/ToUnicode 6 0 R" } else { "" };
    object(format!("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica {map} >>").as_bytes());
    if let Some(extra) = extra {
        object(&stream(extra));
    }
    let start = out.len();
    out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len() + 1).bytes());
    for offset in &offsets {
        out.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    let start = if xref { start } else { 999_999_999 };
    out.extend(
        format!(
            "trailer\n<< /Root 1 0 R /Size {} >>\nstartxref\n{start}\n%%EOF\n",
            offsets.len() + 1
        )
        .bytes(),
    );
    out
}

#[test]
fn a_page_that_inflates_without_end_is_refused_not_fatal() {
    let _cache = inspect::tests::exclusive_cache();
    const FLATE: &str = "/Filter /FlateDecode";
    let text: (&str, &[u8]) = ("", b"BT /F1 12 Tf 72 700 Td (Hello) Tj ET /X Do");
    let bomb = deflated(b" ", 300);
    let twice = {
        use std::io::Write;
        let mut out = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        out.write_all(&bomb).unwrap();
        out.finish().unwrap()
    };
    let form = "/Subtype /Form /BBox [0 0 612 792] /Filter /FlateDecode";
    // A numeral no parser holds: the object is dropped, and the extractor brings it back.
    let overlong = format!(
        "/Subtype /Form /BBox [0 0 612 {}] /Filter /FlateDecode",
        "9".repeat(60)
    );
    for (name, bytes) in [
        ("contents.pdf", page_with((FLATE, &bomb), None, true)),
        (
            "twice.pdf",
            page_with(("/Filter [/FlateDecode /FlateDecode]", &twice), None, true),
        ),
        (
            "called-an-image.pdf",
            page_with(("/Subtype /Image /Filter /FlateDecode", &bomb), None, true),
        ),
        ("form.pdf", page_with(text, Some((form, &bomb)), true)),
        ("map.pdf", page_with(text, Some((FLATE, &bomb)), true)),
        (
            "repaired-form.pdf",
            page_with(text, Some((&overlong, &bomb)), true),
        ),
        ("repaired-file.pdf", page_with((FLATE, &bomb), None, false)),
    ] {
        let guard = temp_pdf(name, &bytes);
        let path = guard.0.to_str().unwrap().to_string();
        let started = Instant::now();
        let refused = |outcome: Result<(), String>| {
            let error = outcome.expect_err(name);
            assert!(error.starts_with("pdf-damaged"), "{name}: {error}");
        };
        refused(run_blocking_pdf(|| inspect::open_document(&path)).map(drop));
        let rect = inspect::Rect {
            x: 0.0,
            y: 0.0,
            width: 600.0,
            height: 700.0,
        };
        refused(inspect::page_text_items(&path, 1).map(drop));
        refused(inspect::extract_region_checked(&path, 1, rect, None).map(drop));
        eprintln!("{name}: {:?}", started.elapsed());
        inspect::evict_cached_pdf(&guard.0);
    }
}

/// A page with `objects` after it, from number 6 on, and what its dictionary says of them.
fn page_of(page: &str, objects: &[(String, &[u8])], xref: bool) -> Vec<u8> {
    let mut out = b"%PDF-1.5\n".to_vec();
    let mut offsets = Vec::new();
    let mut object = |head: &str, data: Option<&[u8]>| {
        offsets.push(out.len());
        out.extend(format!("{} 0 obj\n", offsets.len()).bytes());
        match data {
            Some(data) => {
                out.extend(format!("<< /Length {} {head} >>\nstream\n", data.len()).bytes());
                out.extend(data);
                out.extend(b"\nendstream");
            }
            None => out.extend(head.bytes()),
        }
        out.extend(b"\nendobj\n");
    };
    object("<< /Type /Catalog /Pages 2 0 R >>", None);
    object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>", None);
    object(
        &format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] {page} >>"),
        None,
    );
    object("", Some(b"BT /F1 12 Tf 72 700 Td (Hello) Tj ET /X Do"));
    object(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        None,
    );
    for (head, data) in objects {
        object(head, (!data.is_empty()).then_some(*data));
    }
    let start = if xref { out.len() } else { 999_999_999 };
    out.extend(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len() + 1).bytes());
    for offset in &offsets {
        out.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    let size = offsets.len() + 1;
    out.extend(
        format!("trailer\n<< /Root 1 0 R /Size {size} >>\nstartxref\n{start}\n%%EOF\n").bytes(),
    );
    out
}

/// `count` forms from object 6 on, each inside the one before, or all on the page.
fn forms(count: usize, data: &[u8], nested: bool) -> (String, Vec<(String, &[u8])>) {
    const FORM: &str = "/Subtype /Form /BBox [0 0 612 792] /Filter /FlateDecode";
    const FONT: &str = "/Font << /F1 5 0 R >>";
    let named = if nested { 1 } else { count };
    let names: String = (0..named)
        .map(|i| format!("/X{i} {} 0 R ", i + 6))
        .collect();
    let objects = (0..count)
        .map(|i| {
            let inner = if nested && i + 1 < count {
                format!("/Resources << /XObject << /X {} 0 R >> >>", i + 7)
            } else {
                String::new()
            };
            (format!("{FORM} {inner}"), data)
        })
        .collect();
    (
        format!("/Contents 4 0 R /Resources << {FONT} /XObject << {names} >> >>"),
        objects,
    )
}

#[test]
fn streams_that_only_together_inflate_without_end_are_refused() {
    let _cache = inspect::tests::exclusive_cache();
    // Each is within what one stream may take.
    let large = deflated(b" ", 250);
    let (page, nested) = forms(20, &large, true);
    let small = deflated(b" ", 1);
    let (deep_page, deep) = forms(5_000, &small, true);
    let maps: Vec<(String, &[u8])> = (0..20)
        .flat_map(|i| {
            let font = format!(
                "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode {} 0 R >>",
                2 * i + 6
            );
            [
                ("/Filter /FlateDecode".to_string(), large.as_slice()),
                (font, &[][..]),
            ]
        })
        .collect();
    let names: String = (0..20)
        .map(|i| format!("/F{} {} 0 R ", i + 1, 2 * i + 7))
        .collect();
    let fonts = format!("/Contents 4 0 R /Resources << /Font << {names} >> >>");
    let again = format!("/Contents [{}]", "6 0 R ".repeat(20));
    let once = [("/Filter /FlateDecode".to_string(), large.as_slice())];
    for (name, bytes) in [
        ("nested-forms.pdf", page_of(&page, &nested, true)),
        ("repaired-nested-forms.pdf", page_of(&page, &nested, false)),
        ("deep-forms.pdf", page_of(&deep_page, &deep, true)),
        ("fonts.pdf", page_of(&fonts, &maps, true)),
        ("contents-again.pdf", page_of(&again, &once, true)),
    ] {
        let guard = temp_pdf(name, &bytes);
        let path = guard.0.to_str().unwrap().to_string();
        let started = Instant::now();
        let error = run_blocking_pdf(|| inspect::open_document(&path)).expect_err(name);
        assert!(error.starts_with("pdf-damaged"), "{name}: {error}");
        inspect::page_text_items(&path, 1).expect_err(name);
        eprintln!("{name}: {:?}", started.elapsed());
        inspect::evict_cached_pdf(&guard.0);
    }
}

#[test]
fn large_forms_side_by_side_are_not_added_up() {
    // The layers of a map: 330 MB of drawing, no form inside another. Checked alone: reading them takes a minute here.
    let layer = deflated(b"100 200 m 300 400 l S\n", 66);
    let (page, layers) = forms(5, &layer, false);
    let bytes = page_of(&page, &layers, true);
    let doc = lopdf::Document::load_mem_with_options(&bytes, inspect::bounded_load_options(None));
    assert_eq!(inspect::check_inflated_sizes(&doc.unwrap(), &bytes), Ok(()));
    let (page, nested) = forms(5, &layer, true);
    let bytes = page_of(&page, &nested, true);
    let doc = lopdf::Document::load_mem_with_options(&bytes, inspect::bounded_load_options(None));
    assert!(inspect::check_inflated_sizes(&doc.unwrap(), &bytes).is_err());
}

#[test]
fn a_large_honest_page_or_image_still_opens() {
    let _cache = inspect::tests::exclusive_cache();
    // A drawing of 66 MB, just past what the extractor reads the text of.
    let drawing = deflated(b"100 200 m 300 400 l S\n", 66);
    // A poster scanned at 300 dpi.
    let poster = deflated(b"\xff", 300);
    let image = "/Subtype /Image /Width 9000 /Height 11651 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode";
    for (name, bytes) in [
        (
            "drawing.pdf",
            page_with(("/Filter /FlateDecode", &drawing), None, true),
        ),
        (
            "poster.pdf",
            page_with(("", b"/X Do"), Some((image, &poster)), true),
        ),
    ] {
        let (pages, took) = open_and_read(name, &bytes, Duration::from_secs(60));
        assert_eq!(pages, 1, "{name}");
        eprintln!("{name}: {took:?}");
    }
}

// ---- PDF ranges (46.0) ---------------------------------------------------

#[test]
fn a_range_is_clamped_to_the_file_and_capped() {
    assert_eq!(clamp_range(0, 10, 100), Ok(0..10));
    // pdf.js may ask past the end for the last chunk: it gets what there is.
    assert_eq!(clamp_range(90, 200, 100), Ok(90..100));
    assert!(clamp_range(100, 110, 100).is_err());
    assert!(clamp_range(20, 10, 100).is_err());
    let huge = MAX_RANGE_BYTES + 1;
    assert!(clamp_range(0, huge, huge * 2).unwrap_err().contains("cap"));
}

#[test]
fn only_a_pdf_is_read_by_range() {
    let dir = std::env::temp_dir().join(format!("pw-range-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let txt = dir.join("notes.txt");
    std::fs::write(&txt, b"not a pdf at all").unwrap();
    assert!(pdf_snapshot(&txt, None).unwrap_err().contains("only a PDF"));
    std::fs::remove_dir_all(&dir).ok();
}

// ---- a file renamed while it is open (52.0) --------------------------------

/// Every way the page asks for the open document goes on after a rename, a new
/// file of the same name is read as itself, and closing lets go of the old one.
#[test]
fn an_open_pdf_is_read_on_after_its_file_is_renamed() {
    let _cache = inspect::tests::exclusive_cache();
    let dir = std::env::temp_dir().join(format!("pagewise-renamed-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let dir = std::fs::canonicalize(&dir).unwrap();
    let (was, now) = (dir.join("draft.pdf"), dir.join("final.pdf"));
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/text-pages.pdf");
    std::fs::copy(fixture, &was).unwrap();
    let allowed = AllowedPaths::default();
    let path = doc_check::clean_path_key(&was);
    let path = path.to_str().unwrap();
    let bytes = pdf_snapshot(&was, None).unwrap();
    let stamp = inspect::cached_stamp(path).unwrap();

    std::fs::rename(&was, &now).unwrap();
    let canon = ensure_open(&allowed, path).unwrap();
    assert_eq!(pdf_snapshot(&canon, Some(&stamp)).unwrap(), bytes);
    assert_eq!(pdf_snapshot(&canon, None).unwrap(), bytes);
    let runs = inspect::page_text_items_checked(path, 1, Some(&stamp)).unwrap();
    assert!(!runs.is_empty());
    let out = dir.join("out.pdf");
    annotate::annotate_file_checked(&canon, &out, &[], Some(&stamp), false).unwrap();
    // Opening it again from the list of recent files still says that it is gone.
    assert!(ensure_allowed(&allowed, path)
        .unwrap_err()
        .starts_with(FILE_MISSING));

    // Another file takes the name: it is not the snapshot, and not granted by it.
    std::fs::write(&was, b"%PDF-1.4 another").unwrap();
    assert!(ensure_open(&allowed, path).is_err());
    std::fs::remove_file(&was).unwrap();
    inspect::evict_cached_pdf(Path::new(path));
    assert!(ensure_open(&allowed, path).is_err());
    std::fs::remove_dir_all(&dir).unwrap();
}

// ---- an idle engine is given back (61.0) -----------------------------------

#[test]
fn an_idle_engine_is_dropped_and_loads_again_for_the_next_page() {
    let cell: OcrEngineCell<FakeEngine> = OcrEngineCell::default();
    let loads = AtomicUsize::new(0);
    let load = || Ok(FakeEngine(loads.fetch_add(1, Ordering::SeqCst)));
    assert_eq!(with_ocr_engine(&cell, None, load, |e| Ok(e.0)), Ok(0));
    // One waiter for all uses, until the engine has gone.
    assert!(cell.note_use());
    assert!(!cell.note_use());
    assert!(!cell.drop_if_idle(Duration::from_secs(60)));
    assert_eq!(with_ocr_engine(&cell, None, load, |e| Ok(e.0)), Ok(0));
    // At work, it is not idle, however long the page takes.
    let _ = with_ocr_engine(&cell, None, load, |_| {
        assert!(!cell.drop_if_idle(Duration::ZERO));
        Ok(())
    });
    assert!(cell.drop_if_idle(Duration::ZERO));
    assert_eq!(with_ocr_engine(&cell, None, load, |e| Ok(e.0)), Ok(1));
    assert!(cell.note_use());
}

#[test]
fn an_engine_whose_lock_is_poisoned_is_dropped_too() {
    let cell: Arc<OcrEngineCell<FakeEngine>> = Arc::new(OcrEngineCell::default());
    *cell.slot.lock().unwrap() = Some(FakeEngine(0));
    let held = Arc::clone(&cell);
    let died = std::thread::spawn(move || {
        let _slot = held.slot.lock().unwrap();
        panic!("with the engine in hand");
    });
    assert!(died.join().is_err());
    assert!(cell.drop_if_idle(Duration::ZERO));
    assert!(cell.slot.lock().unwrap().is_none());
}
