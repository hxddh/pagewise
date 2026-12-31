//! Write the reader's evidence back into the PDF (14.1).
//!
//! What PageWise found and what the reader marked lives in PageWise. Someone
//! who does not use it — a colleague, a counterparty, a court — sees none of
//! it. This writes each located finding and each mark as a standard PDF
//! Highlight annotation, with the note or claim as its contents, into a copy
//! of the document. Any PDF reader shows them; PageWise's own annotation
//! reader reads them back, which is how the evaluation checks the round trip.
//!
//! Written as a new file, never over the source. Since 35.0 the new file is the
//! source's own bytes followed by an incremental update (ISO 32000-1, 7.5.6):
//! the annotations, the pages and arrays they change, a cross-reference section
//! and a trailer. A digital signature covers the bytes of the revision it signed,
//! so it stays valid for that revision; and the write is the size of the change,
//! not of the file. A source that cannot be updated in place — encrypted, or one
//! whose cross-reference table had to be rebuilt to read it — is written whole,
//! as before (and an encrypted one comes out decrypted, as before).
//!
//! Re-exporting a file PageWise already annotated replaces its previous
//! annotations instead of stacking a second copy: each carries an `/NM`
//! starting `pagewise-`, and those are removed first. Annotations anyone else
//! wrote are left alone.

use std::collections::BTreeMap;
use std::path::Path;

use lopdf::{
    dictionary, Dictionary, Document, IncrementalDocument, Object, ObjectId, Stream, StringFormat,
};
use serde::Deserialize;

use crate::doc_check;
use crate::inspect::{inherited_rotation, visible_box, Rect};

/// Prefix of the `/NM` of every annotation PageWise writes.
const NM_PREFIX: &str = "pagewise-";
/// More than any reader will make; bounds a malicious or runaway request.
const MAX_ANNOTATIONS: usize = 5_000;
const MAX_RECTS: usize = 256;
const MAX_CONTENTS: usize = 8_000;
/// How far below a run's baseline its highlight reaches, as a share of its height.
/// `0.29` covers lowered inline subscript baselines (`r₁…rₙ`, `medianₖ₍ₒ₎`)
/// without encroaching on tight single-spaced lines below (28.0).
const DESCENT: f32 = 0.29;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Frame {
    /// Absolute user space, bottom-left origin: text runs, located quotes.
    Pdf,
    /// Offset from the visible box, top-left origin: marks, as stored.
    View,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// A wash over words.
    #[default]
    Highlight,
    /// An outline around a region: a wash over a figure hides the figure.
    Square,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationIn {
    #[serde(default)]
    pub kind: Kind,
    /// Stable id, so a re-export can be told from a new annotation.
    pub id: String,
    /// 1-based.
    pub page: u32,
    pub rects: Vec<Rect>,
    pub frame: Frame,
    pub contents: String,
    pub author: String,
    pub subject: String,
    /// RGB, 0–1.
    pub color: [f32; 3],
}

/// A rect in absolute user space, as `[x0, y0, x1, y1]`.
///
/// Note on rotation: `clientRectToPageRect` already maps screen coordinates
/// through pdf.js's `toPdfPoint` and stores an unrotated, crop-relative
/// top-left rectangle (`Frame::View`), so converting `Frame::View` back to PDF
/// user space only translates from the visible box's top-left without rotating
/// a second time.
fn absolute(r: &Rect, frame: Frame, kind: Kind, view: [f32; 4], rotation: u16) -> Option<[f32; 4]> {
    if ![r.x, r.y, r.width, r.height].iter().all(|v| v.is_finite())
        || r.width <= 0.0
        || r.height <= 0.0
    {
        return None;
    }
    Some(match frame {
        Frame::Pdf if kind == Kind::Square => [r.x, r.y, r.x + r.width, r.y + r.height],
        Frame::Pdf => {
            // Extend baseline descent strictly perpendicular to the glyph run's
            // actual baseline axis (30.0). On a portrait-stream page saved with
            // `/Rotate 90` or `/Rotate 270` (`rotated.pdf`), lines still run
            // horizontally in user space (`r.width >> r.height`), so scaling
            // `r.width` by `DESCENT` previously overshot +84pt into the margin.
            let horizontal_stream_on_turned_page = r.width > r.height * 2.0 && r.width > 24.0;
            let vertical_stream_on_upright_page = r.height > r.width * 4.5 && r.height > 28.0;
            match rotation % 360 {
                90 if !horizontal_stream_on_turned_page => {
                    [r.x, r.y, r.x + r.width * (1.0 + DESCENT), r.y + r.height]
                }
                270 if !horizontal_stream_on_turned_page => {
                    [r.x - DESCENT * r.width, r.y, r.x + r.width, r.y + r.height]
                }
                180 if !vertical_stream_on_upright_page => {
                    [r.x, r.y, r.x + r.width, r.y + r.height * (1.0 + DESCENT)]
                }
                0 | 180 if vertical_stream_on_upright_page => {
                    [r.x, r.y, r.x + r.width * (1.0 + DESCENT), r.y + r.height]
                }
                _ => [r.x, r.y - DESCENT * r.height, r.x + r.width, r.y + r.height],
            }
        }
        Frame::View => {
            let x0 = view[0] + r.x;
            let top = view[3] - r.y;
            [x0, top - r.height, x0 + r.width, top]
        }
    })
}

/// A PDF text string: PDFDocEncoding is ASCII-compatible, anything else goes
/// as UTF-16BE with a byte-order mark, which every reader understands.
fn text_string(s: &str) -> Object {
    if s.is_ascii() {
        return Object::String(s.as_bytes().to_vec(), StringFormat::Literal);
    }
    let mut bytes = vec![0xFE, 0xFF];
    for unit in s.encode_utf16() {
        bytes.extend_from_slice(&unit.to_be_bytes());
    }
    Object::String(bytes, StringFormat::Hexadecimal)
}

/// `D:YYYYMMDDHHmmSSZ`, from the system clock, without a date library.
fn pdf_date(unix: u64) -> String {
    let days = (unix / 86_400) as i64;
    let secs = unix % 86_400;
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "D:{y:04}{m:02}{d:02}{:02}{:02}{:02}Z",
        secs / 3_600,
        (secs % 3_600) / 60,
        secs % 60
    )
}

fn name_of(doc: &Document, annot: &Object) -> Option<Vec<u8>> {
    let dict = match annot {
        Object::Reference(r) => doc.get_dictionary(*r).ok()?,
        Object::Dictionary(d) => d,
        _ => return None,
    };
    match dict.get(b"NM").ok()? {
        Object::String(bytes, _) => Some(bytes.clone()),
        _ => None,
    }
}

/// The author PageWise signs with, alone or after the reader's name (`PAGEWISE_AUTHOR`, `src/lib/pdf-annotations.ts`).
const AUTHOR: &str = "PageWise";

/// Whether PageWise wrote this annotation and nobody has signed it since. The
/// app knows its own by the author, which is all pdf.js passes on: one another
/// program re-signed is shown as that person's note, and is theirs to keep (52.0).
fn is_ours(doc: &Document, annot: &Object) -> bool {
    if !name_of(doc, annot).is_some_and(|n| n.starts_with(NM_PREFIX.as_bytes())) {
        return false;
    }
    let dict = match annot {
        Object::Reference(r) => doc.get_dictionary(*r).ok(),
        Object::Dictionary(d) => Some(d),
        _ => None,
    };
    dict.and_then(|d| d.get(b"T").ok())
        .and_then(|t| lopdf::decode_text_string(t).ok())
        .is_none_or(|t| t.trim().ends_with(AUTHOR))
}

/// Whether the file carries annotations PageWise wrote: their names stand as
/// plain text in the update `save_annotated` appends. Read in slices.
pub fn has_evidence(mut file: impl std::io::Read) -> std::io::Result<bool> {
    const NEEDLE: &[u8] = b"(pagewise-";
    let mut buf = vec![0u8; 1024 * 1024];
    let mut held = 0;
    loop {
        let n = file.read(&mut buf[held..])?;
        if n == 0 {
            return Ok(false);
        }
        let end = held + n;
        if buf[..end].windows(NEEDLE.len()).any(|w| w == NEEDLE) {
            return Ok(true);
        }
        // A name cut in two by the slice's end is whole in the next one.
        held = end.min(NEEDLE.len() - 1);
        buf.copy_within(end - held..end, 0);
    }
}

/// The page's `/Annots` entries, resolved to an owned list.
fn annots_of(doc: &Document, page: ObjectId) -> Vec<Object> {
    let Ok(dict) = doc.get_dictionary(page) else {
        return vec![];
    };
    match dict.get(b"Annots") {
        Ok(Object::Array(a)) => a.clone(),
        Ok(Object::Reference(r)) => match doc.get_object(*r) {
            Ok(Object::Array(a)) => a.clone(),
            _ => vec![],
        },
        _ => vec![],
    }
}

fn set_annots(doc: &mut Document, page: ObjectId, annots: Vec<Object>) -> Result<(), String> {
    let dict = doc
        .get_object_mut(page)
        .and_then(Object::as_dict_mut)
        .map_err(|e| format!("Page object unreadable: {e}"))?;
    if annots.is_empty() {
        dict.remove(b"Annots");
    } else {
        dict.set("Annots", Object::Array(annots));
    }
    Ok(())
}

/// QuadPoints ordered `[UL, UR, LL, LR]` along the page's displayed orientation
/// (ISO 32000-1 §12.5.6.10) so rotated pages draw natural highlight caps while
/// preserving the exact `[x0, y0, x1, y1]` axis-aligned envelope.
fn quad_for_rect(r: [f32; 4], rotation: u16) -> [f32; 8] {
    match rotation % 360 {
        90 => [r[0], r[1], r[0], r[3], r[2], r[1], r[2], r[3]],
        180 => [r[2], r[1], r[0], r[1], r[2], r[3], r[0], r[3]],
        270 => [r[2], r[3], r[2], r[1], r[0], r[3], r[0], r[1]],
        _ => [r[0], r[3], r[2], r[3], r[0], r[1], r[2], r[1]],
    }
}

/// Build an explicit `/AP << /N <Form XObject> >>` stream so PDF viewers that
/// do not synthesize annotation appearances (QuickLook, lightweight Linux
/// viewers, print pipelines) still render crisp multiply-blended highlights and
/// stroked region boxes.
fn build_appearance_stream(
    doc: &mut Document,
    kind: Kind,
    bounds: [f32; 4],
    rects: &[[f32; 4]],
    rgb: [f32; 3],
) -> ObjectId {
    let w = (bounds[2] - bounds[0]).max(0.01);
    let h = (bounds[3] - bounds[1]).max(0.01);
    let [cr, cg, cb] = [
        rgb[0].clamp(0.0, 1.0),
        rgb[1].clamp(0.0, 1.0),
        rgb[2].clamp(0.0, 1.0),
    ];
    let mut ops = String::new();
    let resources = match kind {
        Kind::Highlight => {
            ops.push_str(&format!("q /GS0 gs {cr:.4} {cg:.4} {cb:.4} rg "));
            for r in rects {
                let x = r[0] - bounds[0];
                let y = r[1] - bounds[1];
                let rw = (r[2] - r[0]).max(0.01);
                let rh = (r[3] - r[1]).max(0.01);
                ops.push_str(&format!("{x:.3} {y:.3} {rw:.3} {rh:.3} re "));
            }
            ops.push_str("f Q");
            let gs = dictionary! {
                "Type" => "ExtGState",
                "BM" => "Multiply",
                "ca" => Object::Real(0.45),
                "CA" => Object::Real(0.45),
            };
            dictionary! {
                "ExtGState" => dictionary! { "GS0" => gs },
            }
        }
        Kind::Square => {
            ops.push_str(&format!("q 1.5 w {cr:.4} {cg:.4} {cb:.4} RG "));
            for r in rects {
                let x = (r[0] - bounds[0]) + 0.75;
                let y = (r[1] - bounds[1]) + 0.75;
                let rw = (r[2] - r[0] - 1.5).max(0.01);
                let rh = (r[3] - r[1] - 1.5).max(0.01);
                ops.push_str(&format!("{x:.3} {y:.3} {rw:.3} {rh:.3} re S "));
            }
            ops.push('Q');
            dictionary! {}
        }
    };
    let form_dict = dictionary! {
        "Type" => "XObject",
        "Subtype" => "Form",
        "FormType" => 1,
        "BBox" => vec![
            Object::Real(0.0),
            Object::Real(0.0),
            Object::Real(w),
            Object::Real(h),
        ],
        "Resources" => resources,
    };
    doc.add_object(Stream::new(form_dict, ops.into_bytes()))
}

/// Objects changed while annotating, each as it was before its first change
/// (deleted objects included), so an incremental update can carry exactly
/// what changed and the base document can be put back as it was.
pub(crate) type Originals = std::collections::HashMap<ObjectId, Object>;

fn record_original(doc: &Document, id: ObjectId, originals: &mut Originals) {
    if let Some(obj) = doc.objects.get(&id) {
        originals.entry(id).or_insert_with(|| obj.clone());
    }
}

/// The ids of an annotation and of its appearance streams.
fn annot_tree_ids(doc: &Document, annot: &Object, out: &mut std::collections::HashSet<ObjectId>) {
    let Object::Reference(annot_id) = annot else {
        return;
    };
    if let Ok(dict) = doc.get_dictionary(*annot_id) {
        if let Ok(ap_obj) = dict.get(b"AP") {
            let ap_dict = match ap_obj {
                Object::Reference(id) => {
                    out.insert(*id);
                    doc.get_dictionary(*id).ok()
                }
                Object::Dictionary(d) => Some(d),
                _ => None,
            };
            if let Some(d) = ap_dict {
                for (_, v) in d.iter() {
                    if let Object::Reference(stream_id) = v {
                        out.insert(*stream_id);
                    }
                }
            }
        }
    }
    out.insert(*annot_id);
}

fn refers_to_any(obj: &Object, ids: &std::collections::HashSet<ObjectId>) -> bool {
    match obj {
        Object::Reference(r) => ids.contains(r),
        Object::Array(a) => a.iter().any(|o| refers_to_any(o, ids)),
        Object::Dictionary(d) => d.iter().any(|(_, v)| refers_to_any(v, ids)),
        Object::Stream(s) => s.dict.iter().any(|(_, v)| refers_to_any(v, ids)),
        _ => false,
    }
}

/// Remove every reference to `ids`: array elements go, dictionary entries go.
fn strip_refs(obj: &mut Object, ids: &std::collections::HashSet<ObjectId>) {
    let strip_dict = |d: &mut Dictionary| {
        let keys: Vec<Vec<u8>> = d
            .iter()
            .filter(|(_, v)| matches!(v, Object::Reference(r) if ids.contains(r)))
            .map(|(k, _)| k.clone())
            .collect();
        for k in keys {
            d.remove(&k);
        }
        for (_, v) in d.iter_mut() {
            strip_refs(v, ids);
        }
    };
    match obj {
        Object::Array(a) => {
            a.retain(|o| !matches!(o, Object::Reference(r) if ids.contains(r)));
            for o in a.iter_mut() {
                strip_refs(o, ids);
            }
        }
        Object::Dictionary(d) => strip_dict(d),
        Object::Stream(s) => strip_dict(&mut s.dict),
        _ => {}
    }
}

/// Delete annotations and their appearance streams, and every reference to
/// them anywhere in the document — a Popup's `/Parent`, a reply's `/IRT`, a
/// structure tree `OBJR`, an AcroForm `/Fields` entry — recording each object
/// touched in `originals` (43).
///
/// `lopdf::Document::delete_object` edits the same referencing objects but
/// says nothing of which, so an incremental update built after it left them
/// out: the update's page no longer listed the annotation while the file still
/// referenced it from everywhere else.
fn delete_annot_trees(doc: &mut Document, annots: &[Object], originals: &mut Originals) {
    let mut ids = std::collections::HashSet::new();
    for a in annots {
        annot_tree_ids(doc, a, &mut ids);
    }
    if ids.is_empty() {
        return;
    }
    let referencing: Vec<ObjectId> = doc
        .objects
        .iter()
        .filter(|(oid, obj)| !ids.contains(*oid) && refers_to_any(obj, &ids))
        .map(|(oid, _)| *oid)
        .collect();
    for oid in referencing {
        record_original(doc, oid, originals);
        if let Some(obj) = doc.objects.get_mut(&oid) {
            strip_refs(obj, &ids);
        }
    }
    for id in ids {
        if let Some(obj) = doc.objects.remove(&id) {
            originals.entry(id).or_insert(obj);
        }
    }
}

/// Annotate `doc` in memory; returns how many annotations were written.
#[cfg(test)]
pub fn annotate_document(
    doc: &mut Document,
    annotations: &[AnnotationIn],
    now: u64,
) -> Result<usize, String> {
    annotate_document_tracked(doc, annotations, now, false, &mut Originals::new())
}

/// `annotate_document`, recording every pre-existing object it changes or
/// deletes in `originals`. New objects get ids above the document's `max_id`.
///
/// `keep_earlier`: the app could not read back what an earlier export wrote, so
/// it stays in the copy beside what is written now, rather than being lost (52.0).
fn annotate_document_tracked(
    doc: &mut Document,
    annotations: &[AnnotationIn],
    now: u64,
    keep_earlier: bool,
    originals: &mut Originals,
) -> Result<usize, String> {
    if annotations.len() > MAX_ANNOTATIONS {
        return Err("Too many annotations".into());
    }
    let pages: BTreeMap<u32, ObjectId> = doc.get_pages();
    let date = pdf_date(now);

    // What PageWise wrote last time goes first, on every page — including its
    // indirect annotation and `/AP` stream objects so re-exports never bloat.
    let mut removed_all = Vec::new();
    for &page in pages.values() {
        let before = annots_of(doc, page);
        if before.is_empty() {
            continue;
        }
        let mut kept = Vec::with_capacity(before.len());
        let mut removed = Vec::new();
        for a in before {
            if !keep_earlier && is_ours(doc, &a) {
                removed.push(a);
            } else {
                kept.push(a);
            }
        }
        if !removed.is_empty() {
            record_original(doc, page, originals);
            set_annots(doc, page, kept)?;
            removed_all.extend(removed);
        }
    }
    // One pass over the document for all of them.
    delete_annot_trees(doc, &removed_all, originals);

    let mut written = 0;
    let mut by_page: BTreeMap<ObjectId, Vec<Object>> = BTreeMap::new();
    for a in annotations {
        let Some(&page) = pages.get(&a.page) else {
            continue;
        };
        let view = visible_box(doc, page);
        let rotation = inherited_rotation(doc, page);
        let rects: Vec<[f32; 4]> = a
            .rects
            .iter()
            .take(MAX_RECTS)
            .filter_map(|r| absolute(r, a.frame, a.kind, view, rotation))
            .collect();
        if rects.is_empty() {
            continue;
        }
        let bounds = rects
            .iter()
            .fold([f32::MAX, f32::MAX, f32::MIN, f32::MIN], |b, r| {
                [
                    b[0].min(r[0]),
                    b[1].min(r[1]),
                    b[2].max(r[2]),
                    b[3].max(r[3]),
                ]
            });
        let quads: Vec<Object> = rects
            .iter()
            .flat_map(|r| quad_for_rect(*r, rotation))
            .map(Object::Real)
            .collect();
        let ap_stream = build_appearance_stream(doc, a.kind, bounds, &rects, a.color);
        let color: Vec<Object> = a
            .color
            .iter()
            .map(|c| Object::Real(c.clamp(0.0, 1.0)))
            .collect();
        let contents: String = a.contents.chars().take(MAX_CONTENTS).collect();
        let id: String =
            a.id.chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .take(64)
                .collect();
        let mut dict: Dictionary = dictionary! {
            "Type" => "Annot",
            "Rect" => bounds.iter().map(|v| Object::Real(*v)).collect::<Vec<_>>(),
            "C" => color,
            "F" => 4,
            "P" => page,
            "AP" => dictionary! { "N" => ap_stream },
            "NM" => text_string(&format!("{NM_PREFIX}{id}")),
            "T" => text_string(&a.author),
            "Subj" => text_string(&a.subject),
            "Contents" => text_string(&contents),
            "M" => text_string(&date),
            "CreationDate" => text_string(&date),
        };
        match a.kind {
            Kind::Highlight => {
                dict.set("Subtype", Object::Name(b"Highlight".to_vec()));
                dict.set("QuadPoints", quads);
                dict.set("CA", Object::Real(0.45));
            }
            Kind::Square => {
                dict.set("Subtype", Object::Name(b"Square".to_vec()));
                dict.set("BS", dictionary! { "W" => Object::Real(1.5) });
            }
        }
        let annot = doc.add_object(dict);
        by_page
            .entry(page)
            .or_default()
            .push(Object::Reference(annot));
        written += 1;
    }

    for (page, added) in by_page {
        let mut annots = annots_of(doc, page);
        annots.extend(added);
        record_original(doc, page, originals);
        set_annots(doc, page, annots)?;
    }
    Ok(written)
}

fn ensure_decrypted(doc: &mut Document, password: Option<&str>) -> Result<(), String> {
    if doc.is_encrypted() {
        let _ = doc.decrypt("");
    }
    if doc.is_encrypted() {
        if let Some(pw) = password {
            let _ = doc.decrypt(pw);
        }
    }
    if doc.is_encrypted() {
        return Err(doc_check::coded(
            doc_check::PDF_ENCRYPTED,
            "PDF requires a password",
        ));
    }
    Ok(())
}

/// Annotate a PDF byte buffer in memory, returning `(pdf_bytes, count_written)`.
#[allow(dead_code)]
pub fn annotate_bytes(
    bytes: &[u8],
    annotations: &[AnnotationIn],
) -> Result<(Vec<u8>, usize), String> {
    annotate_bytes_with_password(bytes, annotations, None)
}

fn load_annotated_doc(
    bytes: &[u8],
    annotations: &[AnnotationIn],
    password: Option<&str>,
    keep_earlier: bool,
) -> Result<(Document, usize), String> {
    let pw_str = password.unwrap_or("").to_string();
    let mut doc =
        Document::load_mem_with_options(bytes, crate::inspect::bounded_load_options(Some(pw_str)))
            .or_else(|_| {
                Document::load_mem_with_options(bytes, crate::inspect::bounded_load_options(None))
            })
            .map_err(|e| {
                if bytes.windows(8).any(|w| w == b"/Encrypt") {
                    doc_check::coded(doc_check::PDF_ENCRYPTED, "PDF requires a password")
                } else {
                    format!("Failed to read PDF: {e}")
                }
            })?;
    ensure_decrypted(&mut doc, password)?;
    doc.trailer.remove(b"Encrypt");
    doc.encryption_state = None;
    let written = annotate_document_tracked(
        &mut doc,
        annotations,
        unix_now(),
        keep_earlier,
        &mut Originals::new(),
    )?;
    Ok((doc, written))
}

pub fn annotate_bytes_with_password(
    bytes: &[u8],
    annotations: &[AnnotationIn],
    password: Option<&str>,
) -> Result<(Vec<u8>, usize), String> {
    let mut out = Vec::new();
    let written = save_annotated(bytes, annotations, password, false, &mut out)?;
    Ok((out, written))
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// The source, read exactly as its bytes say, when it can take an incremental
/// update: not encrypted — including an owner-password-only file, which lopdf
/// decrypts on load and so reports as not encrypted (`encryption_state` is the
/// tell) — and read through its own cross-reference chain (a
/// zero `xref_start` means lopdf rebuilt the table by scanning, and an update
/// pointing back at it would point at nothing).
fn incremental_base(bytes: &[u8]) -> Option<Document> {
    let doc =
        Document::load_mem_with_options(bytes, crate::inspect::bounded_load_options(None)).ok()?;
    if doc.is_encrypted()
        || doc.encryption_state.is_some()
        || doc.trailer.get(b"Encrypt").is_ok()
        || doc.xref_start == 0
    {
        return None;
    }
    Some(doc)
}

/// Annotate `bytes` and write the result to `out`: an incremental update where
/// the source allows one, else the whole document (see the module comment).
/// Returns how many annotations were written.
pub fn save_annotated<W: std::io::Write>(
    bytes: &[u8],
    annotations: &[AnnotationIn],
    password: Option<&str>,
    keep_earlier: bool,
    out: &mut W,
) -> Result<usize, String> {
    if let Some(mut doc) = incremental_base(bytes) {
        // Every pre-existing object annotating changes or deletes is recorded
        // as it was (43) — page dictionaries, and whatever referred to a
        // deleted annotation: Popups, replies, struct tree OBJRs, AcroForm
        // fields — rather than snapshotting only pages and `/Annots` arrays
        // up front and missing the rest. No deep clone of the whole document.
        let prev_max_id = doc.max_id;
        let mut orig_objects = Originals::new();
        let written = annotate_document_tracked(
            &mut doc,
            annotations,
            unix_now(),
            keep_earlier,
            &mut orig_objects,
        )?;
        let new_max_id = doc.max_id;
        let mut changed: Vec<(ObjectId, Object)> = Vec::new();
        // Collect newly created annotation objects (`id.0 > prev_max_id`).
        let new_ids: Vec<ObjectId> = doc
            .objects
            .keys()
            .copied()
            .filter(|id| id.0 > prev_max_id)
            .collect();
        for id in new_ids {
            if let Some(obj) = doc.objects.remove(&id) {
                changed.push((id, obj));
            }
        }
        // Changed objects go in the update; every recorded object, deleted
        // ones included, is put back so `doc` is the base revision again.
        // A deleted object needs no entry: nothing in the update refers to it.
        for (id, orig) in orig_objects {
            if id.0 > prev_max_id {
                continue;
            }
            if let Some(cur) = doc.objects.get(&id) {
                if cur != &orig {
                    changed.push((id, cur.clone()));
                }
            }
            doc.objects.insert(id, orig);
        }
        doc.max_id = prev_max_id;

        let mut update = IncrementalDocument::create_from(bytes.to_vec(), doc);
        update.new_document.objects.extend(changed);
        update.new_document.max_id = new_max_id;
        // The update's own section is a plain table or stream; a hybrid file's
        // pointer to its old stream belongs to the revision that has one.
        update.new_document.trailer.remove(b"XRefStm");
        update
            .save_to(out)
            .map_err(|e| format!("Failed to write PDF: {e}"))?;
        return Ok(written);
    }
    let (mut doc, written) = load_annotated_doc(bytes, annotations, password, keep_earlier)?;
    doc.save_to(out)
        .map_err(|e| format!("Failed to write PDF: {e}"))?;
    Ok(written)
}

/// Load `src`, annotate it, and save the result to `out`.
#[allow(dead_code)]
pub fn annotate_file(
    src: &Path,
    out: &Path,
    annotations: &[AnnotationIn],
) -> Result<usize, String> {
    annotate_file_checked(src, out, annotations, None, false)
}

/// Stamp-locked variant of [`annotate_file`]: when `expected_stamp` is supplied,
/// reads from the matching in-memory snapshot (preventing split-brain coordinate
/// drift if `src` changed on disk) and streams `save_to` directly through a
/// `BufWriter` without buffering an extra whole-PDF `Vec<u8>` in RAM (30.0).
pub fn annotate_file_checked(
    src: &Path,
    out: &Path,
    annotations: &[AnnotationIn],
    expected_stamp: Option<&str>,
    keep_earlier: bool,
) -> Result<usize, String> {
    use std::io::{BufWriter, Write};
    let pw = doc_check::session_password(src);
    let src_arc = crate::inspect::cached_pdf_for_stamp(src, expected_stamp)?;

    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let parent = out.parent().unwrap_or_else(|| Path::new("."));
    let (tmp, file) = crate::fs_atomic::create_temp_file(parent, &SEQ, 1u64 << 40, false)
        .map_err(|e| format!("Failed to write PDF: {e}"))?;
    // Annotating can fail on the source itself (a password it needs): that
    // message is passed on as it is, coded, and the temporary file goes.
    let mut written = 0;
    let mut annotate_error: Option<String> = None;
    let commit = (|| -> std::io::Result<()> {
        let saved = (|| -> std::io::Result<()> {
            let mut writer = BufWriter::new(file);
            match save_annotated(
                src_arc.as_slice(),
                annotations,
                pw.as_deref(),
                keep_earlier,
                &mut writer,
            ) {
                Ok(n) => written = n,
                Err(e) => {
                    annotate_error = Some(e);
                    return Err(std::io::Error::other("annotate"));
                }
            }
            writer.flush()?;
            let inner = writer.into_inner().map_err(|e| e.into_error())?;
            crate::fs_atomic::sync_file(&inner)
        })();
        saved?;
        crate::fs_atomic::commit_temp(&tmp, out)
    })();
    commit.map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        annotate_error
            .take()
            .unwrap_or_else(|| format!("Failed to write PDF: {e}"))
    })?;
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> std::path::PathBuf {
        let local = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name);
        if local.exists() {
            return local;
        }
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../src-tauri/tests/fixtures")
            .join(name)
    }

    fn annot(id: &str, page: u32, frame: Frame, rect: Rect, contents: &str) -> AnnotationIn {
        AnnotationIn {
            kind: Kind::Highlight,
            id: id.into(),
            page,
            rects: vec![rect],
            frame,
            contents: contents.into(),
            author: "PageWise".into(),
            subject: "Finding".into(),
            color: [0.55, 0.36, 0.96],
        }
    }

    fn page_annots(doc: &Document, page: u32) -> Vec<Dictionary> {
        let id = doc.get_pages()[&page];
        annots_of(doc, id)
            .iter()
            .filter_map(|a| match a {
                Object::Reference(r) => doc.get_dictionary(*r).ok().cloned(),
                Object::Dictionary(d) => Some(d.clone()),
                _ => None,
            })
            .collect()
    }

    fn reals(o: &Object) -> Vec<f32> {
        o.as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_float().unwrap())
            .collect()
    }

    #[test]
    fn writes_a_highlight_with_quad_points_and_contents() {
        let _cache = crate::inspect::tests::shared_cache();
        let mut doc = Document::load(fixture("text-pages.pdf")).unwrap();
        let r = Rect {
            x: 72.0,
            y: 640.0,
            width: 330.0,
            height: 12.0,
        };
        let n =
            annotate_document(&mut doc, &[annot("a1", 2, Frame::Pdf, r, "负责：乙方")], 0).unwrap();
        assert_eq!(n, 1);
        let annots = page_annots(&doc, 2);
        assert_eq!(annots.len(), 1);
        let a = &annots[0];
        assert_eq!(a.get(b"Subtype").unwrap().as_name().unwrap(), b"Highlight");
        // Reaching 0.29 of the line below the baseline, for descenders & subscripts.
        assert_eq!(
            reals(a.get(b"QuadPoints").unwrap()),
            vec![72.0, 652.0, 402.0, 652.0, 72.0, 636.52, 402.0, 636.52]
        );
        // Non-ASCII contents travel as UTF-16BE with a byte-order mark.
        let Object::String(bytes, _) = a.get(b"Contents").unwrap() else {
            panic!()
        };
        assert_eq!(&bytes[..2], &[0xFE, 0xFF]);
        assert!(page_annots(&doc, 1).is_empty());
    }

    #[test]
    fn places_a_view_frame_mark_from_the_visible_box() {
        let _cache = crate::inspect::tests::shared_cache();
        // CropBox [100 100 512 692]: a mark 10pt in from the visible top-left.
        let mut doc = Document::load(fixture("cropped.pdf")).unwrap();
        let r = Rect {
            x: 10.0,
            y: 10.0,
            width: 50.0,
            height: 12.0,
        };
        annotate_document(&mut doc, &[annot("m1", 1, Frame::View, r, "note")], 0).unwrap();
        // The fixture carries a link of its own; this is the one just written.
        let annots = page_annots(&doc, 1);
        let a = annots
            .iter()
            .find(|a| a.get(b"Subtype").unwrap().as_name().unwrap() == b"Highlight")
            .unwrap();
        assert_eq!(
            reals(a.get(b"Rect").unwrap()),
            vec![110.0, 670.0, 160.0, 682.0]
        );
    }

    #[test]
    fn re_export_replaces_its_own_annotations_and_keeps_others() {
        let _cache = crate::inspect::tests::shared_cache();
        let mut doc = Document::load(fixture("text-pages.pdf")).unwrap();
        let page = doc.get_pages()[&1];
        // Someone else's note, already in the file.
        let foreign = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Text", "Rect" => vec![0.into(), 0.into(), 10.into(), 10.into()],
            "Contents" => Object::string_literal("theirs"),
        });
        set_annots(&mut doc, page, vec![Object::Reference(foreign)]).unwrap();
        let r = Rect {
            x: 72.0,
            y: 660.0,
            width: 100.0,
            height: 12.0,
        };
        annotate_document(&mut doc, &[annot("a", 1, Frame::Pdf, r, "one")], 0).unwrap();
        annotate_document(
            &mut doc,
            &[
                annot("a", 1, Frame::Pdf, r, "two"),
                annot("b", 1, Frame::Pdf, r, "three"),
            ],
            0,
        )
        .unwrap();
        let annots = page_annots(&doc, 1);
        assert_eq!(annots.len(), 3, "their note, and this export's two");
        let subtypes: Vec<_> = annots
            .iter()
            .map(|a| a.get(b"Subtype").unwrap().as_name().unwrap().to_vec())
            .collect();
        assert_eq!(
            subtypes
                .iter()
                .filter(|s| s.as_slice() == b"Highlight")
                .count(),
            2
        );
    }

    /// The app could not read an earlier export's annotations back (too many, a
    /// page that failed): what is written now goes beside them (52.0: a copy a
    /// colleague had marked fifty times came out with one mark).
    #[test]
    fn what_was_not_read_back_is_kept_and_what_another_signed_is_theirs() {
        let _cache = crate::inspect::tests::shared_cache();
        let src = std::fs::read(fixture("text-pages.pdf")).unwrap();
        let r = Rect {
            x: 72.0,
            y: 640.0,
            width: 120.0,
            height: 12.0,
        };
        let many: Vec<_> = (0..50)
            .map(|i| annot(&format!("m{i}"), 1, Frame::Pdf, r, "theirs"))
            .collect();
        let (first, _) = annotate_bytes(&src, &many).unwrap();
        assert!(!has_evidence(src.as_slice()).unwrap());
        assert!(has_evidence(first.as_slice()).unwrap());
        let mine = [annot("mine", 1, Frame::Pdf, r, "mine")];
        let count = |bytes: &[u8]| page_annots(&Document::load_mem(bytes).unwrap(), 1).len();
        let mut kept = Vec::new();
        save_annotated(&first, &mine, None, true, &mut kept).unwrap();
        assert_eq!(count(&kept), 51);
        let mut replaced = Vec::new();
        save_annotated(&first, &mine, None, false, &mut replaced).unwrap();
        assert_eq!(count(&replaced), 1);

        // Another program re-signed one: the app shows it as that person's note.
        let mut doc = Document::load_mem(&first).unwrap();
        let page = doc.get_pages()[&1];
        let Object::Reference(id) = annots_of(&doc, page)[0] else {
            panic!("an indirect annotation")
        };
        doc.get_dictionary_mut(id)
            .unwrap()
            .set("T", text_string("王芳"));
        annotate_document(&mut doc, &mine, 0).unwrap();
        assert_eq!(page_annots(&doc, 1).len(), 2);
    }

    #[test]
    fn evidence_is_found_across_a_slice_boundary() {
        let mut bytes = vec![b' '; 1024 * 1024 - 4];
        bytes.extend(b"(pagewise-m-1)");
        assert!(has_evidence(bytes.as_slice()).unwrap());
        bytes.truncate(1024 * 1024 + 2);
        assert!(!has_evidence(bytes.as_slice()).unwrap());
    }

    #[test]
    fn skips_what_cannot_be_placed() {
        let _cache = crate::inspect::tests::shared_cache();
        let mut doc = Document::load(fixture("text-pages.pdf")).unwrap();
        let bad = Rect {
            x: f32::NAN,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        };
        let good = Rect {
            x: 72.0,
            y: 660.0,
            width: 100.0,
            height: 12.0,
        };
        let n = annotate_document(
            &mut doc,
            &[
                annot("x", 1, Frame::Pdf, bad, ""),
                annot("y", 99, Frame::Pdf, good, ""),
            ],
            0,
        )
        .unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn round_trips_through_a_saved_file() {
        let _cache = crate::inspect::tests::shared_cache();
        let out =
            std::env::temp_dir().join(format!("pagewise-annotate-{}.pdf", std::process::id()));
        let r = Rect {
            x: 72.0,
            y: 640.0,
            width: 330.0,
            height: 12.0,
        };
        let n = annotate_file(
            &fixture("text-pages.pdf"),
            &out,
            &[annot("rt", 3, Frame::Pdf, r, "claim")],
        )
        .unwrap();
        assert_eq!(n, 1);
        let back = Document::load(&out).unwrap();
        assert_eq!(page_annots(&back, 3).len(), 1);
        std::fs::remove_file(out).unwrap();
    }

    #[test]
    fn a_region_is_outlined_not_washed() {
        let _cache = crate::inspect::tests::shared_cache();
        let mut doc = Document::load(fixture("text-pages.pdf")).unwrap();
        let mut a = annot(
            "r",
            1,
            Frame::Pdf,
            Rect {
                x: 72.0,
                y: 400.0,
                width: 200.0,
                height: 100.0,
            },
            "figure",
        );
        a.kind = Kind::Square;
        annotate_document(&mut doc, &[a], 0).unwrap();
        let d = &page_annots(&doc, 1)[0];
        assert_eq!(d.get(b"Subtype").unwrap().as_name().unwrap(), b"Square");
        assert!(d.get(b"QuadPoints").is_err());
    }

    #[test]
    fn dates_are_pdf_dates() {
        let _cache = crate::inspect::tests::shared_cache();
        assert_eq!(pdf_date(0), "D:19700101000000Z");
        assert_eq!(pdf_date(1_790_000_000), "D:20260921141320Z");
        assert_eq!(pdf_date(951_782_400), "D:20000229000000Z");
    }

    #[test]
    fn a_file_named_like_the_old_temp_is_left_alone() {
        let _cache = crate::inspect::tests::shared_cache();
        // 21.1.1 and before saved through `<out>.pdf.partial` with
        // `File::create`: a reader's file of that name was truncated and
        // renamed away (21.1.2).
        let dir = std::env::temp_dir().join(format!("pagewise-annotate-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let theirs = dir.join("out.pdf.partial");
        std::fs::write(&theirs, b"the reader's own file").unwrap();
        let out = dir.join("out.pdf");
        annotate_file(&fixture("text-pages.pdf"), &out, &[]).expect("annotate");
        assert_eq!(std::fs::read(&theirs).unwrap(), b"the reader's own file");
        assert!(std::fs::read(&out).unwrap().starts_with(b"%PDF"));
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temp files left: {leftovers:?}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn owner_only_encrypted_pdf_can_be_annotated_while_user_encrypted_is_refused() {
        let _cache = crate::inspect::tests::shared_cache();
        let owner_bytes = std::fs::read(fixture("encrypted-owner-only.pdf")).unwrap();
        let r = Rect {
            x: 72.0,
            y: 640.0,
            width: 120.0,
            height: 12.0,
        };
        let (out, n) =
            annotate_bytes(&owner_bytes, &[annot("own", 1, Frame::Pdf, r, "verified")]).unwrap();
        assert_eq!(n, 1);
        let reopened = Document::load_mem(&out).unwrap();
        assert_eq!(page_annots(&reopened, 1).len(), 1);

        let user_bytes = std::fs::read(fixture("encrypted.pdf")).unwrap();
        let err = annotate_bytes(&user_bytes, &[annot("enc", 1, Frame::Pdf, r, "x")]).unwrap_err();
        assert!(err.starts_with(doc_check::PDF_ENCRYPTED), "{err}");

        // Session-unlocked user-encrypted PDF exports a clean, unencrypted annotated copy.
        let (unlocked_out, unlocked_n) = annotate_bytes_with_password(
            &user_bytes,
            &[annot("enc-ok", 1, Frame::Pdf, r, "unlocked note")],
            Some("secret"),
        )
        .expect("session password unlocks and exports");
        assert_eq!(unlocked_n, 1);
        let unlocked_reopened =
            Document::load_mem(&unlocked_out).expect("reopens without password");
        assert!(!unlocked_reopened.is_encrypted());
        assert_eq!(page_annots(&unlocked_reopened, 1).len(), 1);
    }

    #[test]
    fn view_frame_marks_do_not_double_rotate() {
        let _cache = crate::inspect::tests::shared_cache();
        let view = [100.0, 100.0, 512.0, 692.0];
        let r = Rect {
            x: 10.0,
            y: 20.0,
            width: 50.0,
            height: 12.0,
        };
        assert_eq!(
            absolute(&r, Frame::View, Kind::Square, view, 0),
            Some([110.0, 660.0, 160.0, 672.0])
        );
    }

    #[test]
    fn pdf_highlights_extend_descent_for_short_words_and_rotated_pages() {
        let _cache = crate::inspect::tests::shared_cache();
        let view = [0.0, 0.0, 612.0, 792.0];
        // Short 2-letter word ("of"): width < height still gets full baseline descent.
        let short = Rect {
            x: 100.0,
            y: 500.0,
            width: 8.0,
            height: 10.0,
        };
        assert_eq!(
            absolute(&short, Frame::Pdf, Kind::Highlight, view, 0),
            Some([100.0, 500.0 - 10.0 * DESCENT, 108.0, 510.0])
        );
        // Rotated /Rotate 90 and /Rotate 270 extend along the baseline's perpendicular X axis.
        let rot = Rect {
            x: 200.0,
            y: 300.0,
            width: 10.0,
            height: 40.0,
        };
        assert_eq!(
            absolute(&rot, Frame::Pdf, Kind::Highlight, view, 90),
            Some([200.0, 300.0, 200.0 + 10.0 * (1.0 + DESCENT), 340.0])
        );
        assert_eq!(
            absolute(&rot, Frame::Pdf, Kind::Highlight, view, 270),
            Some([200.0 - 10.0 * DESCENT, 300.0, 210.0, 340.0])
        );
        // Portrait-stream page turned via `/Rotate 90` or `/Rotate 270` (`rotated.pdf`):
        // horizontal lines (`width: 290, height: 11`) must extend descent along Y, NOT +84pt along X!
        let portrait_line = Rect {
            x: 72.0,
            y: 720.0,
            width: 290.0,
            height: 11.0,
        };
        assert_eq!(
            absolute(&portrait_line, Frame::Pdf, Kind::Highlight, view, 90),
            Some([72.0, 720.0 - 11.0 * DESCENT, 362.0, 731.0])
        );
        assert_eq!(
            absolute(&portrait_line, Frame::Pdf, Kind::Highlight, view, 270),
            Some([72.0, 720.0 - 11.0 * DESCENT, 362.0, 731.0])
        );
    }

    #[test]
    fn writes_ap_appearance_and_deletes_orphan_objects_on_re_export() {
        let _cache = crate::inspect::tests::shared_cache();
        let mut doc = Document::load(fixture("text-pages.pdf")).unwrap();
        let r = Rect {
            x: 72.0,
            y: 640.0,
            width: 120.0,
            height: 12.0,
        };
        annotate_document(&mut doc, &[annot("ap1", 1, Frame::Pdf, r, "first")], 0).unwrap();
        let count_after_first = doc.objects.len();
        let first_annot = &page_annots(&doc, 1)[0];
        let ap = first_annot.get(b"AP").unwrap().as_dict().unwrap();
        let ap_ref = ap.get(b"N").unwrap().as_reference().unwrap();
        assert!(doc.get_object(ap_ref).is_ok());

        // Re-exporting 1 annotation replaces both the Annot dict and its /AP stream
        // without accumulating dead objects in `doc.objects`.
        annotate_document(&mut doc, &[annot("ap1", 1, Frame::Pdf, r, "second")], 0).unwrap();
        assert!(
            doc.get_object(ap_ref).is_err(),
            "old /AP stream should be deleted"
        );
        assert_eq!(
            doc.objects.len(),
            count_after_first,
            "object count should stay flat on re-export"
        );
    }

    // 35.0: the export is the source's bytes plus an incremental update.

    #[test]
    fn export_keeps_the_source_bytes_and_appends_an_update() {
        let _cache = crate::inspect::tests::shared_cache();
        let src = std::fs::read(fixture("text-pages.pdf")).unwrap();
        let r = Rect {
            x: 72.0,
            y: 640.0,
            width: 120.0,
            height: 12.0,
        };
        let (out, written) =
            annotate_bytes(&src, &[annot("inc1", 1, Frame::Pdf, r, "kept")]).unwrap();
        assert_eq!(written, 1);
        // Every byte a signature over the source could cover is still there, unchanged.
        assert!(out.len() > src.len());
        assert_eq!(
            &out[..src.len()],
            &src[..],
            "the source must be a prefix of the export"
        );
        // The update is the change, not a second copy of the file.
        assert!(
            out.len() - src.len() < src.len(),
            "the appended update should be smaller than the file"
        );
        let back = Document::load_mem(&out).unwrap();
        let annots = page_annots(&back, 1);
        assert_eq!(annots.len(), 1);
        assert_eq!(
            annots[0].get(b"Contents").unwrap().as_str().unwrap(),
            b"kept"
        );
    }

    #[test]
    fn re_exporting_an_export_replaces_its_annotations_in_a_second_update() {
        let _cache = crate::inspect::tests::shared_cache();
        let src = std::fs::read(fixture("text-pages.pdf")).unwrap();
        let r = Rect {
            x: 72.0,
            y: 640.0,
            width: 120.0,
            height: 12.0,
        };
        let (first, _) = annotate_bytes(&src, &[annot("a", 1, Frame::Pdf, r, "first")]).unwrap();
        let (second, _) =
            annotate_bytes(&first, &[annot("a", 1, Frame::Pdf, r, "second")]).unwrap();
        assert_eq!(&second[..first.len()], &first[..]);
        let back = Document::load_mem(&second).unwrap();
        let annots = page_annots(&back, 1);
        assert_eq!(
            annots.len(),
            1,
            "the earlier PageWise annotation is replaced, not stacked"
        );
        assert_eq!(
            annots[0].get(b"Contents").unwrap().as_str().unwrap(),
            b"second"
        );
    }

    #[test]
    fn an_encrypted_source_is_written_whole_and_decrypted_as_before() {
        let _cache = crate::inspect::tests::shared_cache();
        let src = std::fs::read(fixture("encrypted-owner-only.pdf")).unwrap();
        let r = Rect {
            x: 72.0,
            y: 640.0,
            width: 120.0,
            height: 12.0,
        };
        let (out, written) = annotate_bytes(&src, &[annot("e", 1, Frame::Pdf, r, "x")]).unwrap();
        assert_eq!(written, 1);
        assert!(
            !out.starts_with(&src),
            "no incremental update over an encrypted source"
        );
        let back = Document::load_mem(&out).unwrap();
        assert!(!back.is_encrypted());
    }

    #[test]
    fn a_source_with_xref_and_object_streams_takes_an_update() {
        // A real-world file from the eval corpus (`npm run eval:fetch`): cross-reference
        // and object streams, which none of the fixtures use. Skipped without it.
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../eval/corpus/fetched/geobase-data-model.pdf");
        let Ok(src) = std::fs::read(&path) else {
            return;
        };
        let _cache = crate::inspect::tests::shared_cache();
        let r = Rect {
            x: 72.0,
            y: 600.0,
            width: 120.0,
            height: 12.0,
        };
        let (out, written) =
            annotate_bytes(&src, &[annot("x", 1, Frame::Pdf, r, "streams")]).unwrap();
        assert_eq!(written, 1);
        assert_eq!(&out[..src.len()], &src[..]);
        let back = Document::load_mem(&out).unwrap();
        assert!(page_annots(&back, 1).iter().any(|a| a
            .get(b"Contents")
            .ok()
            .and_then(|c| c.as_str().ok())
            == Some(b"streams".as_slice())));
        let scratch = std::env::var("PAGEWISE_EXPORT_SAMPLE").ok();
        if let Some(p) = scratch {
            std::fs::write(p, &out).unwrap();
        }
    }

    /// Re-exporting deletes the earlier PageWise annotation; everything that
    /// referred to it — a Popup's `/Parent`, a reply's `/IRT`, an AcroForm
    /// `/Fields` entry — must change in the same incremental update (43: only
    /// the page did, so the file still pointed at the deleted annotation).
    #[test]
    fn re_export_updates_popups_replies_and_form_fields_of_a_deleted_annotation() {
        let _cache = crate::inspect::tests::shared_cache();
        let src = std::fs::read(fixture("text-pages.pdf")).unwrap();
        let r = Rect {
            x: 72.0,
            y: 640.0,
            width: 120.0,
            height: 12.0,
        };
        let (first, _) = annotate_bytes(&src, &[annot("a", 1, Frame::Pdf, r, "first")]).unwrap();

        // Another reader adds a popup and a reply to it, and a form lists it.
        let mut doc = Document::load_mem(&first).unwrap();
        let page = doc.get_pages()[&1];
        let ours = match annots_of(&doc, page).as_slice() {
            [Object::Reference(id)] => *id,
            other => panic!("one PageWise annotation expected, got {other:?}"),
        };
        let popup = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Popup", "Rect" => vec![0.into(), 0.into(), 10.into(), 10.into()],
            "Parent" => ours,
        });
        let reply = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Text", "Rect" => vec![0.into(), 0.into(), 10.into(), 10.into()],
            "IRT" => ours, "Contents" => text_string("a reply"),
        });
        let mut annots = annots_of(&doc, page);
        annots.extend([Object::Reference(popup), Object::Reference(reply)]);
        set_annots(&mut doc, page, annots).unwrap();
        let catalog = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
        doc.get_dictionary_mut(catalog).unwrap().set(
            "AcroForm",
            dictionary! { "Fields" => vec![Object::Reference(ours)] },
        );
        let mut base = Vec::new();
        doc.save_to(&mut base).unwrap();

        let (out, written) =
            annotate_bytes(&base, &[annot("a", 1, Frame::Pdf, r, "second")]).unwrap();
        assert_eq!(written, 1);
        assert_eq!(&out[..base.len()], &base[..], "still an incremental update");

        let back = Document::load_mem(&out).unwrap();
        let page = back.get_pages()[&1];
        let listed = annots_of(&back, page);
        assert!(
            !listed.contains(&Object::Reference(ours)),
            "the page no longer lists it"
        );
        assert!(
            listed.contains(&Object::Reference(popup))
                && listed.contains(&Object::Reference(reply))
        );
        let popup = back.get_dictionary(popup).unwrap();
        assert!(
            popup.get(b"Parent").is_err(),
            "the popup's /Parent went with it: {popup:?}"
        );
        let reply = back.get_dictionary(reply).unwrap();
        assert!(
            reply.get(b"IRT").is_err(),
            "the reply's /IRT went with it: {reply:?}"
        );
        assert_eq!(
            reply.get(b"Contents").unwrap().as_str().unwrap(),
            b"a reply",
            "the reply itself is kept"
        );
        let catalog = back
            .get_dictionary(back.trailer.get(b"Root").unwrap().as_reference().unwrap())
            .unwrap();
        let fields = catalog
            .get(b"AcroForm")
            .unwrap()
            .as_dict()
            .unwrap()
            .get(b"Fields")
            .unwrap()
            .as_array()
            .unwrap();
        assert!(fields.is_empty(), "the form no longer lists it: {fields:?}");
        // Nothing anywhere in the final revision points at the deleted annotation.
        let gone: std::collections::HashSet<ObjectId> = [ours].into();
        for (id, obj) in &back.objects {
            if *id != ours {
                assert!(
                    !refers_to_any(obj, &gone),
                    "{id:?} still refers to it: {obj:?}"
                );
            }
        }
        let ours_now: Vec<_> = page_annots(&back, 1)
            .into_iter()
            .filter(|a| {
                a.get(b"Contents").ok().and_then(|c| c.as_str().ok()) == Some(b"second".as_slice())
            })
            .collect();
        assert_eq!(ours_now.len(), 1);
    }
}
