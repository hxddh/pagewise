//! The document model — PageWise's single view of a PDF.
//!
//! One parse produces everything the app needs: per-page text (Markdown), a
//! chapter outline, hyperlinks and figure boxes. Nothing downstream re-opens
//! the file, so there is exactly one place where a PDF is interpreted.
//!
//! This module is also the containment wall for `pdf-inspector`'s conventions,
//! which are not internally consistent. Measured on 0.1.7:
//!
//! - `PageMarkdown::page` is 0-based, while `pages_needing_ocr` in the same
//!   struct is 1-based.
//! - The region API takes 0-based page indices; the positions API takes a
//!   1-based page filter.
//! - `TextItem` coordinates use PDF's bottom-left origin; region bounding boxes
//!   use a top-left origin.
//!
//! Rather than track which list is in which base, page identity here comes from
//! **array order** — the i-th entry of `pages` is page i+1 — which no upstream
//! renumbering can break. Every page number leaving this module is 1-based.
//!
//! Coordinates are the one convention we cannot normalize: page height lives
//! behind a private helper upstream, so a bottom-left→top-left flip is
//! impossible here. `Link`/`Figure` rects and text runs are therefore emitted
//! in PDF points with a **bottom-left origin**, and the frontend flips them
//! with the page height it already has from pdf.js. `extract_region` takes a
//! **top-left** rect, which is what a viewport selection already is — so that
//! path needs no conversion at all.
//!
//! **Absolute user space, since 13.1.** pdf-inspector releases after 1.17 report
//! positions relative to the page's visible box (CropBox ∩ MediaBox), the
//! frame a renderer draws. pdf.js's `convertToViewportPoint`, which every
//! bottom-left rect here is drawn through, subtracts that box's origin itself,
//! and so do the pdf.js annotations PageWise draws beside these — so a
//! relative rect would be shifted twice on any page whose box does not start
//! at (0, 0). Measured on a page cropped to `[100 100 512 692]`: a line at
//! (150, 600) came back as (50, 500). [`visible_origins`] adds the origin back
//! before anything leaves this module. Region inputs need nothing: the
//! frontend already sends them relative to pdf.js's view box, which is the
//! same box, and the frame 1.25 reads them in.

use pdf_inspector::extractor::{
    extract_text_with_positions_mem, extract_text_with_positions_mem_pages,
};
use pdf_inspector::types::ItemType;
use pdf_inspector::{
    detect_pdf_mem, extract_math_latex_in_regions_mem, extract_pages_markdown_mem,
    extract_structure_elements_mem, extract_tables_in_regions_mem, extract_text_in_regions_mem,
    MathGate, PdfType, PositionFrame, OCR_REASON_NO_TEXT,
};
use serde::{Deserialize, Serialize};

use crate::doc_check;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::SystemTime;

/// Above this page count the positions pass (links/figures) is skipped.
///
/// `pdf-inspector` exposes no cancellation token, so a parse cannot be
/// interrupted once started. Text extraction is worth the wait on any document
/// the user chose to open; the positions pass is an enhancement, and on a
/// document this large it is the one that would be felt.
const POSITIONS_PAGE_LIMIT: usize = 1_000;

/// Upper bound on synthesized outline entries, so a pathological document
/// cannot produce an unbounded IPC payload.
const MAX_OUTLINE_ENTRIES: usize = 1_000;

/// Confidence at or above which a "scanned" verdict is trusted enough to skip
/// text extraction entirely and go straight to vision indexing.
const SCANNED_CONFIDENCE: f32 = 0.9;

/// A rectangle in PDF points.
///
/// For `Link` and `Figure` the origin is **bottom-left** (PDF native, as
/// `TextItem` reports it). For `extract_region` input the origin is
/// **top-left**. See the module docs for why the two differ.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Page {
    /// 1-based.
    pub page: u32,
    /// Markdown. Empty when the page carries no recoverable text layer.
    pub text: String,
    /// No text layer worth reading — the vision queue owns this page.
    pub needs_vision: bool,
    /// The page's Markdown contains a table, so a reader should not reflow it.
    pub has_table: bool,
    /// Characters of extracted text on this page that a reader cannot see
    /// (43): clip-only/invisible render modes away from any image, white fill
    /// away from any image, or glyphs under 1 pt. Such text still reaches the
    /// model, which makes it the classic prompt-injection carrier, so the
    /// agent tools can warn about it. An OCR text layer over a scanned image
    /// is invisible by design and is not counted. Zero when none, and on
    /// documents past `POSITIONS_PAGE_LIMIT` pages, where no positions are read.
    #[serde(default)]
    pub hidden_text_chars: u32,
    /// The extractor cannot read this page's fonts and pdf.js can (58.0,
    /// `named_cmap_pages`): its words are the ones the page is drawn with.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub viewer_text: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Heading {
    pub title: String,
    /// 1-based.
    pub page: u32,
    /// 1 or 2. Deeper levels are dropped as noise.
    pub level: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Link {
    pub page: u32,
    pub url: String,
    /// The line the link sits on, or empty when none could be matched.
    ///
    /// Not the anchor text — see `link_context`. Upstream's own `text` for a
    /// link item is the URI echoed back, which told a reader nothing.
    pub context: String,
    /// Bottom-left origin. See module docs.
    pub rect: Rect,
    /// Where on its target page an internal link points, in the same space as
    /// `rect`; absent when the document names only the page (51.0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<(f32, f32)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Figure {
    pub page: u32,
    /// Bottom-left origin. See module docs.
    pub rect: Rect,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentModel {
    pub page_count: u32,
    pub title: Option<String>,
    pub pages: Vec<Page>,
    pub outline: Vec<Heading>,
    /// Headings the document itself declares, when it is a tagged PDF.
    ///
    /// Separate from `outline` rather than merged into it: the frontend
    /// arbitrates between this, the authored bookmarks pdf.js reads, and the
    /// synthesized fallback, and it can only do that if it can tell them apart.
    pub structure_outline: Vec<Heading>,
    pub links: Vec<Link>,
    pub figures: Vec<Figure>,
}

/// One run of text on a page, with where it sits.
///
/// Granularity is a line or text run, not a character — upstream reports no
/// per-glyph advances — so a caller can point at the line a phrase is on, not
/// at the phrase itself.
#[derive(Debug, Clone, Serialize)]
pub struct TextItemRect {
    pub text: String,
    /// Bottom-left origin. See module docs.
    pub rect: Rect,
}

#[derive(Debug, Clone, Serialize)]
pub struct RegionText {
    pub text: String,
    /// Markdown table, when the region encloses one.
    pub table: Option<String>,
    /// Reconstructed LaTeX formula (without `$` delimiters), when the region's
    /// glyphs pass `pdf-inspector`'s math-font gate (27.0).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latex: Option<String>,
}

fn map_err(e: impl std::fmt::Display) -> String {
    format!("PDF read failed: {e}")
}

/// A box large enough to cover any page, for whole-page region extraction.
const WHOLE_PAGE: [f32; 4] = [0.0, 0.0, 20_000.0, 20_000.0];

/// Markdown table rows are the one structure that must survive to the reader:
/// a collapsed table silently merges adjacent numbers.
fn has_table(markdown: &str) -> bool {
    markdown.contains("|---")
        || markdown.lines().any(|l| {
            let t = l.trim();
            t.starts_with('|')
                && t.contains("---")
                && t.chars().all(|c| matches!(c, '|' | '-' | ':' | ' '))
        })
}

/// Recover pages whose text was extracted and then discarded.
///
/// `pdf-inspector` blanks a page's Markdown when its quality gate fires
/// (`lib.rs`: `markdown: if needs_ocr { String::new() } else { md }`), on the
/// assumption that OCR will take over. That gate over-fires on symbol-dense
/// pages — a table of contents full of dot leaders, a page of mathematics —
/// and the text it threw away is perfectly readable. The region path does not
/// apply the gate, so one extra call brings those pages back for free rather
/// than sending them to a billed vision call.
fn recover_blank_pages(bytes: &[u8], blank: &[usize]) -> Vec<(usize, String)> {
    if blank.is_empty() {
        return Vec::new();
    }
    // Region page indices are 0-based, which is what `blank` already holds.
    let regions: Vec<(u32, Vec<[f32; 4]>)> = blank
        .iter()
        .map(|&i| (i as u32, vec![WHOLE_PAGE]))
        .collect();

    let Ok(results) = extract_text_in_regions_mem(bytes, &regions) else {
        return Vec::new();
    };
    let tables = extract_tables_in_regions_mem(bytes, &regions).ok();

    let mut out = Vec::new();
    for (idx, (slot, page_result)) in blank.iter().zip(results.iter()).enumerate() {
        let table_md = tables
            .as_ref()
            .and_then(|ts| ts.get(idx))
            .map(|p| {
                p.regions
                    .iter()
                    .map(|r| r.text.as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
                    .trim()
                    .to_string()
            })
            .filter(|md| has_table(md));
        let text: String = page_result
            .regions
            .iter()
            .map(|r| r.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        if let Some(md) = table_md {
            let filtered = strip_duplicate_table_lines(&text, &md);
            let prose = reflow_lines(&filtered);
            let combined = if prose.is_empty() {
                md
            } else {
                format!("{prose}\n\n{md}")
            };
            out.push((*slot, combined));
        } else if !text.trim().is_empty() {
            out.push((*slot, reflow_lines(&text)));
        }
    }
    out
}

/// Remove raw lines from `text` whose characters already appear inside `table_md`
/// so rescued pages do not emit every table row twice (once as prose, once as Markdown table).
fn strip_duplicate_table_lines(text: &str, table_md: &str) -> String {
    let mut table_blob = String::new();
    for line in table_md.lines() {
        if let Some(cells) = split_md_row(line) {
            if is_md_delimiter_row(&cells) {
                continue;
            }
            for cell in cells {
                for ch in cell.chars() {
                    if !ch.is_whitespace() {
                        table_blob.push(ch);
                    }
                }
            }
        }
    }
    if table_blob.is_empty() {
        return text.to_string();
    }
    text.lines()
        .filter(|line| {
            let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
            compact.len() < 2 || !table_blob.contains(&compact)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Put the region path's printed lines back into paragraphs.
///
/// The region path returns one printed line per `\n`. That was tolerable
/// while it only rescued the odd symbol-dense page; since pdf-inspector 1.25
/// classifies OCR'd scans as image-based, it carries whole documents, and a
/// model reading "dan-\ngerous" quotes "dan- gerous" — which the citation check
/// then has to forgive. Lines are joined; a word broken with a hyphen at a line
/// end is rejoined; a line that ends a sentence well short of the others ends
/// its paragraph; CJK lines join without a space, as they were set.
fn reflow_lines(text: &str) -> String {
    // `[Image: Im001]` placeholders say an image is there, which `figures`
    // already says with its position; joined into a paragraph they become part
    // of the last sentence on the page.
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !(l.starts_with("[Image:") && l.ends_with(']')))
        .collect();
    let longest = lines.iter().map(|l| l.chars().count()).max().unwrap_or(0);
    let is_cjk = |c: char| matches!(c as u32, 0x3000..=0x9FFF | 0xAC00..=0xD7AF | 0xF900..=0xFAFF | 0xFF00..=0xFFEF);
    let mut out = String::new();
    let mut prev: Option<&str> = None;
    for line in lines {
        if line.is_empty() {
            if !out.is_empty() && !out.ends_with("\n\n") {
                out.push_str("\n\n");
            }
            prev = None;
            continue;
        }
        if let Some(p) = prev {
            let p_last = p.chars().last().unwrap_or(' ');
            let before_hyphen = p.chars().rev().nth(1).unwrap_or(' ');
            let first = line.chars().next().unwrap_or(' ');
            let short = p.chars().count() * 10 < longest * 7;
            let ends_sentence = matches!(
                p_last,
                '.' | '!' | '?' | ':' | '"' | '\u{201D}' | '。' | '！' | '？'
            );
            if ends_sentence && short {
                out.push_str("\n\n");
            } else if p_last == '-' && before_hyphen.is_alphabetic() && first.is_lowercase() {
                out.pop();
            } else if !(is_cjk(p_last) && is_cjk(first)) {
                out.push(' ');
            }
        }
        out.push_str(line);
        prev = Some(line);
    }
    out.trim().to_string()
}

/// A running header must repeat on at least this many pages to be one.
const RUNNING_LINE_MIN_PAGES: usize = 3;
/// And be short enough to be furniture rather than a paragraph.
const RUNNING_LINE_MAX_CHARS: usize = 80;

/// Remove the chapter title a document repeats at the top or bottom of its
/// pages.
///
/// The extractor hands these back as body text — page 10 of the test fixture
/// opens with its own chapter header — and they cost more than the space they
/// take. Searching a chapter name, which is what a reader searches while
/// navigating, returns mostly headers: 3 of 5 hits for one heading in the
/// sample document. Upstream's `strip_headers_footers` removes none of them
/// here, and the per-page extraction path takes no options regardless.
///
/// Deliberately narrow. A line is furniture only if it opens or closes its
/// page, repeats in that same position across several pages, and is short. A
/// page whose entire content is one such line keeps it: an empty page would be
/// a worse lie than a repeated one.
///
/// Headings and table rows are never furniture, whatever they repeat — see
/// `is_structural_line`. The sample document's
/// "Lösungen der Übungsaufgaben" is both a chapter title and, on the pages
/// that follow, a running footer; without this the chapter vanished from the
/// outline. If the extractor promoted a line by font size, it is structure.
fn strip_running_lines(pages: &mut [String]) {
    let mut first_stats: HashMap<String, (usize, bool, std::collections::HashSet<String>)> =
        HashMap::new();
    let mut last_stats: HashMap<String, (usize, bool, std::collections::HashSet<String>)> =
        HashMap::new();
    let total_pages = pages.len();

    for text in pages.iter() {
        let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
        if lines.len() < 3 {
            continue;
        }
        if let Some(first) = lines.first().filter(|l| !is_structural_line(l)) {
            let (key, has_page_num) = running_key_info(first);
            let entry = first_stats
                .entry(key)
                .or_insert_with(|| (0, false, Default::default()));
            entry.0 += 1;
            entry.1 |= has_page_num;
            entry.2.insert(clean_heading(first));
        }
        if let Some(last) = lines
            .last()
            .filter(|l| !is_structural_line(l) && !is_footnote_line(l))
        {
            let (key, has_page_num) = running_key_info(last);
            let entry = last_stats
                .entry(key)
                .or_insert_with(|| (0, false, Default::default()));
            entry.0 += 1;
            entry.1 |= has_page_num;
            entry.2.insert(clean_heading(last));
        }
    }

    let repeats = |stats: &HashMap<String, (usize, bool, std::collections::HashSet<String>)>,
                   line: &str| {
        if is_structural_line(line) {
            return false;
        }
        let (key, _) = running_key_info(line);
        if key.is_empty() || key.chars().count() > RUNNING_LINE_MAX_CHARS {
            return false;
        }
        let Some((count, has_page_num, distinct)) = stats.get(&key) else {
            return false;
        };
        if *count >= RUNNING_LINE_MIN_PAGES {
            return true;
        }
        // On a 2-page brief (e.g. "1 / 2" and "2 / 2"), strip only genuine
        // page-numbered furniture whose page number varies across both pages.
        total_pages == 2 && *count == 2 && *has_page_num && distinct.len() > 1
    };

    for text in pages.iter_mut() {
        let lines: Vec<&str> = text.lines().collect();
        let content: Vec<usize> = lines
            .iter()
            .enumerate()
            .filter(|(_, l)| !l.trim().is_empty())
            .map(|(i, _)| i)
            .collect();
        if content.len() < 3 {
            continue;
        }

        let mut drop_first = false;
        let mut drop_last = false;
        if let Some(&i) = content.first() {
            drop_first = repeats(&first_stats, lines[i]);
        }
        if let Some(&i) = content.last() {
            drop_last = !is_footnote_line(lines[i]) && repeats(&last_stats, lines[i]);
        }
        if !drop_first && !drop_last {
            continue;
        }

        let skip_first = drop_first.then(|| content[0]);
        let skip_last = drop_last.then(|| content[content.len() - 1]);
        *text = lines
            .iter()
            .enumerate()
            .filter(|(i, _)| Some(*i) != skip_first && Some(*i) != skip_last)
            .map(|(_, l)| *l)
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string();
    }
}

/// Compare running lines by their words, normalizing page-number numerators
/// ("Page 1 of 12", "1 / 2", "第 3 页") while leaving prose numbers and
/// numbered list markers ("1. Scope", "Page 1 line 0 revenue of 7") intact.
fn running_key_info(line: &str) -> (String, bool) {
    let cleaned = clean_heading(line).to_lowercase();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return (String::new(), false);
    }
    // Never treat numbered list items ("1. Foo", "2) Bar", "(3) Baz") as page-numbered furniture.
    if trimmed
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_digit() || c == '(')
    {
        let rest = trimmed
            .trim_start_matches('(')
            .trim_start_matches(|c: char| c.is_ascii_digit());
        if rest.starts_with(". ") || rest.starts_with(") ") {
            return (trimmed.to_string(), false);
        }
    }
    // Standalone / decorated page number: "12", "- 12 -", "— 12 —", "[12]".
    let bare = trimmed.trim_matches(|c: char| matches!(c, '-' | '–' | '—' | '[' | ']' | ' ' | '·'));
    if !bare.is_empty() && bare.len() <= 5 && bare.chars().all(|c| c.is_ascii_digit()) {
        return ("#".to_string(), true);
    }

    let mut changed = false;
    // Fraction footer/header: "1 / 2" or "1/12" (only when short furniture).
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.len() == 3
        && tokens[1] == "/"
        && tokens[0].chars().all(|c| c.is_ascii_digit())
        && tokens[2].chars().all(|c| c.is_ascii_digit())
    {
        return (format!("# / {}", tokens[2]), true);
    }

    // Token-level normalization for "page 1 of 12", "p. 3", "pg. 3", "seite 4"
    // ONLY on short lines without multiple body numbers (e.g. not "page 1 line 0 revenue of 7").
    let mut norm_tokens: Vec<String> = Vec::with_capacity(tokens.len());
    let mut i = 0;
    while i < tokens.len() {
        let tok = tokens[i];
        if matches!(tok, "page" | "p." | "pg." | "seite")
            && i + 1 < tokens.len()
            && tokens[i + 1].chars().all(|c| c.is_ascii_digit())
            && !tokens.contains(&"line")
        {
            norm_tokens.push(tok.to_string());
            norm_tokens.push("#".to_string());
            changed = true;
            i += 2;
            continue;
        }
        // "1/12" single token
        if let Some((a, b)) = tok.split_once('/') {
            if !a.is_empty()
                && !b.is_empty()
                && a.chars().all(|c| c.is_ascii_digit())
                && b.chars().all(|c| c.is_ascii_digit())
            {
                norm_tokens.push(format!("#/{b}"));
                changed = true;
                i += 1;
                continue;
            }
        }
        // CJK "第12页" or "第 12 页"
        if tok == "第"
            && i + 2 < tokens.len()
            && tokens[i + 1].chars().all(|c| c.is_ascii_digit())
            && tokens[i + 2].starts_with('页')
        {
            norm_tokens.push("第".to_string());
            norm_tokens.push("#".to_string());
            norm_tokens.push(tokens[i + 2].to_string());
            changed = true;
            i += 3;
            continue;
        }
        if let Some(after) = tok.strip_prefix('第') {
            if let Some((digits, tail)) = after.split_once('页') {
                if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) {
                    norm_tokens.push(format!("第#页{tail}"));
                    changed = true;
                    i += 1;
                    continue;
                }
            }
        }
        norm_tokens.push(tok.to_string());
        i += 1;
    }
    // Trailing "| 3" or "— 3" or "- 3" at the end of a header/footer
    let len = norm_tokens.len();
    if len >= 3
        && matches!(norm_tokens[len - 2].as_str(), "|" | "—" | "–" | "-" | "·")
        && norm_tokens[len - 1].chars().all(|c| c.is_ascii_digit())
    {
        norm_tokens[len - 1] = "#".to_string();
        changed = true;
    }

    (norm_tokens.join(" "), changed)
}

/// Structure, not decoration — exempt from stripping however often it repeats.
///
/// A heading the extractor promoted by font size is the document's own
/// skeleton. A table row is the same kind of thing for a different reason: a
/// table continued across pages repeats its header row at the top of each one,
/// which reads exactly like running furniture. Strip it and the `|---|`
/// delimiter and every data row below are left with no column labels, so the
/// values become uninterpretable in both page reads and search results.
fn is_structural_line(line: &str) -> bool {
    let trimmed = line.trim_start();
    trimmed.starts_with('#') || trimmed.starts_with('|')
}

/// Bottom-of-page footnotes (`* Unaudited`, `† Pro forma`, `注：不含税`) can
/// legitimately repeat beneath multi-page financial or clinical tables; they
/// carry substantive caveats and must never be stripped as running footers.
fn is_footnote_line(line: &str) -> bool {
    let raw = line.trim_start();
    if raw.starts_with('*') && !raw.starts_with("**") {
        return true;
    }
    let plain = clean_heading(raw);
    let t = plain.trim_start();
    t.starts_with('†')
        || t.starts_with('‡')
        || t.starts_with("注：")
        || t.starts_with("注:")
        || t.starts_with("Note:")
        || t.starts_with("Notes:")
        || t.starts_with("Footnote:")
}

/// TeX sets an accent as its own glyph kerned over the letter after it (OT1 has no é):
/// `Montr´eal`, `na¨ıve`, `gar¸con` come out of a font without /ToUnicode. Composed, they
/// are searched and quoted as written (v31.4). A grave composes only inside a word, so a
/// Markdown backtick before a vowel is left alone.
const TEX_ACCENTS: &[(char, char, char)] = &[
    ('\u{00B8}', 'c', '\u{00E7}'),
    ('\u{00B8}', 'C', '\u{00C7}'),
    ('\u{00B4}', 'a', '\u{00E1}'),
    ('\u{00B4}', 'e', '\u{00E9}'),
    ('\u{00B4}', 'i', '\u{00ED}'),
    ('\u{00B4}', 'o', '\u{00F3}'),
    ('\u{00B4}', 'u', '\u{00FA}'),
    ('\u{00B4}', 'y', '\u{00FD}'),
    ('\u{00B4}', 'A', '\u{00C1}'),
    ('\u{00B4}', 'E', '\u{00C9}'),
    ('\u{00B4}', 'I', '\u{00CD}'),
    ('\u{00B4}', 'O', '\u{00D3}'),
    ('\u{00B4}', 'U', '\u{00DA}'),
    ('\u{00B4}', 'Y', '\u{00DD}'),
    ('\u{00B4}', '\u{0131}', '\u{00ED}'),
    ('`', 'a', '\u{00E0}'),
    ('`', 'e', '\u{00E8}'),
    ('`', 'i', '\u{00EC}'),
    ('`', 'o', '\u{00F2}'),
    ('`', 'u', '\u{00F9}'),
    ('`', 'A', '\u{00C0}'),
    ('`', 'E', '\u{00C8}'),
    ('`', 'I', '\u{00CC}'),
    ('`', 'O', '\u{00D2}'),
    ('`', 'U', '\u{00D9}'),
    ('`', '\u{0131}', '\u{00EC}'),
    ('\u{00A8}', 'a', '\u{00E4}'),
    ('\u{00A8}', 'e', '\u{00EB}'),
    ('\u{00A8}', 'i', '\u{00EF}'),
    ('\u{00A8}', 'o', '\u{00F6}'),
    ('\u{00A8}', 'u', '\u{00FC}'),
    ('\u{00A8}', 'y', '\u{00FF}'),
    ('\u{00A8}', 'A', '\u{00C4}'),
    ('\u{00A8}', 'E', '\u{00CB}'),
    ('\u{00A8}', 'I', '\u{00CF}'),
    ('\u{00A8}', 'O', '\u{00D6}'),
    ('\u{00A8}', 'U', '\u{00DC}'),
    ('\u{00A8}', 'Y', '\u{0178}'),
    ('\u{00A8}', '\u{0131}', '\u{00EF}'),
    ('\u{02C6}', 'a', '\u{00E2}'),
    ('\u{02C6}', 'e', '\u{00EA}'),
    ('\u{02C6}', 'i', '\u{00EE}'),
    ('\u{02C6}', 'o', '\u{00F4}'),
    ('\u{02C6}', 'u', '\u{00FB}'),
    ('\u{02C6}', 'A', '\u{00C2}'),
    ('\u{02C6}', 'E', '\u{00CA}'),
    ('\u{02C6}', 'I', '\u{00CE}'),
    ('\u{02C6}', 'O', '\u{00D4}'),
    ('\u{02C6}', 'U', '\u{00DB}'),
    ('\u{02C6}', '\u{0131}', '\u{00EE}'),
    ('\u{02DC}', 'a', '\u{00E3}'),
    ('\u{02DC}', 'n', '\u{00F1}'),
    ('\u{02DC}', 'o', '\u{00F5}'),
    ('\u{02DC}', 'A', '\u{00C3}'),
    ('\u{02DC}', 'N', '\u{00D1}'),
    ('\u{02DC}', 'O', '\u{00D5}'),
    ('\u{02C7}', 'c', '\u{010D}'),
    ('\u{02C7}', 's', '\u{0161}'),
    ('\u{02C7}', 'z', '\u{017E}'),
    ('\u{02C7}', 'n', '\u{0148}'),
    ('\u{02C7}', 'r', '\u{0159}'),
    ('\u{02C7}', 'e', '\u{011B}'),
    ('\u{02C7}', 'C', '\u{010C}'),
    ('\u{02C7}', 'S', '\u{0160}'),
    ('\u{02C7}', 'Z', '\u{017D}'),
    ('\u{02C7}', 'N', '\u{0147}'),
    ('\u{02C7}', 'R', '\u{0158}'),
    ('\u{02C7}', 'E', '\u{011A}'),
];

fn compose_tex_accents(input: &str) -> String {
    if !input.contains([
        '\u{00B4}', '`', '\u{00A8}', '\u{02C6}', '\u{02DC}', '\u{02C7}', '\u{00B8}',
    ]) {
        return input.to_string();
    }
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let prev_letter = out.chars().last().is_some_and(char::is_alphabetic);
        if c == '\u{00B8}' && out.ends_with(['c', 'C']) {
            let base = out.pop().unwrap();
            out.push(if base == 'c' { '\u{00E7}' } else { '\u{00C7}' });
            i += 1;
            continue;
        }
        if let Some(next) = chars.get(i + 1) {
            if c != '`' || prev_letter {
                if let Some(&(_, _, composed)) =
                    TEX_ACCENTS.iter().find(|(a, b, _)| *a == c && b == next)
                {
                    out.push(composed);
                    i += 2;
                    continue;
                }
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

/// Repair typography artifacts left by PDF extraction without altering layout
/// spacing or two-column fields:
/// 1. Rejoin lowercase words broken across soft hyphens (`\u{00AD}`) or explicit
///    Unicode line-break hyphens (`\u{2010}`, `\u{2011}`) + whitespace.
/// 2. Lift a single-cell `"Table N: ..."` / `"表 N..."` Booktabs caption row
///    out of an empty-column Markdown table header so the real column labels on
///    the row below become the Markdown table header.
fn clean_extracted_markdown(md: &str) -> String {
    if md.is_empty() {
        return String::new();
    }
    let repaired = repair_booktabs_captions(md);
    compose_tex_accents(&rejoin_soft_hyphen_wraps(&repaired))
}

fn rejoin_soft_hyphen_wraps(input: &str) -> String {
    if !input.contains(['\u{00AD}', '\u{2010}', '\u{2011}']) {
        return input.to_string();
    }
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if matches!(c, '\u{00AD}' | '\u{2010}' | '\u{2011}') {
            let prev = out.chars().last();
            if prev.is_some_and(|p| p.is_lowercase()) {
                let mut j = i + 1;
                while j < chars.len() && matches!(chars[j], ' ' | '\t' | '\r' | '\n') {
                    j += 1;
                }
                let had_ws = j > i + 1;
                if j < chars.len() && chars[j].is_lowercase() && (c == '\u{00AD}' || had_ws) {
                    i = j;
                    continue;
                }
            }
            if c == '\u{00AD}' {
                i += 1;
                continue;
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

fn split_md_row(line: &str) -> Option<Vec<&str>> {
    let t = line.trim();
    if !t.starts_with('|') || !t.ends_with('|') || t.len() < 3 {
        return None;
    }
    Some(t[1..t.len() - 1].split('|').map(str::trim).collect())
}

fn is_md_delimiter_row(cells: &[&str]) -> bool {
    !cells.is_empty()
        && cells.iter().all(|c| {
            !c.is_empty() && c.contains("---") && c.chars().all(|ch| matches!(ch, '-' | ':' | ' '))
        })
}

fn looks_like_table_caption(cell: &str) -> bool {
    let plain = clean_heading(cell);
    let lower = plain.trim_start().to_lowercase();
    if let Some(rest) = lower.strip_prefix("table ") {
        return rest.chars().next().is_some_and(|c| c.is_ascii_digit());
    }
    if let Some(rest) = plain.trim_start().strip_prefix('表') {
        let rest = rest.trim_start();
        return rest.chars().next().is_some_and(|c| {
            c.is_ascii_digit()
                || matches!(
                    c,
                    '一' | '二' | '三' | '四' | '五' | '六' | '七' | '八' | '九' | '十'
                )
        });
    }
    false
}

fn is_numeric_like_cell(cell: &str) -> bool {
    let t = cell.trim();
    if t.is_empty() {
        return false;
    }
    let digits = t.chars().filter(|c| c.is_ascii_digit()).count();
    let alpha = t.chars().filter(|c| c.is_alphabetic()).count();
    digits > 0 && digits >= alpha
}

fn split_merged_summary_row(cells: &[&str]) -> Option<(String, String)> {
    if cells.len() < 3 {
        return None;
    }
    let c0 = cells[0].trim();
    let (row_num, summary_kw) = c0.split_once(char::is_whitespace)?;
    let row_num = row_num.trim();
    let summary_kw = summary_kw.trim();
    if row_num.is_empty() || !row_num.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let is_summary = matches!(summary_kw, "合计" | "总计" | "小计")
        || summary_kw.eq_ignore_ascii_case("total")
        || summary_kw.eq_ignore_ascii_case("subtotal");
    if !is_summary {
        return None;
    }
    let c1 = cells[1].trim();
    let (item_name, amount) = c1.rsplit_once(char::is_whitespace)?;
    let item_name = item_name.trim();
    let amount = amount.trim();
    let has_digits = amount.chars().any(|c| c.is_ascii_digit());
    let valid_amount = has_digits
        && amount.chars().all(|c| {
            c.is_ascii_digit() || matches!(c, ',' | '.' | '¥' | '$' | '€' | '£' | '-' | '%')
        });
    if item_name.is_empty() || !valid_amount || cells[2..].iter().all(|c| c.trim().is_empty()) {
        return None;
    }
    let mut data_cells = Vec::with_capacity(cells.len());
    data_cells.push(row_num);
    data_cells.push(item_name);
    data_cells.extend_from_slice(&cells[2..]);
    let data_row = format!("|{}|", data_cells.join("|"));

    let mut sum_cells = vec![""; cells.len()];
    sum_cells[0] = summary_kw;
    sum_cells[1] = amount;
    let sum_row = format!("|{}|", sum_cells.join("|"));
    Some((data_row, sum_row))
}

fn is_orphan_caption_number(line: &str) -> bool {
    let t = line.trim();
    let Some(num) = t.strip_suffix(':').or_else(|| t.strip_suffix('.')) else {
        return false;
    };
    !num.is_empty() && num.len() <= 4 && num.chars().all(|c| c.is_ascii_digit())
}

fn repair_booktabs_captions(md: &str) -> String {
    let lines: Vec<&str> = md.lines().collect();
    if lines.len() < 3 {
        return md.to_string();
    }
    let mut skipped_orphans = std::collections::HashSet::new();
    let mut out: Vec<String> = Vec::with_capacity(lines.len() + 2);
    let mut i = 0;
    let mut in_table_data = false;
    while i < lines.len() {
        if skipped_orphans.contains(&i) {
            // Collapse the extra blank line left next to a lifted `"1:"` orphan.
            if out.last().is_some_and(|l| l.is_empty())
                && lines.get(i + 1).is_some_and(|next| next.trim().is_empty())
            {
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if i + 2 < lines.len() {
            if let (Some(c0), Some(c1), Some(c2)) = (
                split_md_row(lines[i]),
                split_md_row(lines[i + 1]),
                split_md_row(lines[i + 2]),
            ) {
                let non_empty_0: Vec<&&str> = c0.iter().filter(|c| !c.is_empty()).collect();
                let non_empty_2 = c2.iter().filter(|c| !c.is_empty()).count();
                if c0.len() >= 2
                    && c0.len() == c1.len()
                    && c1.len() == c2.len()
                    && is_md_delimiter_row(&c1)
                    && non_empty_0.len() == 1
                    && looks_like_table_caption(non_empty_0[0])
                    && non_empty_2 >= 2
                {
                    out.push((*non_empty_0[0]).to_string());
                    out.push(String::new());
                    out.push(lines[i + 2].to_string());
                    out.push(lines[i + 1].to_string());
                    in_table_data = true;
                    i += 3;
                    continue;
                }
            }
        }
        if let Some(cells) = split_md_row(lines[i]) {
            if is_md_delimiter_row(&cells) {
                in_table_data = true;
                out.push(lines[i].to_string());
                i += 1;
                continue;
            }
            let next_is_row = lines.get(i + 1).and_then(|l| split_md_row(l)).is_some();
            if in_table_data && !next_is_row {
                if let Some((data_row, sum_row)) = split_merged_summary_row(&cells) {
                    out.push(data_row);
                    out.push(sum_row);
                    in_table_data = false;
                    i += 1;
                    continue;
                }
                // Check for a bottom `"Table N:"` caption swallowed into the final row (`paper-en` p2).
                let prev_has_numeric = out
                    .last()
                    .and_then(|prev| split_md_row(prev))
                    .is_some_and(|pc| pc.iter().skip(1).any(|c| is_numeric_like_cell(c)));
                let tail_non_numeric =
                    cells.len() >= 2 && !cells.iter().skip(1).any(|c| is_numeric_like_cell(c));
                if prev_has_numeric && tail_non_numeric {
                    let c0_plain = clean_heading(cells[0]);
                    if looks_like_table_caption(&c0_plain) {
                        let caption = cells
                            .iter()
                            .copied()
                            .filter(|s| !s.is_empty())
                            .collect::<Vec<_>>()
                            .join(" ");
                        out.push(String::new());
                        out.push(caption);
                        in_table_data = false;
                        i += 1;
                        continue;
                    }
                    if let Some(rest0) = c0_plain.strip_prefix("Table ") {
                        if let Some((idx, num_tok)) = lines
                            .iter()
                            .enumerate()
                            .skip(i + 1)
                            .find(|(_, l)| is_orphan_caption_number(l))
                        {
                            skipped_orphans.insert(idx);
                            let mid = cells[1..]
                                .iter()
                                .copied()
                                .filter(|s| !s.is_empty())
                                .collect::<Vec<_>>()
                                .join(" ");
                            let caption = ["Table", num_tok.trim(), mid.as_str(), rest0.trim()]
                                .into_iter()
                                .filter(|s| !s.is_empty())
                                .collect::<Vec<_>>()
                                .join(" ");
                            out.push(String::new());
                            out.push(caption);
                            in_table_data = false;
                            i += 1;
                            continue;
                        }
                    }
                }
                in_table_data = false;
            }
        } else {
            in_table_data = false;
        }
        out.push(lines[i].to_string());
        i += 1;
    }
    out.join("\n")
}

/// Strip the inline Markdown we added so a heading reads as plain text.
fn clean_heading(raw: &str) -> String {
    raw.replace("<u>", "")
        .replace("</u>", "")
        .replace("**", "")
        .replace('`', "")
        .trim()
        .to_string()
}

/// Is this heading a real section title rather than a stray fragment?
///
/// Font-size heading detection promotes anything set larger than body text,
/// which on a technical document sweeps in figure captions, display equations
/// and the tail of a broken sentence. Level 1 survives that cleanly in
/// practice; level 2 needs the filter below, and deeper levels are noise.
fn is_plausible_heading(title: &str, level: u8) -> bool {
    let chars: Vec<char> = title.chars().collect();
    if chars.len() < 2 || chars.len() > 120 {
        return false;
    }
    // A title starts with a word, not with punctuation left over from a
    // sentence ("​) Widerspruch").
    if !chars[0].is_alphanumeric() {
        return false;
    }
    if !chars.iter().any(|c| c.is_alphabetic()) {
        return false;
    }
    if level <= 1 {
        return true;
    }

    // "1.2 Metrische Räume" — a numbered section is a title whatever else it
    // contains.
    let numbered = {
        let head: String = chars.iter().take_while(|c| !c.is_whitespace()).collect();
        !head.is_empty()
            && head.chars().next().is_some_and(|c| c.is_ascii_digit())
            && head.chars().all(|c| c.is_ascii_digit() || c == '.')
    };
    if numbered {
        return true;
    }

    // Otherwise: no colon (figure captions), no equals sign (display
    // equations), and not a sentence that happens to be set large.
    !title.contains(':') && !title.contains('=') && !title.ends_with('.') && chars.len() <= 80
}

/// Build a chapter outline from the headings already present in the page text.
///
/// Many real documents ship no bookmarks at all — a 117-page textbook in our
/// fixtures has none — which leaves navigation with nothing to go on. Font-size
/// heading detection fills that gap at the cost of one pass over text we
/// already hold.
pub fn synthesize_outline(pages: &[Page]) -> Vec<Heading> {
    let mut out: Vec<Heading> = Vec::new();
    for page in pages {
        for line in page.text.lines() {
            let line = line.trim_start();
            if !line.starts_with('#') {
                continue;
            }
            let level = line.chars().take_while(|c| *c == '#').count();
            if level == 0 || level > 2 {
                continue;
            }
            let level = level as u8;
            let title = clean_heading(line.trim_start_matches('#'));
            if !is_plausible_heading(&title, level) {
                continue;
            }
            // A heading repeated across a page break is one section, not two.
            if out.last().is_some_and(|h| h.title == title) {
                continue;
            }
            out.push(Heading {
                title,
                page: page.page,
                level,
            });
            if out.len() >= MAX_OUTLINE_ENTRIES {
                return out;
            }
        }
    }
    out
}

/// The document's own headings, from its structure tree.
///
/// A tagged PDF says which runs of text are headings and at what level —
/// `/StructTreeRoot` marks them `H1`..`H6` — and that is the author's answer
/// rather than a guess made from font sizes. [`synthesize_outline`] exists
/// because most documents ship no bookmarks; this exists because some of those
/// documents were never guessing material in the first place.
///
/// Empty for a PDF that is not tagged, which is most of them, so the caller
/// falls back exactly as before.
///
/// Levels are clamped to 1 and 2 to match [`Heading`], whose own doc says
/// deeper levels are dropped as noise: an outline is for navigating, and an H4
/// under an H3 under an H2 is a paragraph with ambitions.
type PdfCacheKey = (PathBuf, u64, Option<SystemTime>, bool);

struct LopdfMeta {
    origins: Vec<(f32, f32)>,
    goto_links: Vec<Link>,
    has_struct_tree: bool,
    /// Where the minus signs are that `upright_type3` found, in the file's bytes.
    upside_down: Vec<usize>,
    named_cmaps: NamedCmapPages,
}

/// Pages with a font of `named_cmap_pages`, and the names of all their fonts.
type NamedCmapPages = HashMap<u32, std::collections::HashSet<String>>;

/// A page's two-column blocks: `(interleaved, separated)` Markdown line pairs.
type ColumnBlocks = Vec<(Vec<String>, Vec<String>)>;

struct PositionsData {
    by_page: HashMap<u32, Vec<TextItemRect>>,
    mcid_runs: Vec<(u32, i64, String)>,
    links: Vec<Link>,
    figures: Vec<Figure>,
    two_col_blocks: HashMap<u32, ColumnBlocks>,
    /// Per page, characters a reader cannot see (`Page::hidden_text_chars`).
    hidden_chars: HashMap<u32, u32>,
}

const MAX_CACHED_PDFS: usize = 2;

struct CachedPdf {
    key: PdfCacheKey,
    stamp: String,
    bytes: Arc<Vec<u8>>,
    lopdf_meta: OnceLock<Result<LopdfMeta, String>>,
    /// The file as the extractor is given it, where that is not as it is (`upright_type3`).
    upright: OnceLock<Option<Vec<u8>>>,
    positions: OnceLock<Result<PositionsData, String>>,
    large_positions: Mutex<HashMap<u32, Vec<TextItemRect>>>,
}

static ACTIVE_PDF: LazyLock<Mutex<Vec<Arc<CachedPdf>>>> = LazyLock::new(|| Mutex::new(Vec::new()));
static LOADING_PDF: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn lock_unpoisoned<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    match m.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn find_cached_by_key(key: &PdfCacheKey) -> Option<Arc<CachedPdf>> {
    let mut guard = lock_unpoisoned(&ACTIVE_PDF);
    let idx = guard.iter().position(|c| &c.key == key)?;
    let entry = guard.remove(idx);
    let clone = Arc::clone(&entry);
    guard.insert(0, entry);
    Some(clone)
}

fn find_cached_by_stamp(canon: &Path, stamp: &str, unlocked: bool) -> Option<Arc<CachedPdf>> {
    let mut guard = lock_unpoisoned(&ACTIVE_PDF);
    let idx = guard
        .iter()
        .position(|c| c.key.0 == canon && c.stamp == stamp && c.key.3 == unlocked)?;
    let entry = guard.remove(idx);
    let clone = Arc::clone(&entry);
    guard.insert(0, entry);
    Some(clone)
}

fn insert_cached_pdf(entry: Arc<CachedPdf>) {
    let mut guard = lock_unpoisoned(&ACTIVE_PDF);
    // Replace any existing entry for the same canonical path + unlock state, or
    // keep at most `MAX_CACHED_PDFS` entries bounded by `MAX_DOCUMENT_BYTES`.
    guard.retain(|c| !(c.key.0 == entry.key.0 && c.key.2 == entry.key.2 && c.key.3 == entry.key.3));
    guard.insert(0, entry);
    while guard.len() > MAX_CACHED_PDFS {
        guard.pop();
    }
    while guard.len() > 1
        && guard.iter().map(|c| c.bytes.len() as u64).sum::<u64>() > doc_check::MAX_DOCUMENT_BYTES
    {
        guard.pop();
    }
}

/// Bounded `lopdf::LoadOptions` matching `pdf-inspector`'s 8 MiB object-stream
/// decompression cap so direct `lopdf` loads cannot OOM on decompression bombs (41.0).
pub(crate) fn bounded_load_options(password: Option<String>) -> lopdf::LoadOptions {
    lopdf::LoadOptions {
        password,
        max_decompressed_size: Some(8 * 1024 * 1024),
        ..Default::default()
    }
}

/// The most one page content, form or font program may inflate to: as much as the largest
/// file PageWise opens. The extractor reads no text from a page over 64 MiB; a drawing of that size still opens.
const MAX_INFLATED_BYTES: usize = doc_check::MAX_DOCUMENT_BYTES as usize;

/// The most a document's fonts, or the large streams of a file under repair, may inflate to together (55.0).
const MAX_INFLATED_TOGETHER: usize = 4 * MAX_INFLATED_BYTES;
/// Forms nested deeper than this are no drawing's: writers stop at 28 levels, and each level takes stack.
const MAX_NESTED_FORMS: usize = 100;

/// Refuse a document with a stream that would inflate past `MAX_INFLATED_BYTES` (54.0):
/// the extractor inflates page contents, forms and fonts whole, without a limit, and a
/// 7 KB file grew to 4 GB until the failed allocation ended the app. An image may be
/// larger, unless a page or a font names it as its own.
///
/// And one whose streams do so together (55.0): a form is held while the forms inside it are
/// read, so twenty of 250 MB, one in the other, took 5 GB; a page that names one stream twenty
/// times, and a font each for twenty maps, took half a minute.
pub(crate) fn check_inflated_sizes(doc: &lopdf::Document, bytes: &[u8]) -> Result<(), String> {
    let mut sizes = InflatedSizes {
        doc,
        known: HashMap::new(),
    };
    let pages: Vec<lopdf::ObjectId> = doc.get_pages().into_values().collect();
    let mut named = std::collections::HashSet::new();
    for &page in &pages {
        let contents = doc.get_page_contents(page);
        sizes.check_together(&contents, MAX_INFLATED_BYTES)?;
        named.extend(contents);
        sizes.check_forms_of(page)?;
    }
    let mut fonts = std::collections::HashSet::new();
    for object in doc.objects.values() {
        check_font_streams(object, &mut fonts)?;
    }
    let of_fonts: Vec<lopdf::ObjectId> = fonts.iter().copied().collect();
    sizes.check_together(&of_fonts, MAX_INFLATED_TOGETHER)?;
    named.extend(fonts);
    for (id, object) in &doc.objects {
        if let lopdf::Object::Stream(stream) = object {
            let is = |key: &[u8], value: &[u8]| {
                let name = stream.dict.get(key).and_then(lopdf::Object::as_name);
                name.is_ok_and(|name| name == value)
            };
            if !sizes.known.contains_key(id)
                && (named.contains(id)
                    || !(is(b"Subtype", b"Image") || is(b"Type", b"EmbeddedFile")))
            {
                check_inflated_size(stream)?;
            }
        }
    }
    // Objects this parser gave up on: the extractor repairs some of them.
    let unread: std::collections::BTreeSet<usize> = doc
        .reference_table
        .entries
        .iter()
        .filter_map(|(number, entry)| match entry {
            lopdf::xref::XrefEntry::Normal { offset, generation }
                if !doc.objects.contains_key(&(*number, *generation)) =>
            {
                Some(*offset as usize)
            }
            _ => None,
        })
        .collect();
    if unread.is_empty() {
        return Ok(());
    }
    check_raw_streams(bytes, Some(&unread))
}

/// What the streams of a document inflate to, each read at most once and only where it matters.
struct InflatedSizes<'a> {
    doc: &'a lopdf::Document,
    known: HashMap<lopdf::ObjectId, usize>,
}

impl InflatedSizes<'_> {
    fn stream(&self, id: lopdf::ObjectId) -> Option<&lopdf::Stream> {
        self.doc
            .get_object(id)
            .and_then(lopdf::Object::as_stream)
            .ok()
    }

    /// Refuse streams that together inflate past `limit`, one named twice counted twice.
    fn check_together(&mut self, ids: &[lopdf::ObjectId], limit: usize) -> Result<(), String> {
        let at_most = |id: &lopdf::ObjectId| match self.known.get(id) {
            Some(size) => *size,
            None => self.stream(*id).map_or(0, inflated_bound),
        };
        if ids.iter().map(at_most).fold(0, usize::saturating_add) <= limit {
            return Ok(());
        }
        let mut total = 0;
        for id in ids {
            if !self.known.contains_key(id) {
                let size = self.stream(*id).map_or(Ok(0), inflated_size)?;
                self.known.insert(*id, size);
            }
            total += self.known[id];
            if total > limit {
                return Err(inflates_past(limit));
            }
        }
        Ok(())
    }

    /// The forms of a page as the extractor's scan goes through them, each once: those it holds
    /// at one time are one inside the other.
    fn check_forms_of(&mut self, page: lopdf::ObjectId) -> Result<(), String> {
        let doc = self.doc;
        let Ok((own, inherited)) = doc.get_page_resources(page) else {
            return Ok(());
        };
        let inherited = inherited
            .iter()
            .filter_map(|id| doc.get_dictionary(*id).ok());
        let mut seen = std::collections::HashSet::new();
        for resources in own.into_iter().chain(inherited) {
            self.check_forms(resources, &mut seen, &mut Vec::new())?;
        }
        Ok(())
    }

    fn check_forms(
        &mut self,
        resources: &lopdf::Dictionary,
        seen: &mut std::collections::HashSet<lopdf::ObjectId>,
        around: &mut Vec<lopdf::ObjectId>,
    ) -> Result<(), String> {
        let doc = self.doc;
        let Ok(forms) = doc.get_dict_in_dict(resources, b"XObject") else {
            return Ok(());
        };
        for id in forms
            .iter()
            .filter_map(|(_, form)| form.as_reference().ok())
        {
            if !seen.insert(id) {
                continue;
            }
            let Ok(form) = doc.get_object(id).and_then(lopdf::Object::as_stream) else {
                continue;
            };
            let kind = form.dict.get(b"Subtype").and_then(lopdf::Object::as_name);
            if !kind.is_ok_and(|kind| kind == b"Form") {
                continue;
            }
            around.push(id);
            if around.len() > MAX_NESTED_FORMS {
                return Err(doc_check::coded(
                    doc_check::PDF_DAMAGED,
                    format!("forms nested more than {MAX_NESTED_FORMS} deep"),
                ));
            }
            self.check_together(around, MAX_INFLATED_BYTES)?;
            if let Ok(inner) = doc.get_dict_in_dict(&form.dict, b"Resources") {
                self.check_forms(inner, seen, around)?;
            }
            around.pop();
        }
        Ok(())
    }
}

/// The streams a font names, wherever its dictionary is written; one written inside it is checked.
fn check_font_streams(
    object: &lopdf::Object,
    named: &mut std::collections::HashSet<lopdf::ObjectId>,
) -> Result<(), String> {
    const KEYS: [&[u8]; 6] = [
        b"FontFile",
        b"FontFile2",
        b"FontFile3",
        b"ToUnicode",
        b"CIDToGIDMap",
        b"Encoding",
    ];
    let dict = match object {
        lopdf::Object::Array(items) => {
            return items.iter().try_for_each(|o| check_font_streams(o, named));
        }
        lopdf::Object::Dictionary(dict) => dict,
        lopdf::Object::Stream(stream) => &stream.dict,
        _ => return Ok(()),
    };
    for (key, value) in dict {
        match value {
            lopdf::Object::Reference(id) if KEYS.contains(&key.as_slice()) => {
                named.insert(*id);
            }
            lopdf::Object::Stream(stream) => check_inflated_size(stream)?,
            _ => check_font_streams(value, named)?,
        }
    }
    Ok(())
}

fn inflates_past(limit: usize) -> String {
    doc_check::coded(
        doc_check::PDF_DAMAGED,
        format!("streams that inflate to more than {limit} bytes together"),
    )
}

/// The most a stream can inflate to. Deflate makes at most 1,032 bytes of one: most streams need no reading.
fn inflated_bound(stream: &lopdf::Stream) -> usize {
    stream.filters().map_or(stream.content.len(), |filters| {
        filters.iter().fold(stream.content.len(), |len, filter| {
            len.saturating_mul(if *filter == b"FlateDecode" {
                1_032
            } else {
                usize::MAX
            })
        })
    })
}

/// What a stream inflates to, by reading it; an error past `MAX_INFLATED_BYTES`.
fn inflated_size(stream: &lopdf::Stream) -> Result<usize, String> {
    match stream.decompressed_content_with_limit(MAX_INFLATED_BYTES) {
        Err(e @ lopdf::Error::Decompress(lopdf::DecompressError::MemoryLimitExceeded { .. })) => {
            Err(doc_check::coded(doc_check::PDF_DAMAGED, e))
        }
        Err(_) => Ok(stream.content.len()),
        Ok(content) => Ok(content.len()),
    }
}

fn check_inflated_size(stream: &lopdf::Stream) -> Result<(), String> {
    if inflated_bound(stream) > MAX_INFLATED_BYTES {
        inflated_size(stream)?;
    }
    Ok(())
}

/// `check_inflated_sizes` for a file this parser cannot read and the extractor may repair:
/// the streams of the objects that begin at `offsets`, or every one; one that says it is an
/// image or an attachment is measured by itself (62.0), for anything may say so. How
/// they nest is not known: those past what the extractor reads the text of are counted together.
fn check_raw_streams(
    bytes: &[u8],
    offsets: Option<&std::collections::BTreeSet<usize>>,
) -> Result<(), String> {
    // Offsets count from the header.
    let bytes = &bytes[memchr::memmem::find(bytes, b"%PDF-").unwrap_or(0)..];
    const FILTERS: [&[u8]; 6] = [
        b"FlateDecode",
        b"LZWDecode",
        b"RunLengthDecode",
        b"ASCII85Decode",
        b"ASCIIHexDecode",
        b"BrotliDecode",
    ];
    let find = |needle: &[u8], from: usize| {
        memchr::memmem::find(&bytes[from..], needle).map(|at| from + at)
    };
    const LARGE: usize = 64 * 1024 * 1024;
    let mut together = 0;
    let mut from = 0;
    while let Some(at) = find(b"stream", from) {
        let head = &bytes[from.max(at.saturating_sub(64 * 1024))..at];
        let data = at + b"stream".len();
        let end = find(b"endstream", data).unwrap_or(bytes.len());
        let has = |name: &[u8]| memchr::memmem::find(head, name).is_some();
        let wanted = offsets.is_none_or(|offsets| offsets.range(from..at).next().is_some());
        let set_apart = offsets.is_none() && (has(b"/Image") || has(b"/EmbeddedFile"));
        if wanted {
            let mut filters: Vec<(usize, &[u8])> = FILTERS
                .iter()
                .flat_map(|name| memchr::memmem::find_iter(head, name).map(move |i| (i, *name)))
                .collect();
            filters.sort_unstable();
            if filters.is_empty() && has(b"/Filter") {
                filters.push((0, FILTERS[0]));
            }
            let names = filters
                .into_iter()
                .map(|(_, name)| lopdf::Object::Name(name.to_vec()))
                .collect::<Vec<_>>();
            let start = data
                + bytes[data..end]
                    .iter()
                    .take_while(|b| b"\r\n".contains(b))
                    .count();
            let dict = lopdf::dictionary! { "Filter" => names };
            let stream = lopdf::Stream::new(dict, bytes[start..end].to_vec());
            if inflated_bound(&stream) > LARGE {
                let size = inflated_size(&stream)?;
                together += if size > LARGE && !set_apart { size } else { 0 };
                if together > MAX_INFLATED_TOGETHER {
                    return Err(inflates_past(MAX_INFLATED_TOGETHER));
                }
            }
        }
        from = (end + b"endstream".len()).min(bytes.len());
    }
    Ok(())
}

/// Decrypt a user-encrypted PDF in memory into clean unencrypted PDF bytes.
/// Never touches disk.
pub fn decrypt_pdf_bytes(raw: &[u8], password: &str) -> Result<Vec<u8>, String> {
    let opts = bounded_load_options(Some(password.to_string()));
    let mut doc = lopdf::Document::load_mem_with_options(raw, opts)
        .map_err(|_| doc_check::coded(doc_check::PDF_ENCRYPTED, "incorrect password"))?;
    if doc.is_encrypted() {
        doc.decrypt(password)
            .map_err(|_| doc_check::coded(doc_check::PDF_ENCRYPTED, "incorrect password"))?;
    }
    if doc.is_encrypted() {
        return Err(doc_check::coded(
            doc_check::PDF_ENCRYPTED,
            "incorrect password",
        ));
    }
    doc.trailer.remove(b"Encrypt");
    doc.encryption_state = None;
    let mut out = Vec::with_capacity(raw.len());
    doc.save_to(&mut out)
        .map_err(|e| doc_check::coded(doc_check::PDF_DAMAGED, e))?;
    Ok(out)
}

/// Return an `O(1)` shared `Arc` handle to the active cached (and decrypted,
/// when session-unlocked) PDF buffer without copying while holding `ACTIVE_PDF`.
#[allow(dead_code)]
pub fn cached_pdf_arc(path: &Path) -> Option<Arc<Vec<u8>>> {
    let path_str = path.to_str()?;
    let (key, _) = pdf_key_and_stamp(path_str).ok()?;
    find_cached_by_key(&key).map(|c| Arc::clone(&c.bytes))
}

/// Single-flight PDF byte loader shared by `open_document` and `read_file_bytes`
/// so opening a PDF never reads it twice from disk concurrently (30.0).
#[allow(dead_code)]
pub fn load_or_cached_pdf_arc(path: &Path) -> Result<Arc<Vec<u8>>, String> {
    let path_str = path.to_str().ok_or("Invalid path encoding")?;
    let cached = get_or_load_pdf(path_str)?;
    Ok(Arc::clone(&cached.bytes))
}

/// Resolve a PDF buffer locked to `expected_stamp` when supplied so annotated
/// exports and coordinate lookups never silently read a newer file on disk
/// against stale frontend state (30.0).
pub fn cached_pdf_for_stamp(
    path: &Path,
    expected_stamp: Option<&str>,
) -> Result<Arc<Vec<u8>>, String> {
    let path_str = path.to_str().ok_or("Invalid path encoding")?;
    let cached = get_or_load_pdf_for_stamp(path_str, expected_stamp)?;
    Ok(Arc::clone(&cached.bytes))
}

#[allow(dead_code)]
pub fn cached_pdf_bytes(path: &Path) -> Option<Vec<u8>> {
    cached_pdf_arc(path).map(|arc| (*arc).clone())
}

/// Evict a closed document's cached PDF buffer from Rust memory.
#[allow(dead_code)]
pub fn evict_cached_pdf(path: &Path) {
    let key_path = doc_check::clean_path_key(path);
    let mut guard = lock_unpoisoned(&ACTIVE_PDF);
    guard.retain(|c| c.key.0 != key_path);
}

/// Unlock a password-protected PDF for the current in-memory session and warm
/// `ACTIVE_PDF` with its decrypted bytes so `open_document` and `read_file_bytes`
/// both succeed without writing anything to disk.
#[allow(dead_code)]
pub fn unlock_pdf(path: &Path, password: &str) -> Result<(), String> {
    if password.is_empty() {
        return Err(doc_check::coded(
            doc_check::PDF_ENCRYPTED,
            "password required",
        ));
    }
    let path_str = path.to_str().ok_or("Invalid path encoding")?;
    let meta = std::fs::metadata(path).map_err(map_err)?;
    let len = meta.len();
    if len > doc_check::MAX_DOCUMENT_BYTES {
        return Err(doc_check::coded(
            doc_check::FILE_TOO_LARGE,
            format!("{len} bytes; max {}", doc_check::MAX_DOCUMENT_BYTES),
        ));
    }
    let raw = std::fs::read(path).map_err(map_err)?;
    let decrypted = decrypt_pdf_bytes(&raw, password)?;
    let lopdf_meta = parse_lopdf_meta(&decrypted);
    lopdf_meta.as_ref().map_err(Clone::clone)?;
    detect_pdf_mem(&decrypted).map_err(|e| doc_check::pdf_error(&e))?;
    let canon = doc_check::clean_path_key(path);
    doc_check::set_session_password(&canon, password.to_string());
    let (key, stamp) = pdf_key_and_stamp(path_str)?;
    let cached = Arc::new(CachedPdf {
        key,
        stamp,
        bytes: Arc::new(decrypted),
        lopdf_meta: OnceLock::from(lopdf_meta),
        upright: OnceLock::new(),
        positions: OnceLock::new(),
        large_positions: Mutex::new(HashMap::new()),
    });
    insert_cached_pdf(cached);
    Ok(())
}

fn pdf_key_and_stamp(path: &str) -> Result<(PdfCacheKey, String), String> {
    let p = Path::new(path);
    let meta = std::fs::metadata(p).map_err(map_err)?;
    let len = meta.len();
    if len > doc_check::MAX_DOCUMENT_BYTES {
        return Err(doc_check::coded(
            doc_check::FILE_TOO_LARGE,
            format!("{len} bytes; max {}", doc_check::MAX_DOCUMENT_BYTES),
        ));
    }
    let stamp = doc_check::stamp_of_meta(&meta).unwrap_or_else(|_| format!("0:{len}"));
    let canon = doc_check::clean_path_key(p);
    let unlocked = doc_check::has_unlocked_session(&canon);
    Ok(((canon, len, meta.modified().ok(), unlocked), stamp))
}

/// Read a file's bytes together with the stamp they belong to (v31 R-10).
///
/// The stamp is read before and after the bytes; a writer that is not atomic
/// (`pdflatex` truncates and streams) can change the file in between, and the
/// bytes would then be cached under a key and stamp that are not theirs. On a
/// change, or bytes whose length is not the stamp's, read again.
fn read_with_stamp(path: &str) -> Result<(PdfCacheKey, String, Vec<u8>), String> {
    const ATTEMPTS: usize = 4;
    let mut last = None;
    for attempt in 0..ATTEMPTS {
        let (key, stamp) = pdf_key_and_stamp(path)?;
        let raw = std::fs::read(path).map_err(map_err)?;
        let (_, after) = pdf_key_and_stamp(path)?;
        if after == stamp && raw.len() as u64 == key.1 {
            return Ok((key, stamp, raw));
        }
        last = Some((key, stamp, raw));
        if attempt + 1 < ATTEMPTS {
            std::thread::sleep(std::time::Duration::from_millis(60));
        }
    }
    // Still being written after every attempt: the last reading, under its own
    // length rather than the stamp's, so it can never pass for a settled file.
    let (mut key, _, raw) = last.expect("at least one attempt");
    key.1 = raw.len() as u64;
    Ok((key, format!("0:{}", raw.len()), raw))
}

/// The stamp of the snapshot cached for `path`, if one is: what a document
/// opened from it was parsed from (v31 R-07).
pub fn cached_stamp(path: &str) -> Option<String> {
    let canon = doc_check::clean_path_key(Path::new(path));
    let unlocked = doc_check::has_unlocked_session(&canon);
    lock_unpoisoned(&ACTIVE_PDF)
        .iter()
        .find(|c| c.key.0 == canon && c.key.3 == unlocked)
        .map(|c| c.stamp.clone())
}

/// The snapshot of a PDF whose file cannot be asked after where it was opened
/// from (52.0): renamed or moved in the Finder, its drive unplugged, or its
/// network share out of reach (57.0: another error than "not found"), while it
/// is being read. Only a granted open puts a snapshot here, under its
/// canonical path, and closing the document drops it.
fn held_pdf(path: &Path) -> Option<Arc<CachedPdf>> {
    if std::fs::metadata(path).is_ok() {
        return None;
    }
    let key = doc_check::clean_path_key(path);
    lock_unpoisoned(&ACTIVE_PDF)
        .iter()
        .find(|c| c.key.0 == key)
        .map(Arc::clone)
}

/// The path to go on reading an open document by, when its file has gone.
pub fn held_path(path: &Path) -> Option<PathBuf> {
    held_pdf(path).map(|c| c.key.0.clone())
}

fn get_or_load_pdf(path: &str) -> Result<Arc<CachedPdf>, String> {
    if let Some(held) = held_pdf(Path::new(path)) {
        return Ok(held);
    }
    let (key, _) = pdf_key_and_stamp(path)?;
    if let Some(existing) = find_cached_by_key(&key) {
        return Ok(existing);
    }
    let _guard = lock_unpoisoned(&LOADING_PDF);
    // A request that waited on the lock finds what the first one loaded,
    // before reading the file again (single flight; Codex on #181).
    let (key, _) = pdf_key_and_stamp(path)?;
    if let Some(existing) = find_cached_by_key(&key) {
        return Ok(existing);
    }
    let (key, stamp, raw) = read_with_stamp(path)?;
    if let Some(existing) = find_cached_by_key(&key) {
        return Ok(existing);
    }
    if raw.len() as u64 > doc_check::MAX_DOCUMENT_BYTES {
        return Err(doc_check::coded(
            doc_check::FILE_TOO_LARGE,
            format!("{} bytes; max {}", raw.len(), doc_check::MAX_DOCUMENT_BYTES),
        ));
    }
    let bytes = if let Some(pw) = doc_check::session_password(&key.0) {
        decrypt_pdf_bytes(&raw, &pw)?
    } else {
        raw
    };
    let cached = Arc::new(CachedPdf {
        key,
        stamp,
        bytes: Arc::new(bytes),
        lopdf_meta: OnceLock::new(),
        upright: OnceLock::new(),
        positions: OnceLock::new(),
        large_positions: Mutex::new(HashMap::new()),
    });
    insert_cached_pdf(Arc::clone(&cached));
    Ok(cached)
}

fn get_or_load_pdf_for_stamp(
    path: &str,
    expected_stamp: Option<&str>,
) -> Result<Arc<CachedPdf>, String> {
    let Some(exp) = expected_stamp.filter(|s| !s.is_empty()) else {
        return get_or_load_pdf(path);
    };
    let canon = doc_check::clean_path_key(Path::new(path));
    let unlocked = doc_check::has_unlocked_session(&canon);
    // Serve directly from in-memory snapshot if still resident, even if the file
    // on disk was overwritten mid-session!
    if let Some(existing) = find_cached_by_stamp(&canon, exp, unlocked) {
        return Ok(existing);
    }
    let loaded = get_or_load_pdf(path)?;
    if loaded.stamp != exp {
        return Err(doc_check::coded(
            doc_check::PDF_CHANGED,
            format!(
                "document changed on disk (expected {exp}, found {})",
                loaded.stamp
            ),
        ));
    }
    Ok(loaded)
}

impl CachedPdf {
    /// What the parser finds in the file, or why the extractor must not be given it
    /// (`check_inflated_sizes`): asked for before every use of the extractor.
    fn lopdf_meta(&self) -> Result<&LopdfMeta, String> {
        self.lopdf_meta
            .get_or_init(|| parse_lopdf_meta(&self.bytes))
            .as_ref()
            .map_err(Clone::clone)
    }

    /// The bytes to give the extractor.
    fn readable(&self) -> &[u8] {
        let upright = self.upright.get_or_init(|| {
            let signs = &self.lopdf_meta().ok()?.upside_down;
            if signs.is_empty() {
                return None;
            }
            let mut bytes = self.bytes.to_vec();
            for &at in signs {
                bytes[at] = b' ';
            }
            Some(bytes)
        });
        upright.as_deref().unwrap_or(&self.bytes)
    }

    fn positions(&self) -> Result<&PositionsData, String> {
        self.positions
            .get_or_init(|| build_positions_data(self.readable(), self.lopdf_meta()?))
            .as_ref()
            .map_err(Clone::clone)
    }
}

/// Type 3 fonts whose glyphs the extractor would put under their line (56.0): the place of the sign that makes it.
///
/// It takes a `FontMatrix` that mirrors y for one of dvips, whose glyphs still rise in positive y and stand on
/// their line by a text matrix that mirrors too. Chrome and all else that writes with Skia mirrors it for glyphs
/// that rise in negative y, as their `FontBBox` says (`[-13 234 948 -700]`). Every web page saved as a PDF in an
/// OpenType font has those, and its words were read a line lower than they are: highlights lay under them, and a
/// box drawn over a line quoted the one above. Without the sign the extractor puts them right, and it uses the
/// number for nothing else.
fn upside_down_type3(doc: &lopdf::Document, bytes: &[u8]) -> Vec<usize> {
    let number = |o: &lopdf::Object| match o {
        lopdf::Object::Reference(id) => doc.get_object(*id).ok()?.as_float().ok(),
        o => o.as_float().ok(),
    };
    let numbers = |font: &lopdf::Dictionary, key: &[u8]| -> Option<Vec<f32>> {
        let array = match font.get(key).ok()? {
            lopdf::Object::Reference(id) => doc.get_object(*id).ok()?,
            o => o,
        };
        array.as_array().ok()?.iter().map(number).collect()
    };
    doc.objects
        .iter()
        .filter(|(_, object)| {
            let Ok(font) = object.as_dict() else {
                return false;
            };
            let type3 = font.get(b"Subtype").and_then(|o| o.as_name());
            type3.is_ok_and(|n| n == b"Type3")
                && numbers(font, b"FontMatrix").is_some_and(|m| m.len() == 6 && m[3] < 0.0)
                && numbers(font, b"FontBBox").is_some_and(|b| b.len() == 4 && b[1] + b[3] < 0.0)
        })
        .filter_map(|(id, _)| {
            let lopdf::xref::XrefEntry::Normal { offset, .. } = doc.reference_table.get(id.0)?
            else {
                return None; // inside a compressed stream: Skia writes none, and what repacks its files is rare
            };
            fourth_sign(bytes.get(*offset as usize..)?).map(|at| *offset as usize + at)
        })
        .collect()
}

/// Where the minus of the fourth number of the object's `/FontMatrix [a b c d e f]` is.
fn fourth_sign(object: &[u8]) -> Option<usize> {
    let find = |from: usize, needle: &[u8]| {
        let rest = object.get(from..)?;
        rest.windows(needle.len())
            .position(|w| w == needle)
            .map(|at| from + at)
    };
    let end = find(0, b"endobj")?;
    let open = find(find(0, b"/FontMatrix")?, b"[")?;
    let close = find(open, b"]").filter(|&c| c < end)?;
    let number = |&at: &usize| {
        let part = |b: u8| b.is_ascii_digit() || b == b'.';
        (part(object[at]) || object[at] == b'-') && !part(object[at - 1]) && object[at - 1] != b'-'
    };
    (open + 1..close)
        .filter(number)
        .nth(3)
        .filter(|&at| object[at] == b'-')
}

/// A Chinese, Japanese or Korean font that names its CMap (`/GBK-EUC-H`,
/// `/UniJIS-UCS2-V`) and has no ToUnicode (58.0). What its codes stand for is
/// in tables Adobe publishes, which pdf.js has and the extractor has not: it
/// answers U+FFFD, or the bytes read as Latin.
fn names_its_cmap(doc: &lopdf::Document, font: &lopdf::Dictionary) -> bool {
    let of = |dict: &lopdf::Dictionary, key: &[u8]| -> Option<lopdf::Object> {
        Some(doc.dereference(dict.get(key).ok()?).ok()?.1.clone())
    };
    let named = |key: &[u8]| of(font, key).and_then(|o| o.as_name().map(<[u8]>::to_vec).ok());
    if named(b"Subtype").as_deref() != Some(b"Type0")
        || font.has(b"ToUnicode")
        || named(b"Encoding").is_none_or(|n| n.starts_with(b"Identity"))
    {
        return false;
    }
    let ordering = || {
        let array = of(font, b"DescendantFonts")?;
        let cid_font = doc.dereference(array.as_array().ok()?.first()?).ok()?.1;
        let info = of(cid_font.as_dict().ok()?, b"CIDSystemInfo")?;
        of(info.as_dict().ok()?, b"Ordering")?
            .as_str()
            .map(<[u8]>::to_vec)
            .ok()
    };
    matches!(
        ordering().as_deref(),
        Some(b"GB1" | b"CNS1" | b"Japan1" | b"Korea1")
    )
}

/// The pages that show text in such a font, in themselves or in a form drawn on them.
fn named_cmap_pages(
    doc: &lopdf::Document,
    pages: &BTreeMap<u32, lopdf::ObjectId>,
) -> NamedCmapPages {
    let known: std::collections::HashSet<lopdf::ObjectId> = doc
        .objects
        .iter()
        .filter(|(_, o)| o.as_dict().is_ok_and(|font| names_its_cmap(doc, font)))
        .map(|(id, _)| *id)
        .collect();
    if known.is_empty() {
        return HashMap::new(); // nearly every document: its pages are not looked through
    }
    pages
        .iter()
        .filter_map(|(&page, &id)| {
            let mut found = PageFonts::default();
            let mut at = Some(id);
            // A page without resources of its own has its parent's.
            for _ in 0..32 {
                let Some(dict) = at.and_then(|id| doc.get_dictionary(id).ok()) else {
                    break;
                };
                if let Ok(resources) = dict.get(b"Resources") {
                    found.add(doc, resources, 0);
                    break;
                }
                at = dict.get(b"Parent").ok().and_then(|p| p.as_reference().ok());
            }
            (!found.fonts.is_disjoint(&known)).then_some((page, found.names))
        })
        .collect()
}

#[derive(Default)]
struct PageFonts {
    fonts: std::collections::HashSet<lopdf::ObjectId>,
    names: std::collections::HashSet<String>,
    forms: std::collections::HashSet<lopdf::ObjectId>,
}

impl PageFonts {
    fn add(&mut self, doc: &lopdf::Document, resources: &lopdf::Object, depth: u8) {
        let dict = |o: &lopdf::Object| {
            let (_, o) = doc.dereference(o).ok()?;
            o.as_dict().ok().cloned()
        };
        let Some(resources) = dict(resources) else {
            return;
        };
        for (name, font) in resources.get(b"Font").ok().and_then(dict).iter().flatten() {
            if let Ok(id) = font.as_reference() {
                self.fonts.insert(id);
            }
            let base = dict(font)
                .and_then(|f| f.get(b"BaseFont").ok()?.as_name().ok().map(<[u8]>::to_vec));
            let name = base.unwrap_or_else(|| name.clone());
            self.names
                .insert(String::from_utf8_lossy(&name).into_owned());
        }
        if depth >= 4 {
            return;
        }
        for (_, form) in resources
            .get(b"XObject")
            .ok()
            .and_then(dict)
            .iter()
            .flatten()
        {
            let Ok(id) = form.as_reference() else {
                continue;
            };
            if !self.forms.insert(id) {
                continue;
            }
            let form = doc.get_object(id).and_then(|o| o.as_stream());
            if let Some(own) = form.ok().and_then(|f| f.dict.get(b"Resources").ok()) {
                self.add(doc, own, depth + 1);
            }
        }
    }
}

fn pdf_string_text(obj: &lopdf::Object) -> Option<String> {
    match obj {
        lopdf::Object::String(bytes, _) => {
            if bytes.starts_with(&[0xFE, 0xFF]) && bytes.len() >= 2 {
                let units: Vec<u16> = bytes[2..]
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|c| u16::from_be_bytes(*c))
                    .collect();
                String::from_utf16(&units).ok()
            } else {
                Some(String::from_utf8_lossy(bytes).into_owned())
            }
        }
        lopdf::Object::Name(bytes) => Some(String::from_utf8_lossy(bytes).into_owned()),
        _ => None,
    }
}

/// A place a link or a named destination points to.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Dest {
    page: u32,
    /// The point to bring to the top of the view, in PDF space.
    at: Option<(f32, f32)>,
}

/// The point an explicit destination names, by its fit type. A page to show
/// whole (`/Fit`) names none, nor does an omitted top (`null` keeps the
/// reader's place) or one at or under the page's foot, which writers use for
/// "somewhere on this page".
fn dest_point(doc: &lopdf::Document, arr: &[lopdf::Object]) -> Option<(f32, f32)> {
    let num = |i: usize| -> Option<f32> {
        let v = match arr.get(i)? {
            lopdf::Object::Reference(id) => doc.get_object(*id).ok()?,
            other => other,
        };
        match v {
            lopdf::Object::Integer(n) => Some(*n as f32),
            lopdf::Object::Real(r) if r.is_finite() => Some(*r),
            _ => None,
        }
    };
    let (x, y) = match arr.get(1)?.as_name().ok()? {
        b"XYZ" => (num(2), num(3)?),
        b"FitH" | b"FitBH" => (None, num(2)?),
        b"FitR" => (num(2), num(5)?),
        _ => return None,
    };
    (y > 0.0).then_some((x.unwrap_or(0.0), y))
}

fn resolve_dest_array(
    doc: &lopdf::Document,
    arr: &[lopdf::Object],
    obj_to_page: &HashMap<lopdf::ObjectId, u32>,
    page_count: u32,
) -> Option<Dest> {
    let page = match arr.first()? {
        lopdf::Object::Reference(id) => obj_to_page.get(id).copied(),
        lopdf::Object::Integer(idx) if *idx >= 0 => {
            let p = (*idx as u32) + 1;
            (p >= 1 && p <= page_count).then_some(p)
        }
        _ => None,
    }?;
    Some(Dest {
        page,
        at: dest_point(doc, arr),
    })
}

fn collect_name_tree_dests(
    doc: &lopdf::Document,
    node_obj: &lopdf::Object,
    obj_to_page: &HashMap<lopdf::ObjectId, u32>,
    page_count: u32,
    depth: usize,
    out: &mut HashMap<String, Dest>,
) {
    if depth > 16 {
        return;
    }
    let dict = match node_obj {
        lopdf::Object::Reference(id) => match doc.get_dictionary(*id) {
            Ok(d) => d,
            Err(_) => return,
        },
        lopdf::Object::Dictionary(d) => d,
        _ => return,
    };
    if let Ok(names_obj) = dict.get(b"Names") {
        let arr = match names_obj {
            lopdf::Object::Reference(id) => {
                doc.get_object(*id).ok().and_then(|o| o.as_array().ok())
            }
            lopdf::Object::Array(a) => Some(a),
            _ => None,
        };
        if let Some(arr) = arr {
            for pair in arr.as_chunks::<2>().0 {
                if let Some(name) = pdf_string_text(&pair[0]) {
                    if let Some(p) =
                        resolve_dest_value(doc, &pair[1], obj_to_page, page_count, None)
                    {
                        out.insert(name, p);
                    }
                }
            }
        }
    }
    if let Ok(kids_obj) = dict.get(b"Kids") {
        let arr = match kids_obj {
            lopdf::Object::Reference(id) => {
                doc.get_object(*id).ok().and_then(|o| o.as_array().ok())
            }
            lopdf::Object::Array(a) => Some(a),
            _ => None,
        };
        if let Some(arr) = arr {
            for kid in arr {
                collect_name_tree_dests(doc, kid, obj_to_page, page_count, depth + 1, out);
            }
        }
    }
}

fn resolve_dest_value(
    doc: &lopdf::Document,
    val: &lopdf::Object,
    obj_to_page: &HashMap<lopdf::ObjectId, u32>,
    page_count: u32,
    named_dests: Option<&HashMap<String, Dest>>,
) -> Option<Dest> {
    let mut visited = std::collections::HashSet::new();
    resolve_dest_value_bounded(
        doc,
        val,
        obj_to_page,
        page_count,
        named_dests,
        0,
        &mut visited,
    )
}

fn resolve_dest_value_bounded(
    doc: &lopdf::Document,
    val: &lopdf::Object,
    obj_to_page: &HashMap<lopdf::ObjectId, u32>,
    page_count: u32,
    named_dests: Option<&HashMap<String, Dest>>,
    depth: usize,
    visited: &mut std::collections::HashSet<lopdf::ObjectId>,
) -> Option<Dest> {
    if depth > 16 {
        return None;
    }
    let resolved = match val {
        lopdf::Object::Reference(id) => {
            if !visited.insert(*id) {
                return None;
            }
            doc.get_object(*id).ok()?
        }
        other => other,
    };
    match resolved {
        lopdf::Object::Array(arr) => resolve_dest_array(doc, arr, obj_to_page, page_count),
        lopdf::Object::Dictionary(d) => {
            let inner = d.get(b"D").ok()?;
            resolve_dest_value_bounded(
                doc,
                inner,
                obj_to_page,
                page_count,
                named_dests,
                depth + 1,
                visited,
            )
        }
        lopdf::Object::String(_, _) | lopdf::Object::Name(_) => {
            let name = pdf_string_text(resolved)?;
            named_dests?.get(&name).copied()
        }
        _ => None,
    }
}

fn build_named_dests(
    doc: &lopdf::Document,
    obj_to_page: &HashMap<lopdf::ObjectId, u32>,
    page_count: u32,
) -> HashMap<String, Dest> {
    let mut out = HashMap::new();
    let Ok(catalog) = doc.catalog() else {
        return out;
    };
    if let Ok(dests_obj) = catalog.get(b"Dests") {
        let dict = match dests_obj {
            lopdf::Object::Reference(id) => doc.get_dictionary(*id).ok(),
            lopdf::Object::Dictionary(d) => Some(d),
            _ => None,
        };
        if let Some(dict) = dict {
            for (k, v) in dict.iter() {
                let key = String::from_utf8_lossy(k).into_owned();
                if let Some(p) = resolve_dest_value(doc, v, obj_to_page, page_count, None) {
                    out.insert(key, p);
                }
            }
        }
    }
    if let Ok(names_obj) = catalog.get(b"Names") {
        let names_dict = match names_obj {
            lopdf::Object::Reference(id) => doc.get_dictionary(*id).ok(),
            lopdf::Object::Dictionary(d) => Some(d),
            _ => None,
        };
        if let Some(names_dict) = names_dict {
            if let Ok(dests_tree) = names_dict.get(b"Dests") {
                collect_name_tree_dests(doc, dests_tree, obj_to_page, page_count, 0, &mut out);
            }
        }
    }
    out
}

fn annot_rect(doc: &lopdf::Document, dict: &lopdf::Dictionary) -> Option<Rect> {
    let obj = dict.get(b"Rect").ok()?;
    let arr = match obj {
        lopdf::Object::Reference(id) => doc.get_object(*id).ok()?.as_array().ok()?,
        lopdf::Object::Array(a) => a,
        _ => return None,
    };
    let num = |o: &lopdf::Object| -> Option<f32> {
        let o = match o {
            lopdf::Object::Reference(id) => doc.get_object(*id).ok()?,
            other => other,
        };
        match o {
            lopdf::Object::Integer(i) => Some(*i as f32),
            lopdf::Object::Real(r) => Some(*r),
            _ => None,
        }
    };
    if arr.len() < 4 {
        return None;
    }
    let (x0, y0, x1, y1) = (num(&arr[0])?, num(&arr[1])?, num(&arr[2])?, num(&arr[3])?);
    let x = x0.min(x1);
    let y = y0.min(y1);
    let width = (x1 - x0).abs();
    let height = (y1 - y0).abs();
    (width > 0.0 && height > 0.0).then_some(Rect {
        x,
        y,
        width,
        height,
    })
}

fn parse_lopdf_meta(bytes: &[u8]) -> Result<LopdfMeta, String> {
    let Ok(mut doc) =
        lopdf::Document::load_mem_with_options(bytes, bounded_load_options(Some(String::new())))
            .or_else(|_| lopdf::Document::load_mem_with_options(bytes, bounded_load_options(None)))
    else {
        check_raw_streams(bytes, None)?;
        return Ok(LopdfMeta {
            origins: Vec::new(),
            goto_links: Vec::new(),
            has_struct_tree: false,
            upside_down: Vec::new(),
            named_cmaps: HashMap::new(),
        });
    };
    if doc.is_encrypted() {
        let _ = doc.decrypt("");
    }
    check_inflated_sizes(&doc, bytes)?;
    let has_struct_tree = doc.catalog().is_ok_and(|cat| cat.has(b"StructTreeRoot"));
    let pages: BTreeMap<u32, lopdf::ObjectId> = doc.get_pages();
    let page_count = pages.len() as u32;
    let origins: Vec<(f32, f32)> = pages.values().map(|&id| visible_origin(&doc, id)).collect();
    let upside_down = upside_down_type3(&doc, bytes);
    let named_cmaps = named_cmap_pages(&doc, &pages);
    if pages.len() > POSITIONS_PAGE_LIMIT {
        return Ok(LopdfMeta {
            origins,
            goto_links: Vec::new(),
            has_struct_tree,
            upside_down,
            named_cmaps,
        });
    }
    let obj_to_page: HashMap<lopdf::ObjectId, u32> =
        pages.iter().map(|(&num, &id)| (id, num)).collect();
    let named_dests = build_named_dests(&doc, &obj_to_page, page_count);
    let mut goto_links = Vec::new();

    for (&page_num, &page_id) in &pages {
        let Ok(page_dict) = doc.get_dictionary(page_id) else {
            continue;
        };
        let annots = match page_dict.get(b"Annots") {
            Ok(lopdf::Object::Array(a)) => Some(a.clone()),
            Ok(lopdf::Object::Reference(id)) => doc
                .get_object(*id)
                .ok()
                .and_then(|o| o.as_array().ok())
                .cloned(),
            _ => None,
        };
        let Some(annots) = annots else { continue };
        for annot in &annots {
            let dict = match annot {
                lopdf::Object::Reference(id) => match doc.get_dictionary(*id) {
                    Ok(d) => d,
                    Err(_) => continue,
                },
                lopdf::Object::Dictionary(d) => d,
                _ => continue,
            };
            if dict.get(b"Subtype").ok().and_then(|o| o.as_name().ok()) != Some(b"Link") {
                continue;
            }
            let Some(rect) = annot_rect(&doc, dict) else {
                continue;
            };
            let mut target = dict.get(b"Dest").ok().and_then(|d| {
                resolve_dest_value(&doc, d, &obj_to_page, page_count, Some(&named_dests))
            });
            if target.is_none() {
                if let Ok(action_obj) = dict.get(b"A") {
                    let action_dict = match action_obj {
                        lopdf::Object::Reference(id) => doc.get_dictionary(*id).ok(),
                        lopdf::Object::Dictionary(d) => Some(d),
                        _ => None,
                    };
                    if let Some(ad) = action_dict {
                        let subtype = ad.get(b"S").ok().and_then(|o| o.as_name().ok());
                        if subtype == Some(b"GoTo") {
                            target = ad.get(b"D").ok().and_then(|d| {
                                resolve_dest_value(
                                    &doc,
                                    d,
                                    &obj_to_page,
                                    page_count,
                                    Some(&named_dests),
                                )
                            });
                        } else if subtype == Some(b"URI") {
                            if let Some(uri) = ad.get(b"URI").ok().and_then(pdf_string_text) {
                                if let Some(frag) = uri.strip_prefix('#') {
                                    target = named_dests.get(frag).copied();
                                }
                            }
                        }
                    }
                }
            }
            if let Some(tp) = target {
                goto_links.push(Link {
                    page: page_num,
                    url: format!("pagewise-goto:{}", tp.page),
                    context: String::new(),
                    rect,
                    target: tp.at,
                });
            }
        }
    }

    Ok(LopdfMeta {
        origins,
        goto_links,
        has_struct_tree,
        upside_down,
        named_cmaps,
    })
}

/// Detect and reorder borderless two-column blocks (e.g. side-by-side contract
/// signature blocks) where at least 3 consecutive row-pairs share baselines
/// across an empty gutter of at least 40pt (`L0 R0 L1 R1 L2 R2` → `L0 L1 L2 R0 R1 R2`), returning
/// the column-separated Markdown replacement pairs `(interleaved, separated)` per page.
fn reorder_two_column_blocks(
    by_page: &mut HashMap<u32, Vec<TextItemRect>>,
) -> HashMap<u32, ColumnBlocks> {
    let mut blocks_by_page: HashMap<u32, ColumnBlocks> = HashMap::new();
    for (&page, items) in by_page.iter_mut() {
        let mut i = 0;
        while i + 5 < items.len() {
            let l0 = &items[i];
            let r0 = &items[i + 1];
            let same_row0 = (l0.rect.y - r0.rect.y).abs() <= 2.5;
            let gutter0 = r0.rect.x - (l0.rect.x + l0.rect.width);
            // A LaTeX/IEEE column gutter is 10–14pt, under the 40pt kept for anything else:
            // there both columns must be lines of prose set justified, as tables and diagram labels are not (v31.4).
            let narrow = |g: f32, h: f32| g >= (h * 0.8).max(6.0) && g < 40.0;
            let prose = l0.rect.width >= 100.0 && r0.rect.width >= 100.0;
            let min_gutter0 = if prose && narrow(gutter0, l0.rect.height) {
                0.0
            } else {
                40.0
            };
            if !same_row0
                || gutter0 < min_gutter0
                || gutter0 <= 0.0
                || l0.rect.width > 280.0
                || r0.rect.width > 280.0
            {
                i += 1;
                continue;
            }
            let lx = l0.rect.x;
            let rx = r0.rect.x;
            let mut pairs = 1usize;
            let mut prev_y = l0.rect.y;
            while i + pairs * 2 + 1 < items.len() {
                let lk = &items[i + pairs * 2];
                let rk = &items[i + pairs * 2 + 1];
                let dy = prev_y - lk.rect.y;
                let same_y = (lk.rect.y - rk.rect.y).abs() <= 2.5;
                let gutter = rk.rect.x - (lk.rect.x + lk.rect.width);
                if !same_y
                    || !(2.0..=40.0).contains(&dy)
                    || (lk.rect.x - lx).abs() > 8.0
                    || (rk.rect.x - rx).abs() > 8.0
                    || gutter < min_gutter0
                    || gutter <= 0.0
                    || lk.rect.width > 280.0
                    || rk.rect.width > 280.0
                {
                    break;
                }
                prev_y = lk.rect.y;
                pairs += 1;
            }
            let justified = |side: usize| {
                let edges: Vec<f32> = (0..pairs)
                    .map(|k| {
                        let r = &items[i + k * 2 + side].rect;
                        r.x + r.width
                    })
                    .collect();
                let max = edges.iter().cloned().fold(f32::MIN, f32::max);
                edges.iter().filter(|&&e| max - e <= 2.0).count() * 3 >= pairs * 2
            };
            if pairs >= 3 && (min_gutter0 >= 40.0 || (justified(0) && justified(1))) {
                let mut left_items = Vec::with_capacity(pairs);
                let mut right_items = Vec::with_capacity(pairs);
                let mut left_texts = Vec::with_capacity(pairs);
                let mut right_texts = Vec::with_capacity(pairs);
                for k in 0..pairs {
                    let lk = items[i + k * 2].clone();
                    let rk = items[i + k * 2 + 1].clone();
                    left_texts.push(lk.text.trim().to_string());
                    right_texts.push(rk.text.trim().to_string());
                    left_items.push(lk);
                    right_items.push(rk);
                }
                for (offset, it) in left_items.into_iter().chain(right_items).enumerate() {
                    items[i + offset] = it;
                }
                blocks_by_page
                    .entry(page)
                    .or_default()
                    .push((left_texts, right_texts));
                i += pairs * 2;
            } else {
                i += 1;
            }
        }
    }
    blocks_by_page
}

/// The least that parts two columns: words set justified stand nearer to each other.
const COLUMN_GAP: f32 = 4.0;
/// Lines of prose a page needs on both sides before it is taken for one in two columns.
const COLUMN_LINES: usize = 4;

/// Put the runs of a page set in two columns one column after the other, as they are read and as the page's text
/// already has them (56.0). The extractor lists them by height, a line of one, then a line of the other: a sentence of
/// more than a line was not found where the columns are close, and a mark on it was lost in the next version.
///
/// What crosses the gap (a heading, a figure's title) stays between what is above it and below it, and so do rows
/// that are no prose on either side: a table over the width of the page is read across.
fn order_by_column(items: &mut Vec<TextItemRect>) {
    let right_to_left = |t: &str| t.chars().any(|c| ('\u{590}'..'\u{900}').contains(&c));
    if items.iter().filter(|i| right_to_left(&i.text)).count() * 2 > items.len() {
        return;
    }
    let end = |i: usize| items[i].rect.x + items[i].rect.width;
    // The page's lines from the top, each from the left.
    let mut order: Vec<usize> = (0..items.len()).collect();
    order.sort_by(|&a, &b| items[b].rect.y.total_cmp(&items[a].rect.y));
    let mut rows: Vec<Vec<usize>> = Vec::new();
    for i in order {
        match rows.last_mut() {
            Some(row) if (items[row[0]].rect.y - items[i].rect.y).abs() <= 1.5 => row.push(i),
            _ => rows.push(vec![i]),
        }
    }
    for row in &mut rows {
        row.sort_by(|&a, &b| items[a].rect.x.total_cmp(&items[b].rect.x));
    }

    // Where the right column begins: the most lines do there, after a gap.
    let mut starts: Vec<f32> = Vec::new();
    for row in &rows {
        let mut to = f32::MIN;
        for &i in row {
            if items[i].rect.x - to >= COLUMN_GAP {
                starts.push(items[i].rect.x);
            }
            to = to.max(end(i));
        }
    }
    starts.sort_by(f32::total_cmp);
    let left = starts.first().copied().unwrap_or(0.0);
    let right = (0..items.len()).map(end).fold(f32::MIN, f32::max);
    let begins_at = |x: f32| starts.iter().filter(|&&s| (s - x).abs() <= 1.0).count();
    let Some(gap) = starts
        .iter()
        .copied()
        .filter(|&x| x - left >= (right - left) * 0.4 && x - left <= (right - left) * 0.6)
        .max_by_key(|&x| begins_at(x))
    else {
        return;
    };
    let width = (gap - left).min(right - gap) - COLUMN_GAP;
    let crosses = |i: usize| items[i].rect.x < gap - 2.0 && end(i) > gap - COLUMN_GAP;
    // Whether one side of a line is prose: all but the last line of a paragraph fill the column.
    let prose = |side: &[usize]| {
        let mut to = f32::MAX;
        side.last()
            .is_some_and(|&l| end(l) - items[side[0]].rect.x >= width * 0.6)
            && side.iter().all(|&i| {
                let apart = items[i].rect.x - std::mem::replace(&mut to, end(i));
                apart < items[i].rect.height * 2.0
            })
    };
    let sides = |row: &[usize]| {
        let cut = row.partition_point(|&i| items[i].rect.x < gap - 2.0);
        (
            prose(&row[..cut]),
            prose(&row[cut..]),
            cut > 0 && cut < row.len(),
        )
    };
    let whole = |row: &[usize]| row.iter().any(|&i| crosses(i));
    let (mut of_left, mut of_right, mut over) = (0, 0, 0);
    for row in &rows {
        if whole(row) {
            over += 1;
        } else {
            let (l, r, _) = sides(row);
            of_left += usize::from(l);
            of_right += usize::from(r);
        }
    }
    if width < 100.0 || of_left.min(of_right) < COLUMN_LINES || over > of_left + of_right {
        return;
    }

    // Bands of columns, and between them the lines over both.
    let across: Vec<bool> = rows
        .iter()
        .map(|row| matches!(sides(row), (false, false, true)))
        .collect();
    let mut key = vec![(0usize, 0usize, 0usize); items.len()];
    let mut band = 0;
    for (n, row) in rows.iter().enumerate() {
        let table = across[n] && (n > 0 && across[n - 1] || across.get(n + 1) == Some(&true));
        let one = whole(row) || table;
        if one {
            band += 1;
        }
        for &i in row {
            key[i] = (band, usize::from(!one && items[i].rect.x >= gap - 2.0), i);
        }
        if one {
            band += 1;
        }
    }
    let mut order: Vec<usize> = (0..items.len()).collect();
    order.sort_by_key(|&i| key[i]);
    if order.iter().enumerate().any(|(n, &i)| n != i) {
        *items = order.iter().map(|&i| items[i].clone()).collect();
    }
}

fn apply_two_column_markdown_fix(md: &str, left: &[String], right: &[String]) -> String {
    if left.len() != right.len() || left.is_empty() || md.contains("|---") {
        return md.to_string();
    }
    let separated = format!("{}\n\n{}", left.join("\n"), right.join("\n"));
    let row_lines: Vec<String> = left
        .iter()
        .zip(right.iter())
        .map(|(l, r)| format!("{l} {r}"))
        .collect();
    let space_joined = row_lines.join(" ");
    if md.contains(&space_joined) {
        return md.replacen(&space_joined, &separated, 1);
    }
    let newline_joined = row_lines.join("\n");
    if md.contains(&newline_joined) {
        return md.replacen(&newline_joined, &separated, 1);
    }
    md.to_string()
}

/// A page whose text mostly runs sideways comes back from the reader in the text's own
/// turned frame: below the page (`y < 0`) for text turned a quarter left, left of it
/// (`x < 0`) a quarter right. Highlights, links and figures there were drawn off the page;
/// this turns them back into the page's frame (v31.4).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Turn {
    None,
    Left,
    Right,
}

fn page_turn<'a>(rects: impl Iterator<Item = (f32, f32, f32, f32)> + 'a) -> Turn {
    let (mut n, mut below, mut left) = (0usize, 0usize, 0usize);
    for (x, y, w, h) in rects {
        n += 1;
        below += usize::from(y + h <= 0.5);
        left += usize::from(x + w <= 0.5);
    }
    if n > 0 && below * 2 > n {
        Turn::Left
    } else if n > 0 && left * 2 > n {
        Turn::Right
    } else {
        Turn::None
    }
}

fn unturn(turn: Turn, x: f32, y: f32, w: f32, h: f32) -> (f32, f32, f32, f32) {
    match turn {
        Turn::None => (x, y, w, h),
        Turn::Left => (-(y + h), x, h, w),
        Turn::Right => (y, -(x + w), h, w),
    }
}

fn page_turns(items: &[pdf_inspector::types::TextItem]) -> HashMap<u32, Turn> {
    let mut by_page: HashMap<u32, Vec<(f32, f32, f32, f32)>> = HashMap::new();
    for item in items
        .iter()
        .filter(|i| matches!(i.item_type, ItemType::Text) && !i.text.trim().is_empty())
    {
        by_page
            .entry(item.page)
            .or_default()
            .push((item.x, item.y, item.width, item.height));
    }
    by_page
        .into_iter()
        .map(|(page, rects)| (page, page_turn(rects.into_iter())))
        .collect()
}

/// Why a run of text cannot be seen on the page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Invisibility {
    /// Render mode 3 (neither fill nor stroke) or 7 (clip only).
    NotPainted,
    /// Filled near-white: invisible on the white page it is usually on.
    WhiteFill,
    /// Glyphs under 1 pt: there, but too small for anyone to read.
    Tiny,
}

/// A text run a reader cannot see, before the image check.
struct HiddenRun {
    page: u32,
    rect: Rect,
    chars: u32,
    reason: Invisibility,
}

/// Rendered em size under which text cannot be read (points).
const TINY_TEXT_PT: f32 = 1.0;
/// Each of red, green and blue at or above this reads as white fill.
const WHITE_FILL_MIN: u8 = 245;

/// Whether `item`'s glyphs are invisible to a reader, and why. Only text that
/// extraction returned is judged — it is what reaches the model.
fn invisibility(item: &pdf_inspector::types::TextItem) -> Option<Invisibility> {
    let mode = item.render_mode;
    if matches!(mode, Some(3 | 7)) {
        return Some(Invisibility::NotPainted);
    }
    // Rendered em: the box height for horizontal text, its width for a run
    // turned a quarter (where `height` is the advance).
    let quarter = (45.0..135.0).contains(&item.rotation) || (225.0..315.0).contains(&item.rotation);
    let em = if quarter { item.width } else { item.height };
    if em > 0.0 && em < TINY_TEXT_PT {
        return Some(Invisibility::Tiny);
    }
    let fills = matches!(mode, None | Some(0 | 2 | 4 | 6));
    // Stroked too (2, 6): a coloured outline shows even with a white fill.
    let stroked_visibly = matches!(mode, Some(2 | 6))
        && item
            .stroke_color
            .is_some_and(|c| c.iter().any(|&v| v < WHITE_FILL_MIN));
    if fills
        && !stroked_visibly
        && item
            .fill_color
            .is_some_and(|c| c.iter().all(|&v| v >= WHITE_FILL_MIN))
    {
        return Some(Invisibility::WhiteFill);
    }
    None
}

/// Whether `a` lies mostly (more than half its area) over `b`.
fn mostly_over(a: &Rect, b: &Rect) -> bool {
    let x1 = a.x.max(b.x);
    let y1 = a.y.max(b.y);
    let x2 = (a.x + a.width).min(b.x + b.width);
    let y2 = (a.y + a.height).min(b.y + b.height);
    let area = a.width.max(0.0) * a.height.max(0.0);
    if area <= 0.0 {
        // A run with no extent is over the image its origin is in.
        return a.x >= b.x && a.x <= b.x + b.width && a.y >= b.y && a.y <= b.y + b.height;
    }
    x2 > x1 && y2 > y1 && (x2 - x1) * (y2 - y1) * 2.0 > area
}

/// Hidden characters per page. Unpainted or white text over an image is not
/// counted: an OCR text layer over a scanned page is unpainted by design, and
/// white lettering over a dark photo is visible. Tiny text always counts.
fn hidden_text_chars(runs: &[HiddenRun], figures: &[Figure]) -> HashMap<u32, u32> {
    let mut out: HashMap<u32, u32> = HashMap::new();
    for run in runs {
        let over_image = run.reason != Invisibility::Tiny
            && figures
                .iter()
                .any(|f| f.page == run.page && mostly_over(&run.rect, &f.rect));
        if !over_image {
            *out.entry(run.page).or_default() += run.chars;
        }
    }
    out
}

fn build_positions_data(bytes: &[u8], meta: &LopdfMeta) -> Result<PositionsData, String> {
    let items = extract_text_with_positions_mem(bytes).map_err(map_err)?;
    let turns = page_turns(&items);
    let mut by_page: HashMap<u32, Vec<TextItemRect>> = HashMap::new();
    let mut mcid_runs: Vec<(u32, i64, String)> = Vec::new();
    let mut links = Vec::new();
    let mut links_by_page: HashMap<u32, Vec<(String, f32, f32)>> = HashMap::new();
    let mut figures = Vec::new();
    let mut hidden_candidates: Vec<HiddenRun> = Vec::new();

    for item in items {
        let (dx, dy) = origin_of(&meta.origins, item.page);
        let turn = turns.get(&item.page).copied().unwrap_or(Turn::None);
        let (x, y, width, height) = unturn(turn, item.x, item.y, item.width, item.height);
        let rect = Rect {
            x: x + dx,
            y: y + dy,
            width,
            height,
        };
        if let Some(mcid) = item.mcid {
            mcid_runs.push((item.page, mcid, item.text.clone()));
        }
        match item.item_type {
            ItemType::Link(url) => {
                if !url.starts_with('#') {
                    links_by_page
                        .entry(item.page)
                        .or_default()
                        .push((url.clone(), rect.x, rect.y));
                    links.push(Link {
                        page: item.page,
                        url,
                        context: String::new(),
                        rect,
                        target: None,
                    });
                }
            }
            ItemType::Image => {
                // Ignore tiny decorative icons / 1x1 tracking rasters so they
                // neither masquerade as Figure #1 nor force Vision on blank pages (30.0).
                if rect.width >= 16.0 && rect.height >= 16.0 {
                    figures.push(Figure {
                        page: item.page,
                        rect,
                    });
                }
            }
            ItemType::Text => {
                if let Some(reason) = invisibility(&item) {
                    let chars = item.text.chars().filter(|c| !c.is_whitespace()).count() as u32;
                    if chars > 0 {
                        hidden_candidates.push(HiddenRun {
                            page: item.page,
                            rect,
                            chars,
                            reason,
                        });
                    }
                }
                if !item.text.trim().is_empty() && item.width > 0.0 && item.height > 0.0 {
                    by_page.entry(item.page).or_default().push(TextItemRect {
                        text: compose_tex_accents(&item.text),
                        rect,
                    });
                }
            }
            _ => {}
        }
    }

    for g in &meta.goto_links {
        let dup = links_by_page.get(&g.page).is_some_and(|existing| {
            existing.iter().any(|(url, lx, ly)| {
                *url == g.url && (lx - g.rect.x).abs() < 1.0 && (ly - g.rect.y).abs() < 1.0
            })
        });
        if !dup {
            links_by_page
                .entry(g.page)
                .or_default()
                .push((g.url.clone(), g.rect.x, g.rect.y));
            links.push(g.clone());
        }
    }

    for link in links.iter_mut() {
        let page_items = by_page.get(&link.page).map(Vec::as_slice).unwrap_or(&[]);
        link.context = link_context(link, page_items);
    }

    let two_col_blocks = reorder_two_column_blocks(&mut by_page);
    for (page, items) in by_page.iter_mut() {
        if turns.get(page).copied().unwrap_or(Turn::None) == Turn::None {
            order_by_column(items);
        }
    }
    let hidden_chars = hidden_text_chars(&hidden_candidates, &figures);

    Ok(PositionsData {
        by_page,
        mcid_runs,
        links,
        figures,
        two_col_blocks,
        hidden_chars,
    })
}

fn structure_outline(cached: &CachedPdf, page_count: usize) -> Vec<Heading> {
    if page_count > POSITIONS_PAGE_LIMIT
        || !cached.lopdf_meta().is_ok_and(|meta| meta.has_struct_tree)
    {
        return Vec::new();
    }
    let Ok(elements) = extract_structure_elements_mem(&cached.bytes, None) else {
        return Vec::new();
    };
    if elements.is_empty() {
        return Vec::new();
    }
    // (page, mcid) -> level. Only heading roles; everything else is body.
    let roles: HashMap<(u32, i64), u8> = elements
        .into_iter()
        .filter_map(|e| heading_level(&e.role).map(|l| ((e.page, e.mcid), l)))
        .collect();
    if roles.is_empty() {
        return Vec::new();
    }

    let Ok(pos) = cached.positions() else {
        return Vec::new();
    };

    let mut out: Vec<Heading> = Vec::new();
    // Runs carrying the same mcid are one heading split across draw calls;
    // joining them is what turns "Chapter", " ", "One" back into a title.
    let mut current: Option<((u32, i64), u8, String)> = None;
    for (page, mcid, text_piece) in &pos.mcid_runs {
        let key = (*page, *mcid);
        let Some(&level) = roles.get(&key) else {
            continue;
        };
        match current.as_mut() {
            Some((k, _, text)) if *k == key => {
                if !text.ends_with(' ') && !text_piece.starts_with(' ') {
                    text.push(' ');
                }
                text.push_str(text_piece);
            }
            _ => {
                if let Some((k, level, text)) = current.take() {
                    push_structure_heading(&mut out, k.0, level, &text);
                }
                current = Some((key, level, text_piece.clone()));
            }
        }
        if out.len() >= MAX_OUTLINE_ENTRIES {
            return out;
        }
    }
    if let Some((k, level, text)) = current.take() {
        push_structure_heading(&mut out, k.0, level, &text);
    }
    out
}

/// `H1`..`H6` (and bare `H`) to the two levels an outline keeps, or None.
fn heading_level(role: &str) -> Option<u8> {
    match role {
        "H" | "H1" => Some(1),
        "H2" => Some(2),
        // Deeper headings are real, but an outline listing them is a wall of
        // text rather than a way to navigate. Folded into level 2 so a document
        // tagged only H3 downward still gets an outline instead of nothing.
        "H3" | "H4" | "H5" | "H6" => Some(2),
        _ => None,
    }
}

fn push_structure_heading(out: &mut Vec<Heading>, page: u32, level: u8, text: &str) {
    let title = clean_heading(text);
    if !is_plausible_heading(&title, level) || title.contains('\u{fffd}') {
        return;
    }
    // A heading repeated across a page break is one section, not two — the same
    // rule `synthesize_outline` applies, for the same reason.
    if out.last().is_some_and(|h| h.title == title) {
        return;
    }
    out.push(Heading { title, page, level });
}

fn collect_positions(cached: &CachedPdf, page_count: usize) -> (Vec<Link>, Vec<Figure>) {
    if page_count > POSITIONS_PAGE_LIMIT {
        return (Vec::new(), Vec::new());
    }
    let Ok(pos) = cached.positions() else {
        return (Vec::new(), Vec::new());
    };
    (pos.links.clone(), pos.figures.clone())
}

/// A link box must cover at least this much of a line to be sitting on it.
const LINK_CONTEXT_MIN_OVERLAP: f32 = 0.3;
/// Longer context is a paragraph, not a place — cut it.
const LINK_CONTEXT_MAX_CHARS: usize = 200;

/// The line a link sits on.
///
/// Not the anchor text: upstream reports text per line or run, never per
/// character, so the span under the link box cannot be isolated — measured on
/// the sample document, a 24-character anchor comes back as its whole
/// 90-character line. That is why the destination stays in metadata instead of
/// being written back into the page as `[anchor](url)`, which would swallow the
/// sentence. The line is still the useful thing to show: it says whose link it
/// is in a way the URL alone often does not.
fn link_context(link: &Link, page_items: &[TextItemRect]) -> String {
    let mut best: Option<(f32, &str)> = None;
    for item in page_items {
        let share = covered_share(&link.rect, &item.rect);
        if share < LINK_CONTEXT_MIN_OVERLAP || item.text.contains('\u{fffd}') {
            continue;
        }
        if best.is_none_or(|(top, _)| share > top) {
            best = Some((share, item.text.as_str()));
        }
    }
    let Some((_, text)) = best else {
        return String::new();
    };
    let cleaned = clean_heading(text)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if cleaned.chars().count() <= LINK_CONTEXT_MAX_CHARS {
        return cleaned;
    }
    let cut: String = cleaned.chars().take(LINK_CONTEXT_MAX_CHARS).collect();
    format!("{cut}…")
}

/// How much of `link` falls inside `line`, as a fraction of the link's area.
fn covered_share(link: &Rect, line: &Rect) -> f32 {
    let x1 = link.x.max(line.x);
    let y1 = link.y.max(line.y);
    let x2 = (link.x + link.width).min(line.x + line.width);
    let y2 = (link.y + link.height).min(line.y + line.height);
    if x2 <= x1 || y2 <= y1 {
        return 0.0;
    }
    let area = link.width * link.height;
    if area <= 0.0 {
        return 0.0;
    }
    ((x2 - x1) * (y2 - y1)) / area
}

/// Replacement characters on a page at or above which it is a candidate for
/// garbled text, and the share of its non-space characters they must be: a
/// stray symbol in a body of good text keeps its page.
const GARBLED_MIN_REPLACEMENTS: usize = 4;
const GARBLED_MIN_SHARE: f32 = 0.05;

fn is_garbled_text(text: &str) -> bool {
    let replacements = text.chars().filter(|&c| c == '\u{fffd}').count();
    if replacements < GARBLED_MIN_REPLACEMENTS {
        return false;
    }
    let visible = text.chars().filter(|c| !c.is_whitespace()).count().max(1);
    replacements as f32 >= visible as f32 * GARBLED_MIN_SHARE
}

/// 0-based slots of the pages whose extracted text is not their words: `true`
/// where pdf.js can read them (58.0), `false` where only OCR can (43).
///
/// A page dense with U+FFFD is garbled whatever the cause. A page with a font
/// that names its CMap is garbled by the first U+FFFD, or by having no text:
/// the extractor can read none of that font. pdf.js can, unless another font
/// of the page has a ToUnicode with gaps (`PdfProcessResult::cmap_gaps`),
/// where pdf.js answers the bare code, which looks like text and is not.
fn garbled_pages(bytes: &[u8], texts: &[String], named: &NamedCmapPages) -> HashMap<usize, bool> {
    let fonts_of = |slot: usize| named.get(&(slot as u32 + 1));
    let mut garbled: HashMap<usize, bool> = texts
        .iter()
        .enumerate()
        .filter_map(|(i, text)| {
            let unread = text.is_empty() || text.contains('\u{fffd}');
            let viewer = unread && fonts_of(i).is_some();
            (viewer || is_garbled_text(text)).then_some((i, viewer))
        })
        .collect();
    let with_other_fonts: Vec<u32> = garbled
        .iter()
        .filter(|(&i, &viewer)| viewer && fonts_of(i).is_some_and(|names| names.len() > 1))
        .map(|(&i, _)| i as u32 + 1)
        .collect();
    if with_other_fonts.is_empty() {
        return garbled;
    }
    let options = pdf_inspector::PdfOptions::new()
        .mode(pdf_inspector::ProcessMode::Analyze)
        .pages(with_other_fonts);
    let gaps =
        std::panic::catch_unwind(|| pdf_inspector::process_pdf_mem_with_options(bytes, options))
            .ok()
            .and_then(Result::ok)
            .map(|r| r.cmap_gaps)
            .unwrap_or_default();
    for (&slot, viewer) in garbled.iter_mut() {
        *viewer = *viewer
            && !gaps
                .iter()
                .any(|g| g.unmapped > 0 && fonts_of(slot).is_some_and(|n| n.contains(&g.font)));
    }
    garbled
}

/// Parse a PDF once and return everything PageWise needs from it.
pub fn open_document(path: &str) -> Result<DocumentModel, String> {
    let cached = get_or_load_pdf(path)?;
    let named = &cached.lopdf_meta()?.named_cmaps;
    // Coded, so the reader sees "password-protected" or "damaged" in their
    // language with a next step instead of the extractor's sentence (24.0).
    let detected = detect_pdf_mem(&cached.bytes).map_err(|e| doc_check::pdf_error(&e))?;
    let title = detected
        .title
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());

    let no_text_pages: std::collections::HashSet<u32> = detected
        .ocr_reasons_by_page
        .iter()
        .filter(|r| r.reasons.iter().any(|s| s == OCR_REASON_NO_TEXT))
        .map(|r| r.page)
        .collect();
    let detected_ocr_pages: std::collections::HashSet<u32> = detected
        .pages_needing_ocr
        .iter()
        .copied()
        .filter(|p| !no_text_pages.contains(p))
        .collect();

    // A confident scan with zero native-text pages has no text layer to extract.
    // If a mostly-scanned binder still contains a few born-digital pages (e.g. a
    // digital cover sheet or schedule), only skip extraction when every non-blank
    // page needs OCR (28.0).
    let all_pages_scanned =
        detected_ocr_pages.len() + no_text_pages.len() >= detected.page_count as usize;
    if matches!(detected.pdf_type, PdfType::Scanned)
        && detected.confidence >= SCANNED_CONFIDENCE
        && all_pages_scanned
    {
        let pages = (1..=detected.page_count)
            .map(|page| Page {
                page,
                text: String::new(),
                needs_vision: !no_text_pages.contains(&page),
                has_table: false,
                hidden_text_chars: 0,
                // The words a scanner's own software laid under the picture.
                viewer_text: named.contains_key(&page),
            })
            .collect();
        return Ok(DocumentModel {
            page_count: detected.page_count,
            title,
            pages,
            outline: Vec::new(),
            structure_outline: Vec::new(),
            links: Vec::new(),
            figures: Vec::new(),
        });
    }

    let no_text_ref = &no_text_pages;
    let cached_ref = &cached;
    let approx_pages = detected.page_count as usize;
    let (extracted_res, (structure_outline, (links, figures))) = std::thread::scope(|s| {
        let positions_branch = s.spawn(move || {
            let structure = structure_outline(cached_ref, approx_pages);
            let pos = collect_positions(cached_ref, approx_pages);
            (structure, pos)
        });
        let text_res = (|| -> Result<(Vec<String>, Vec<Option<String>>), String> {
            let extracted = extract_pages_markdown_mem(cached_ref.readable(), None)
                .map_err(|e| doc_check::pdf_error(&e))?;
            // Page identity is array position, never the `page` label — see module docs.
            let mut texts = Vec::with_capacity(extracted.pages.len());
            let mut reasons = Vec::with_capacity(extracted.pages.len());
            for p in extracted.pages {
                texts.push(p.markdown.trim().to_string());
                reasons.push(p.ocr_reason);
            }
            if texts.is_empty() {
                return Err(doc_check::coded(doc_check::PDF_DAMAGED, "no pages"));
            }
            let blank: Vec<usize> = texts
                .iter()
                .enumerate()
                .filter(|(i, t)| t.is_empty() && !no_text_ref.contains(&((*i + 1) as u32)))
                .map(|(i, _)| i)
                .collect();
            if !blank.is_empty() {
                for (slot, text) in recover_blank_pages(cached_ref.readable(), &blank) {
                    texts[slot] = text.trim().to_string();
                }
            }
            strip_running_lines(&mut texts);
            {
                use rayon::prelude::*;
                texts.par_iter_mut().for_each(|t| {
                    *t = clean_extracted_markdown(t);
                });
            }
            Ok((texts, reasons))
        })();
        let pos_out = positions_branch
            .join()
            .unwrap_or_else(|_| (Vec::new(), (Vec::new(), Vec::new())));
        (text_res, pos_out)
    });

    let (mut texts, ocr_reasons) = extracted_res?;
    // Garbled text is not the page's: the frontend reads the page in pdf.js, or by OCR like a scan (43).
    let garbled = garbled_pages(&cached.bytes, &texts, named);
    for &slot in garbled.keys() {
        texts[slot].clear();
    }
    let mut hidden_chars: HashMap<u32, u32> = HashMap::new();
    if approx_pages <= POSITIONS_PAGE_LIMIT {
        if let Ok(pos) = cached.positions() {
            hidden_chars.clone_from(&pos.hidden_chars);
            for (&pnum, blocks) in &pos.two_col_blocks {
                let idx = (pnum.saturating_sub(1)) as usize;
                if idx >= texts.len() || has_table(&texts[idx]) {
                    continue;
                }
                for (left, right) in blocks {
                    texts[idx] = apply_two_column_markdown_fix(&texts[idx], left, right);
                }
            }
        }
    }
    let figure_pages: std::collections::HashSet<u32> = figures.iter().map(|f| f.page).collect();

    let pages: Vec<Page> = {
        use rayon::prelude::*;
        texts
            .into_par_iter()
            .zip(ocr_reasons)
            .enumerate()
            .map(|(i, (text, reason))| {
                let page_num = (i + 1) as u32;
                let has_visual_signal = detected_ocr_pages.contains(&page_num)
                    || reason.is_some()
                    || figure_pages.contains(&page_num);
                Page {
                    page: page_num,
                    needs_vision: garbled.contains_key(&i)
                        || (text.is_empty()
                            && has_visual_signal
                            && !no_text_pages.contains(&page_num)),
                    has_table: has_table(&text),
                    hidden_text_chars: hidden_chars.get(&page_num).copied().unwrap_or(0),
                    viewer_text: garbled.get(&i).copied().unwrap_or(false),
                    text,
                }
            })
            .collect()
    };

    let outline = synthesize_outline(&pages);

    Ok(DocumentModel {
        page_count: pages.len() as u32,
        title,
        pages,
        outline,
        structure_outline,
        links,
        figures,
    })
}

fn visible_origin(doc: &lopdf::Document, page: lopdf::ObjectId) -> (f32, f32) {
    let visible = visible_box(doc, page);
    (visible[0], visible[1])
}

/// The page's visible box, `[x0, y0, x1, y1]` in user space: the CropBox
/// clipped to the MediaBox, as pdf.js computes `page.view`. Marks are stored
/// relative to it (`selection-quote.ts`), so writing them back into the file
/// needs it too (`annotate.rs`).
pub(crate) fn visible_box(doc: &lopdf::Document, page: lopdf::ObjectId) -> [f32; 4] {
    let media = inherited_box(doc, page, b"MediaBox");
    let crop = inherited_box(doc, page, b"CropBox");
    const LETTER: [f32; 4] = [0.0, 0.0, 612.0, 792.0];
    let intersect = |a: [f32; 4], b: [f32; 4]| -> Option<[f32; 4]> {
        let r = [
            a[0].max(b[0]),
            a[1].max(b[1]),
            a[2].min(b[2]),
            a[3].min(b[3]),
        ];
        (r[2] > r[0] && r[3] > r[1]).then_some(r)
    };
    match (media, crop) {
        (Some(m), Some(c)) => intersect(m, c).unwrap_or(m),
        (Some(m), None) => m,
        (None, Some(c)) => intersect(LETTER, c).unwrap_or(LETTER),
        (None, None) => LETTER,
    }
}

/// An inheritable box attribute, normalized so `x0 < x1` and `y0 < y1`.
fn inherited_box(doc: &lopdf::Document, page: lopdf::ObjectId, key: &[u8]) -> Option<[f32; 4]> {
    use lopdf::Object;
    let number = |o: &Object| -> Option<f32> {
        let o = match o {
            Object::Reference(r) => doc.get_object(*r).ok()?,
            other => other,
        };
        match o {
            Object::Integer(i) => Some(*i as f32),
            Object::Real(r) => Some(*r),
            _ => None,
        }
    };
    let mut id = page;
    for _ in 0..32 {
        let dict = doc.get_dictionary(id).ok()?;
        if let Ok(obj) = dict.get(key) {
            let array = match obj {
                Object::Array(a) => Some(a),
                Object::Reference(r) => match doc.get_object(*r) {
                    Ok(Object::Array(a)) => Some(a),
                    _ => None,
                },
                _ => None,
            };
            if let Some(array) = array {
                let v: Vec<f32> = array.iter().filter_map(number).collect();
                if v.len() >= 4 && v[..4].iter().all(|x| x.is_finite()) {
                    let b = [
                        v[0].min(v[2]),
                        v[1].min(v[3]),
                        v[0].max(v[2]),
                        v[1].max(v[3]),
                    ];
                    if b[2] > b[0] && b[3] > b[1] {
                        return Some(b);
                    }
                }
            }
        }
        match dict.get(b"Parent") {
            Ok(Object::Reference(parent)) => id = *parent,
            _ => return None,
        }
    }
    None
}

/// Inherited page `/Rotate` in `{0, 90, 180, 270}` degrees clockwise.
pub(crate) fn inherited_rotation(doc: &lopdf::Document, page: lopdf::ObjectId) -> u16 {
    use lopdf::Object;
    let mut id = page;
    for _ in 0..32 {
        let Ok(dict) = doc.get_dictionary(id) else {
            return 0;
        };
        if let Ok(obj) = dict.get(b"Rotate") {
            let resolved = match obj {
                Object::Reference(r) => doc.get_object(*r).ok(),
                other => Some(other),
            };
            if let Some(val) = resolved {
                let deg = match val {
                    Object::Integer(i) => Some(*i),
                    Object::Real(r) => Some(*r as i64),
                    _ => None,
                };
                if let Some(d) = deg {
                    let norm = d.rem_euclid(360) as u16;
                    return match norm {
                        90 | 180 | 270 => norm,
                        _ => 0,
                    };
                }
            }
        }
        match dict.get(b"Parent") {
            Ok(Object::Reference(parent)) => id = *parent,
            _ => return 0,
        }
    }
    0
}

/// The origin to add to a position on 1-based `page`; (0, 0) when unknown.
fn origin_of(origins: &[(f32, f32)], page: u32) -> (f32, f32) {
    page.checked_sub(1)
        .and_then(|i| origins.get(i as usize).copied())
        .unwrap_or((0.0, 0.0))
}

/// Every text run on one page, with its position.
///
/// Fetched per page rather than carried in [`DocumentModel`]: a 117-page
/// document holds some 23,000 runs, which is a heavy thing to pay for on every
/// open in service of a feature used occasionally.
#[allow(dead_code)]
pub fn page_text_items(path: &str, page: u32) -> Result<Vec<TextItemRect>, String> {
    page_text_items_checked(path, page, None)
}

pub fn page_text_items_checked(
    path: &str,
    page: u32,
    expected_stamp: Option<&str>,
) -> Result<Vec<TextItemRect>, String> {
    if page == 0 {
        return Err("page must be 1-based".to_string());
    }
    let cached = get_or_load_pdf_for_stamp(path, expected_stamp)?;
    let meta = cached.lopdf_meta()?;
    // Large (>1,000 page) documents skip full-document position caching on open:
    // extract only the requested page, always from the snapshot bytes (an
    // unlocked session or an `expected_stamp` pin alike), and order borderless
    // two-column blocks as `build_positions_data` does for small ones (30.1).
    if meta.origins.len() > POSITIONS_PAGE_LIMIT {
        return large_page_text_items(&cached, page);
    }
    let pos = cached.positions()?;
    Ok(pos.by_page.get(&page).cloned().unwrap_or_default())
}

/// One page of a >1,000-page document, from `cached`'s snapshot bytes, cached per page.
fn large_page_text_items(cached: &CachedPdf, page: u32) -> Result<Vec<TextItemRect>, String> {
    let meta = cached.lopdf_meta()?;
    if let Some(hit) = lock_unpoisoned(&cached.large_positions).get(&page).cloned() {
        return Ok(hit);
    }
    let filter = std::collections::HashSet::from([page]);
    let items =
        extract_text_with_positions_mem_pages(cached.readable(), Some(&filter)).map_err(map_err)?;
    let (dx, dy) = origin_of(&meta.origins, page);
    let turn = page_turns(&items).get(&page).copied().unwrap_or(Turn::None);
    let page_items: Vec<TextItemRect> = items
        .into_iter()
        .filter(|item| {
            item.page == page
                && matches!(item.item_type, ItemType::Text)
                && !item.text.trim().is_empty()
                && item.width > 0.0
                && item.height > 0.0
        })
        .map(|item| {
            let (x, y, width, height) = unturn(turn, item.x, item.y, item.width, item.height);
            TextItemRect {
                text: compose_tex_accents(&item.text),
                rect: Rect {
                    x: x + dx,
                    y: y + dy,
                    width,
                    height,
                },
            }
        })
        .collect();
    let mut by_page = HashMap::from([(page, page_items)]);
    reorder_two_column_blocks(&mut by_page);
    let mut page_items = by_page.remove(&page).unwrap_or_default();
    if turn == Turn::None {
        order_by_column(&mut page_items);
    }
    let mut cache = lock_unpoisoned(&cached.large_positions);
    const MAX_LARGE_POSITION_PAGES: usize = 64;
    if cache.len() >= MAX_LARGE_POSITION_PAGES {
        if let Some(evict_key) = cache.keys().copied().find(|k| *k != page) {
            cache.remove(&evict_key);
        }
    }
    cache.insert(page, page_items.clone());
    Ok(page_items)
}

/// Read one rectangle of one page — the text under a selection.
///
/// `rect` uses a **top-left** origin in PDF points, which is what a pdf.js
/// viewport selection already is, so the caller passes its coordinates through
/// unchanged.
#[allow(dead_code)]
pub fn extract_region(path: &str, page: u32, rect: Rect) -> Result<RegionText, String> {
    extract_region_checked(path, page, rect, None)
}

/**
 * Whether a table found in a region is one worth quoting as a table (v31.2). The region
 * reader also finds "tables" in prose: justified lines split into word columns, a line
 * paired with its neighbour's under an invented `Field | Value` header, two columns of a
 * paper spliced together. Quoted, those read as garble. A table is kept when it has a
 * header of its own, at least two full rows of short cells, holds figures (what a table
 * is quoted for), and carries exactly the characters the region's text does, so nothing
 * was spliced in or left out.
 */
fn quotable_table(md: &str, text: &str) -> bool {
    let rows: Vec<&str> = md
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with('|'))
        .collect();
    let is_rule = |l: &str| l.chars().all(|c| matches!(c, '|' | '-' | ':' | ' '));
    let body: Vec<Vec<&str>> = rows
        .iter()
        .filter(|l| !is_rule(l))
        .map(|l| {
            let inner = l.strip_prefix('|').unwrap_or(l);
            inner
                .strip_suffix('|')
                .unwrap_or(inner)
                .split('|')
                .map(str::trim)
                .collect()
        })
        .collect();
    let cells: Vec<&str> = body
        .iter()
        .flatten()
        .copied()
        .filter(|c| !c.is_empty())
        .collect();
    // A row mostly empty is a cell that wrapped onto its own line: the table is not as printed.
    let sparse = body
        .iter()
        .any(|r| r.iter().filter(|c| !c.is_empty()).count() * 2 < r.len());
    if rows.len() < 4 || rows[0].replace(' ', "") == "|Field|Value|" || cells.is_empty() || sparse {
        return false;
    }
    // Cells of a table are short; prose split into two "columns" is not.
    let mut lens: Vec<usize> = cells.iter().map(|c| c.chars().count()).collect();
    lens.sort_unstable();
    if lens[lens.len() / 2] > 24 {
        return false;
    }
    let with_figures = cells
        .iter()
        .filter(|c| c.chars().any(|ch| ch.is_ascii_digit()))
        .count();
    let chars = |s: &str| {
        let mut v: Vec<char> = s
            .chars()
            .filter(|c| !c.is_whitespace() && *c != '|')
            .collect();
        v.sort_unstable();
        v
    };
    with_figures * 4 >= cells.len() && chars(&cells.concat()) == chars(text)
}

/**
 * Whether LaTeX read from a region is a formula worth quoting (v31.3). The math reader counts TeX's text
 * faces (`cmr`, `lmroman`, `ec…`) as math fonts, so in a paper set in TeX every line of prose "passed" and
 * came back as its letters run together: `$However,thesesystemsdeliverbatches…$`. A formula has math in
 * it: an operator or relation, a script, or a command that is not just a font or a space.
 */
/**
 * The math reader's signature on prose (v31.4): the region's words run together. A footnote or
 * citation mark (`n^a`) gives TeX prose a script, so `However,thesesystems…n^a…` "passed". Two
 * consecutive words of the region's text appear glued in the LaTeX (`thesesystems`) — a formula keeps
 * its words in commands, braces or `\text{…}` with spaces — or, where two lines were read into one,
 * a run of 20 letters outside any command name.
 */
fn reads_as_glued_prose(latex: &str, text: &str) -> bool {
    let plain = ["<sub>", "</sub>", "<sup>", "</sup>"]
        .iter()
        .fold(text.to_string(), |t, tag| t.replace(tag, ""));
    let mut words: Vec<(usize, usize)> = Vec::new();
    let mut start: Option<usize> = None;
    for (i, c) in plain
        .char_indices()
        .chain(std::iter::once((plain.len(), ' ')))
    {
        match (c.is_alphabetic(), start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                if plain[s..i].chars().count() >= 3 {
                    words.push((s, i));
                }
                start = None;
            }
            _ => {}
        }
    }
    // Words a space apart, with at most prose punctuation: `ABC + DEF` is no pair (Codex on #204).
    let prose_gap = |gap: &str| {
        gap.chars().any(char::is_whitespace)
            && gap
                .chars()
                .all(|c| c.is_whitespace() || ",.;:!?'\"’”“‘()".contains(c))
    };
    let glued = words.windows(2).any(|w| {
        if !prose_gap(&plain[w[0].1..w[1].0]) {
            return false;
        }
        let span: String = plain[w[0].0..w[1].1]
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        latex.contains(&span)
    });
    let mut bare = String::with_capacity(latex.len());
    let mut chars = latex.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            while chars.peek().is_some_and(char::is_ascii_alphabetic) {
                chars.next();
            }
            bare.push(' ');
        } else {
            bare.push(c);
        }
    }
    glued
        || bare
            .split(|c: char| !c.is_alphabetic())
            .any(|run| run.chars().count() >= 20)
}

fn quotable_latex(latex: &str, text: &str) -> bool {
    if reads_as_glued_prose(latex, text) {
        return false;
    }
    const PLAIN: [&str; 14] = [
        "mathrm", "mathit", "mathbf", "mathsf", "mathtt", "text", "textrm", "textit", "textbf",
        "textsf", "texttt", "quad", "qquad", "hspace",
    ];
    let symbol = latex
        .chars()
        .any(|c| "=+^_<>|∑∏∫√±×÷·≤≥≠≈≡∞∂∇∈∉⊂⊆∪∩→←⇒⇔∀∃".contains(c));
    let command = latex.split('\\').skip(1).any(|rest| {
        let name: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphabetic())
            .collect();
        !name.is_empty() && !PLAIN.contains(&name.as_str())
    });
    !latex.trim().is_empty() && (symbol || command)
}

pub fn extract_region_checked(
    path: &str,
    page: u32,
    rect: Rect,
    expected_stamp: Option<&str>,
) -> Result<RegionText, String> {
    if page == 0 {
        return Err("page must be 1-based".to_string());
    }
    let cached = get_or_load_pdf_for_stamp(path, expected_stamp)?;
    cached.lopdf_meta()?;
    let bytes = cached.readable();
    let bbox = [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height];
    // The region API indexes pages from zero.
    let regions = vec![(page - 1, vec![bbox])];

    let results = extract_text_in_regions_mem(bytes, &regions).map_err(map_err)?;
    let raw_text = results
        .iter()
        .flat_map(|p| p.regions.iter())
        .map(|r| r.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let text = clean_extracted_markdown(raw_text.trim());

    // A selected table is worth far more as a table than as reflowed prose.
    let table = extract_tables_in_regions_mem(bytes, &regions)
        .ok()
        .and_then(|tables| {
            let md = tables
                .iter()
                .flat_map(|p| p.regions.iter())
                .map(|r| r.text.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            let cleaned = clean_extracted_markdown(md.trim());
            (!cleaned.is_empty() && quotable_table(&cleaned, &text)).then_some(cleaned)
        });

    let latex = if table.is_none() {
        extract_math_latex_in_regions_mem(bytes, &regions, PositionFrame::Sheet)
            .ok()
            .and_then(|pages| {
                let joined = pages
                    .iter()
                    .flat_map(|p| p.regions.iter())
                    .filter(|r| r.gate == MathGate::Pass && quotable_latex(&r.latex, &text))
                    .map(|r| r.latex.trim())
                    .collect::<Vec<_>>()
                    .join(" ");
                (!joined.is_empty()).then_some(joined)
            })
    } else {
        None
    };

    Ok(RegionText { text, table, latex })
}

#[cfg(test)]
pub(crate) mod tests {
    /// Every PDF test shares the process-wide `ACTIVE_PDF` cache, and cargo runs
    /// tests in parallel. A test that asserts what the cache holds takes it
    /// exclusively; the others share it and still run in parallel (v31 R-22).
    static PDF_CACHE_TESTS: std::sync::RwLock<()> = std::sync::RwLock::new(());

    pub(crate) fn shared_cache() -> std::sync::RwLockReadGuard<'static, ()> {
        PDF_CACHE_TESTS.read().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn exclusive_cache() -> std::sync::RwLockWriteGuard<'static, ()> {
        PDF_CACHE_TESTS.write().unwrap_or_else(|e| e.into_inner())
    }

    use super::*;

    fn fixture(name: &str) -> String {
        let local = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name);
        if local.exists() {
            return local.to_string_lossy().into_owned();
        }
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../src-tauri/tests/fixtures")
            .join(name)
            .to_string_lossy()
            .into_owned()
    }

    fn resource(name: &str) -> String {
        let local = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join(name);
        if local.exists() {
            return local.to_string_lossy().into_owned();
        }
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../src-tauri/resources")
            .join(name)
            .to_string_lossy()
            .into_owned()
    }

    fn page(page: u32, text: &str) -> Page {
        Page {
            page,
            text: text.to_string(),
            needs_vision: false,
            has_table: false,
            hidden_text_chars: 0,
            viewer_text: false,
        }
    }

    #[test]
    fn a_stream_only_called_an_image_is_still_measured() {
        use std::io::Write;
        let zeros = |mib: usize| {
            let mut out = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
            let block = vec![0u8; 1024 * 1024];
            (0..mib).for_each(|_| out.write_all(&block).unwrap());
            out.finish().unwrap()
        };
        let object = |dict: &str, data: &[u8]| {
            let mut out = format!("<< {dict} /Filter /FlateDecode >>\nstream\n").into_bytes();
            out.extend_from_slice(data);
            out.extend_from_slice(b"\nendstream\n");
            out
        };
        let bomb = zeros(MAX_INFLATED_BYTES / (1024 * 1024) + 2);
        for dict in ["% /Image\n", "/Subtype /Image", "/Type /EmbeddedFile"] {
            let bytes = [b"%PDF-1.5\n".to_vec(), object(dict, &bomb)].concat();
            assert!(check_raw_streams(&bytes, None).is_err(), "{dict}");
        }
        // Many large scans in a damaged file are no reason to refuse it.
        let scan = object("/Subtype /Image", &zeros(210));
        let scans = [b"%PDF-1.5\n".to_vec(), scan.repeat(5)].concat();
        assert_eq!(check_raw_streams(&scans, None), Ok(()));
    }

    #[test]
    fn outline_keeps_section_titles_and_drops_page_furniture() {
        let _cache = shared_cache();
        let pages = vec![
            page(1, "# Introduction\n\nbody text\n"),
            page(
                2,
                "## 1.2 Metrische Räume\n## Abbildung 2.4:Kartenwechsel\n## 4 2 2 4 6 8\n\
                 ## ) Widerspruch\n## Dann ist stetig.\n## U = R n N\n### Too deep\n",
            ),
        ];
        let outline = synthesize_outline(&pages);
        let titles: Vec<&str> = outline.iter().map(|h| h.title.as_str()).collect();

        assert_eq!(titles, vec!["Introduction", "1.2 Metrische Räume"]);
        assert_eq!(outline[0].level, 1);
        assert_eq!(outline[1].page, 2);
    }

    #[test]
    fn outline_collapses_a_heading_repeated_across_pages() {
        let _cache = shared_cache();
        let pages = vec![page(1, "# Anhang\n"), page(2, "# Anhang\n")];
        assert_eq!(synthesize_outline(&pages).len(), 1);
    }

    #[test]
    fn outline_strips_inline_markup_from_titles() {
        let _cache = shared_cache();
        let pages = vec![page(1, "# <u>Vorwort</u>\n")];
        assert_eq!(synthesize_outline(&pages)[0].title, "Vorwort");
    }

    #[test]
    fn tagged_headings_come_from_the_document_not_from_font_sizes() {
        let _cache = shared_cache();
        // A tagged PDF declares its own headings. Before 9.5 the only sources
        // were the author's bookmarks (often absent) and a guess made from
        // markdown produced by font-size heuristics.
        let path = fixture("tagged-headings.pdf");
        let model = open_document(&path).expect("tagged fixture opens");
        let titles: Vec<&str> = model
            .structure_outline
            .iter()
            .map(|h| h.title.as_str())
            .collect();
        assert!(
            titles.contains(&"Chapter One") && titles.contains(&"Chapter Two"),
            "structure outline should carry both H1s, got {titles:?}"
        );
        // The body paragraph is tagged /P, not a heading, and must not appear.
        assert!(
            !titles.iter().any(|t| t.contains("Body text")),
            "a /P element is not a heading: {titles:?}"
        );
        assert_eq!(
            model
                .structure_outline
                .iter()
                .map(|h| h.page)
                .collect::<Vec<_>>(),
            vec![1, 2],
            "each heading is anchored to the page it is tagged on"
        );
    }

    #[test]
    fn an_untagged_document_yields_no_structure_outline() {
        let _cache = shared_cache();
        // Most PDFs are not tagged. They must fall back exactly as before
        // rather than gain an empty-but-present outline that outranks the
        // synthesized one.
        let model = open_document(&fixture("text-pages.pdf")).expect("opens");
        assert!(model.structure_outline.is_empty());
    }

    #[test]
    fn heading_roles_map_to_the_two_levels_an_outline_keeps() {
        let _cache = shared_cache();
        assert_eq!(heading_level("H1"), Some(1));
        assert_eq!(heading_level("H"), Some(1));
        assert_eq!(heading_level("H2"), Some(2));
        // Deeper headings fold rather than vanish: a document tagged only from
        // H3 down would otherwise get no outline at all.
        assert_eq!(heading_level("H4"), Some(2));
        assert_eq!(heading_level("P"), None);
        assert_eq!(heading_level("Table"), None);
        assert_eq!(heading_level("TD"), None);
    }

    // --- Golden fixtures -------------------------------------------------
    //
    // `pdf-inspector` is deliberately not pinned, so these assert on behavior
    // rather than on exact output: an upstream improvement that shifts text by
    // a few percent must not fail CI, but losing table structure or scanned
    // detection must.

    #[test]
    fn text_pdf_extracts_prose() {
        let _cache = shared_cache();
        let doc = open_document(&fixture("text-simple.pdf")).expect("open");
        assert_eq!(doc.page_count, 1);
        assert!(doc.pages[0].text.contains("Lorem ipsum"));
        assert!(!doc.pages[0].needs_vision);
        // Tolerance, not a snapshot.
        let len = doc.pages[0].text.chars().count();
        assert!((500..=700).contains(&len), "unexpected text length {len}");
    }

    #[test]
    fn table_columns_stay_separated() {
        let _cache = shared_cache();
        let doc = open_document(&fixture("cjk-table.pdf")).expect("open");
        let text = &doc.pages[0].text;
        // The defect this integration exists to remove: the previous extractor
        // ran these two numbers together as "1,2841,141", which reads as one
        // wrong number and produces a confidently wrong answer.
        assert!(!text.contains("1,2841,141"), "table columns collapsed");
        assert!(
            text.contains("|1,284|1,141|"),
            "expected a markdown table row"
        );
        assert!(doc.pages[0].has_table);
        assert!(doc
            .outline
            .iter()
            .any(|h| h.title.contains("第三季度财务报告")));
    }

    #[test]
    fn scanned_pdf_routes_to_vision() {
        let _cache = shared_cache();
        // Classification is internal now, so assert on what it produces: a
        // scan yields no text and every page routed to vision.
        let doc = open_document(&fixture("scanned.pdf")).expect("open");
        assert!(doc.page_count >= 1);
        assert!(doc.pages.iter().all(|p| p.needs_vision));
        assert!(doc.pages.iter().all(|p| p.text.is_empty()));
    }

    #[test]
    fn links_and_figures_carry_positions() {
        let _cache = shared_cache();
        let doc = open_document(&fixture("links-figure.pdf")).expect("open");
        assert!(doc.links.len() >= 2, "expected hyperlinks");
        assert!(doc.links.iter().all(|l| l.url.starts_with("https://")));
        assert!(doc.links.iter().all(|l| l.page == 1));
        assert!(!doc.figures.is_empty(), "expected a figure box");
        assert!(doc
            .figures
            .iter()
            .all(|f| f.rect.width > 0.0 && f.rect.height > 0.0));
        // The destination is nowhere in the page text — this is the only way a
        // reader of that text learns the link exists, so it must say where.
        assert!(
            doc.links.iter().all(|l| !l.context.is_empty()),
            "every link should be placed in its line",
        );
        assert!(
            doc.links.iter().all(|l| !l.context.contains("http")),
            "context is the sentence, not the URL echoed back",
        );
    }

    fn rect(x: f32, y: f32, width: f32, height: f32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    fn link_at(r: Rect) -> Link {
        Link {
            page: 1,
            url: "https://example.com/".into(),
            context: String::new(),
            rect: r,
            target: None,
        }
    }

    fn text_item(r: Rect, text: impl Into<String>) -> TextItemRect {
        TextItemRect {
            text: text.into(),
            rect: r,
        }
    }

    #[test]
    fn places_a_link_on_the_line_it_covers_most() {
        let _cache = shared_cache();
        let items = vec![
            text_item(rect(0.0, 100.0, 300.0, 12.0), "the line above"),
            text_item(
                rect(0.0, 80.0, 300.0, 12.0),
                "See <u>the spec</u> for details",
            ),
        ];
        let link = link_at(rect(30.0, 81.0, 40.0, 10.0));
        // Inline markup is stripped: the context reads as a sentence.
        assert_eq!(link_context(&link, &items), "See the spec for details");
    }

    #[test]
    fn never_borrows_a_line_from_another_page() {
        let _cache = shared_cache();
        let mut by_page: HashMap<u32, Vec<TextItemRect>> = HashMap::new();
        by_page.insert(
            2,
            vec![text_item(rect(0.0, 80.0, 300.0, 12.0), "on page two")],
        );
        let link = link_at(rect(30.0, 81.0, 40.0, 10.0));
        let page_items = by_page.get(&link.page).map(Vec::as_slice).unwrap_or(&[]);
        assert_eq!(link_context(&link, page_items), "");
    }

    #[test]
    fn leaves_context_empty_rather_than_guessing_a_distant_line() {
        let _cache = shared_cache();
        // A link box floating clear of every run — a bare annotation over a
        // figure. Naming the nearest line would attribute it to a sentence it
        // has nothing to do with.
        let items = vec![text_item(rect(0.0, 400.0, 300.0, 12.0), "far away")];
        let link = link_at(rect(30.0, 81.0, 40.0, 10.0));
        assert_eq!(link_context(&link, &items), "");
    }

    #[test]
    fn truncates_a_context_that_is_really_a_paragraph() {
        let _cache = shared_cache();
        let long = "word ".repeat(80);
        let items = vec![text_item(rect(0.0, 80.0, 300.0, 12.0), long)];
        let link = link_at(rect(30.0, 81.0, 40.0, 10.0));
        let context = link_context(&link, &items);
        assert!(context.ends_with('…'));
        assert_eq!(context.chars().count(), LINK_CONTEXT_MAX_CHARS + 1);
    }

    #[test]
    fn region_selection_reads_only_the_selection() {
        let _cache = shared_cache();
        let path = fixture("cjk-table.pdf");
        let whole = extract_region(
            &path,
            1,
            Rect {
                x: 0.0,
                y: 0.0,
                width: 2000.0,
                height: 2000.0,
            },
        )
        .expect("region");
        assert!(whole.text.contains("第三季度财务报告"));
        // The whole page holds its title too: as a table the quote would lose it (v31.2).
        assert!(
            whole.table.is_none(),
            "a region wider than its table is quoted as text"
        );
        let table = extract_region(
            &path,
            1,
            Rect {
                x: 40.0,
                y: 100.0,
                width: 530.0,
                height: 60.0,
            },
        )
        .expect("region")
        .table
        .expect("expected the table to be recognized");
        assert!(
            table.starts_with("|项目|") && table.contains("1,284"),
            "{table}"
        );
    }

    #[test]
    fn text_on_a_mostly_sideways_page_is_placed_on_the_page() {
        // Came back in the text's turned frame, at y = -540 or x = -720: highlights off the page (v31.4).
        let _cache = shared_cache();
        for (name, upright) in [
            ("sideways-text.pdf", (72.0, 700.0)),
            ("sideways-text-right.pdf", (300.0, 100.0)),
        ] {
            let items = page_text_items(&fixture(name), 1).expect("items");
            for i in &items {
                let r = &i.rect;
                assert!(
                    r.x >= 0.0 && r.y >= 0.0 && r.x + r.width <= 612.5 && r.y + r.height <= 792.5,
                    "{name}: {i:?}"
                );
            }
            let line = items
                .iter()
                .find(|i| i.text.starts_with("Upright"))
                .expect("upright line");
            assert!(
                (line.rect.x - upright.0).abs() < 1.0 && (line.rect.y - upright.1).abs() < 1.0,
                "{name}: {line:?}"
            );
            assert!(line.rect.width > line.rect.height, "{name}: {line:?}");
        }
        assert_eq!(unturn(Turn::None, 1.0, 2.0, 3.0, 4.0), (1.0, 2.0, 3.0, 4.0));
    }

    #[test]
    fn tex_accents_set_over_their_letter_read_as_one_character() {
        assert_eq!(
            compose_tex_accents("Universit\u{00B4}e de Montr\u{00B4}eal"),
            "Université de Montréal"
        );
        assert_eq!(
            compose_tex_accents("a na\u{00A8}\u{0131}ve r\u{00B4}esum\u{00B4}e"),
            "a naïve résumé"
        );
        assert_eq!(
            compose_tex_accents("gar\u{00B8}con, \u{00B8}ca, probl`eme, \u{02C7}Cech"),
            "garçon, ça, problème, Čech"
        );
        // A backtick before a vowel outside a word, and a misused acute as an apostrophe, stay.
        assert_eq!(
            compose_tex_accents("run `echo` and don\u{00B4}t"),
            "run `echo` and don\u{00B4}t"
        );
    }

    #[test]
    fn latex_columns_with_a_ten_point_gutter_read_one_after_the_other() {
        // pdfTeX's 10pt \columnsep was under the 40pt gutter: rows came back L0 R0 L1 R1,
        // and a quote across two lines of one column found nothing (v31.4).
        let _cache = shared_cache();
        let path = fixture("latex-twocol.pdf");
        let items = page_text_items(&path, 1).expect("items");
        let order: Vec<&str> = items.iter().map(|i| &i.text[..3]).collect();
        assert_eq!(&order[..3], ["L00", "L01", "L02"], "{order:?}");
        let doc = open_document(&path).expect("doc");
        let text = &doc.pages[0].text;
        assert!(
            text.find("L11").unwrap() < text.find("R00").unwrap(),
            "{text}"
        );
    }

    #[test]
    fn prose_set_in_a_tex_font_is_never_quoted_as_a_formula() {
        // CMR10 is a math font to the math reader: the line came back as `$However,thesesystems…$` (v31.3).
        let _cache = shared_cache();
        let line = extract_region(
            &fixture("latex-prose.pdf"),
            1,
            Rect {
                x: 60.0,
                y: 80.0,
                width: 400.0,
                height: 16.0,
            },
        )
        .expect("region");
        assert!(
            line.text
                .starts_with("However, these systems deliver batches"),
            "{}",
            line.text
        );
        assert_eq!(line.latex, None);
        assert!(!quotable_latex(
            "However,thesesystemsdeliverbatchesephemerally,",
            ""
        ));
        assert!(!quotable_latex(
            "\\mathrm{However}\\quad\\mathit{these}",
            ""
        ));
        // A footnote mark gives the prose a script; it is still prose (v31.4).
        assert!(!quotable_latex(
            "However,thesesystemsdeliverbatchesn^aephemerally,",
            "However, these systems deliver batches n<sup>a</sup> ephemerally,"
        ));
        let foot = extract_region(
            &fixture("latex-prose-footnote.pdf"),
            1,
            Rect {
                x: 60.0,
                y: 80.0,
                width: 400.0,
                height: 16.0,
            },
        )
        .expect("region");
        assert_eq!(foot.latex, None, "{:?}", foot.text);
        assert!(quotable_latex(
            "f(x)=\\max(0,x)",
            "f(x) = max(0, x) if x > 0"
        ));
        assert!(quotable_latex(
            "x_{i}+y_{j}=0",
            "x<sub>i</sub> + y<sub>j</sub> = 0"
        ));
        assert!(quotable_latex(
            "\\mathrm{Var}(X_i+Y_i)=\\mathrm{Var}(X_i)+\\mathrm{Var}(Y_i)",
            "Var(Xi + Yi) = Var(Xi) + Var(Yi)"
        ));
        assert!(quotable_latex(
            "L_{total}=L_{data}+L_{prior}",
            "L<sub>total</sub> = L<sub>data</sub> + L<sub>prior</sub>"
        ));
        assert!(quotable_latex(
            "\\mathrm{softmax}(s_{i})",
            "softmax(s<sub>i</sub>) score"
        ));
        assert!(quotable_latex(
            "f(x)=0\\text{ for all }x",
            "f(x) = 0 for all x"
        ));
        assert!(quotable_latex("ABC+DEF=G^{2}", "ABC + DEF = G<sup>2</sup>"));
        // Prose with a script, short or interleaved, is still prose.
        assert!(!quotable_latex(
            "Weshowthatn^2grows",
            "We show that n<sup>2</sup> grows"
        ));
        assert!(!quotable_latex(
            "Hsooawerevaedr,etrhseeseesseyasctehmosnedeolnivlyerobnactec.hesn^a",
            "However, these\nso a reader"
        ));
        assert!(quotable_latex(
            "\\mathrm{Cov}(X,Y)=E[XY]",
            "Cov(X, Y) = E[XY] Mean Var"
        ));
        for formula in [
            "E=mc^{2}",
            "\\frac{a}{b}",
            "x_{i}",
            "\\alpha\\beta",
            "a\\leq b",
        ] {
            assert!(quotable_latex(formula, ""), "{formula}");
        }
    }

    #[test]
    fn prose_is_never_quoted_as_a_table() {
        // Seen on the corpus (v31.2): an invented header, justified prose split into
        // columns, a wrapped cell on a row of its own, a neighbouring column spliced in.
        let field_value = "|Field|Value|\n|---|---|\n|序号 设备名称|型号 数量 单价（元）|\n|1 数字化|HY-DR 760 2 台|";
        assert!(!quotable_table(
            field_value,
            "序号 设备名称 型号 数量 单价（元） 1 数字化 HY-DR 760 2 台"
        ));
        let prose = "|ed that the license for the Executable Form does not attempt|the Covered Software under Section 2.1 of this License shall|\n|---|---|\n|to limit or alter the recipients' rights in the Source Code Form|terminate.|\n|under this License.|5.3. In the event of termination under Sections 5.1 or 5.2|";
        assert!(!quotable_table(
            prose,
            &prose.replace('|', " ").replace("---", "")
        ));
        let wrapped = "|1|数字化 X 射线摄影系|HY-DR 760|2 台|\n|---|---|---|---|\n||统|||\n|2|移动式 C 形臂|HY-C 31|1 台|";
        assert!(!quotable_table(
            wrapped,
            "1 数字化 X 射线摄影系 统 HY-DR 760 2 台 2 移动式 C 形臂 HY-C 31 1 台"
        ));
        let table = "|项目|本期 上年同期|\n|---|---|\n|营业收入|1,284 1,141|\n|净利润|203 176|";
        assert!(quotable_table(
            table,
            "项目 本期 上年同期 营业收入 1,284 1,141 净利润 203 176"
        ));
        // The same table, from a region that also holds the page's title: not a faithful quote.
        assert!(!quotable_table(
            table,
            "第三季度财务报告 项目 本期 上年同期 营业收入 1,284 1,141 净利润 203 176"
        ));
    }

    #[test]
    fn region_rejects_a_zero_page() {
        let _cache = shared_cache();
        let err = extract_region(
            &fixture("text-simple.pdf"),
            0,
            Rect {
                x: 0.0,
                y: 0.0,
                width: 10.0,
                height: 10.0,
            },
        )
        .unwrap_err();
        assert!(err.contains("1-based"));
    }

    #[test]
    fn recovered_lines_are_put_back_into_paragraphs() {
        let _cache = shared_cache();
        let text = "however, it became too conspicuous and dan-\ngerous for use.\nA report creeps into camp that\nJohnston is coming with fifty\nthousand men.\nThe Yankee Lookout.\nJUNE 10TH.—The heat of the sun increases.";
        let out = reflow_lines(text);
        assert!(out.contains("dangerous for use."), "{out}");
        assert!(
            out.contains("camp that Johnston is coming with fifty thousand men."),
            "{out}"
        );
        assert!(
            out.contains("\n\nThe Yankee Lookout.\n\nJUNE 10TH"),
            "{out}"
        );
        // CJK lines join as they were set; a real hyphen stays.
        assert_eq!(
            reflow_lines("第一行文字继续\n到第二行"),
            "第一行文字继续到第二行"
        );
        assert_eq!(reflow_lines("a well-\nKnown name"), "a well- Known name");
        assert_eq!(
            reflow_lines("the end of it\n[Image: Im001]\n[Image: Im002]"),
            "the end of it"
        );
    }

    /// pdf-inspector after 1.17 reports positions relative to the visible box;
    /// pdf.js draws them expecting absolute user space. On a page cropped to
    /// `[100 100 512 692]` a relative rect lands 100pt left and 100pt low.
    #[test]
    fn positions_on_a_cropped_page_are_in_absolute_user_space() {
        let _cache = shared_cache();
        let items = page_text_items(&fixture("cropped.pdf"), 1).expect("items");
        let marker = items
            .iter()
            .find(|i| i.text.contains("Marker text"))
            .expect("marker run");
        assert!((marker.rect.x - 150.0).abs() < 1.0, "x = {}", marker.rect.x);
        assert!((marker.rect.y - 600.0).abs() < 3.0, "y = {}", marker.rect.y);

        let model = open_document(&fixture("cropped.pdf")).expect("open");
        let link = model.links.first().expect("link");
        assert!(
            (link.rect.x - 150.0).abs() < 1.0,
            "link x = {}",
            link.rect.x
        );
        assert!(
            (link.rect.y - 560.0).abs() < 1.0,
            "link y = {}",
            link.rect.y
        );
        assert!(
            link.context.contains("A link on a cropped page"),
            "context = {}",
            link.context
        );
    }

    /// The numbers `n` of every "line n" in `text`, which "line 1" alone
    /// would also find inside "line 10".
    fn numbered_lines(text: &str) -> Vec<u32> {
        let mut out: Vec<u32> = text
            .split("line ")
            .skip(1)
            .filter_map(|rest| {
                let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
                digits.parse().ok()
            })
            .collect();
        out.sort_unstable();
        out.dedup();
        out
    }

    /// A page turned in a reader and saved keeps its MediaBox and content
    /// and only gains `/Rotate`, so the model must be given every line of it.
    /// The v24 evaluation measured 33 of 40 on such a page; its sample was
    /// ReportLab's shape instead (page 5, below), and with the box left as it
    /// was all 40 come through at every angle. (24.0)
    #[test]
    fn a_rotated_page_gives_the_model_every_line() {
        let _cache = shared_cache();
        let path = fixture("rotated.pdf");
        let model = open_document(&path).expect("open");
        let all: Vec<u32> = (0..40).collect();
        let upright = &model.pages[0].text;
        assert_eq!(numbered_lines(upright), all, "/Rotate 0");
        for (index, degrees) in [(1usize, 90), (2, 180), (3, 270)] {
            let page = &model.pages[index];
            assert!(!page.needs_vision, "/Rotate {degrees} sent to vision");
            assert_eq!(numbered_lines(&page.text), all, "/Rotate {degrees}");
            // Same lines as the upright page, word for word: turning a page
            // changes how it is drawn, never what it says.
            let n = page.page;
            let expected = upright
                .replace("Page 1 ", &format!("Page {n} "))
                .replace("revenue of 7 ", &format!("revenue of {} ", n * 7));
            assert_eq!(page.text, expected, "/Rotate {degrees}");
            let items = page_text_items(&path, n).expect("items");
            let runs: String = items
                .iter()
                .map(|i| i.text.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            assert_eq!(numbered_lines(&runs), all, "/Rotate {degrees} runs");
        }
    }

    /// ReportLab's `setPageRotation(90)` swaps the MediaBox to `[0 0 792 612]`
    /// while portrait content is still drawn up to y = 720, which is what the
    /// evaluation's `rot90.pdf` was. Lines 0-6 lie above the box and no
    /// renderer draws them, so they are not the reader's page; whatever
    /// pdf-inspector decides about them, every line inside the box must reach
    /// the model. (24.0)
    #[test]
    fn a_page_drawn_past_its_mediabox_keeps_everything_inside_the_box() {
        let _cache = shared_cache();
        let model = open_document(&fixture("rotated.pdf")).expect("open");
        let lines = numbered_lines(&model.pages[4].text);
        assert!((7..40).all(|l| lines.contains(&l)), "lines = {lines:?}");
    }

    #[test]
    fn page_text_items_carry_geometry_for_the_requested_page() {
        let _cache = shared_cache();
        let items = page_text_items(&fixture("cjk-table.pdf"), 1).expect("items");
        assert!(!items.is_empty());
        assert!(items
            .iter()
            .all(|i| i.rect.width > 0.0 && i.rect.height > 0.0));
        // A table cell is its own run, which is what makes a hit locatable.
        assert!(items.iter().any(|i| i.text.contains("1,284")));
    }

    // --- Running headers -------------------------------------------------

    fn pages_of(texts: &[&str]) -> Vec<String> {
        texts.iter().map(|t| t.to_string()).collect()
    }

    #[test]
    fn strips_a_chapter_title_repeated_at_the_top_of_pages() {
        let _cache = shared_cache();
        let mut pages = pages_of(&[
            "<u>1.2. METRISCHE RÄUME</u>\nbody one\nmore text",
            "<u>1.2. METRISCHE RÄUME</u>\nbody two\nmore text",
            "**1.2. Metrische Räume**\nbody three\nmore text",
        ]);
        strip_running_lines(&mut pages);
        // Compared by words, not decoration: the same header appears both
        // underlined and bold in a real document.
        assert!(pages
            .iter()
            .all(|p| !p.contains("METRISCHE") && !p.contains("Metrische")));
        assert!(pages[0].starts_with("body one"));
    }

    #[test]
    fn strips_a_footer_repeated_at_the_bottom_of_pages() {
        let _cache = shared_cache();
        let mut pages = pages_of(&[
            "body one\nmore\nLösungen der Übungsaufgaben",
            "body two\nmore\nLösungen der Übungsaufgaben",
            "body three\nmore\nLösungen der Übungsaufgaben",
        ]);
        strip_running_lines(&mut pages);
        assert!(pages.iter().all(|p| !p.contains("Lösungen")));
        assert!(pages[2].ends_with("more"));
    }

    #[test]
    fn keeps_a_line_that_repeats_only_twice() {
        let _cache = shared_cache();
        let mut pages = pages_of(&["Shared\nbody one\nmore", "Shared\nbody two\nmore"]);
        strip_running_lines(&mut pages);
        assert!(pages.iter().all(|p| p.contains("Shared")));
    }

    #[test]
    fn keeps_a_repeated_line_that_is_not_at_the_edge_of_the_page() {
        let _cache = shared_cache();
        // A recurring phrase mid-paragraph is content, not furniture.
        let mut pages = pages_of(&[
            "top one\nSee also Chapter 3\nend one",
            "top two\nSee also Chapter 3\nend two",
            "top three\nSee also Chapter 3\nend three",
        ]);
        strip_running_lines(&mut pages);
        assert!(pages.iter().all(|p| p.contains("See also Chapter 3")));
    }

    #[test]
    fn keeps_a_long_first_line_even_when_it_repeats() {
        let _cache = shared_cache();
        // A repeated paragraph is not page furniture.
        let long = "x".repeat(RUNNING_LINE_MAX_CHARS + 1);
        let mut pages = pages_of(&[
            &format!("{long}\nbody\nmore"),
            &format!("{long}\nbody\nmore"),
            &format!("{long}\nbody\nmore"),
        ]);
        strip_running_lines(&mut pages);
        assert!(pages.iter().all(|p| p.contains(&long)));
    }

    #[test]
    fn never_empties_a_page_whose_only_line_is_the_header() {
        let _cache = shared_cache();
        // A blank page would be a worse lie than a repeated header.
        let mut pages = pages_of(&[
            "1.2. METRISCHE RÄUME",
            "1.2. METRISCHE RÄUME",
            "1.2. METRISCHE RÄUME",
            "1.2. METRISCHE RÄUME\nbody\nmore",
        ]);
        strip_running_lines(&mut pages);
        assert!(pages[0].contains("METRISCHE"));
        assert!(pages[1].contains("METRISCHE"));
    }

    #[test]
    fn keeps_a_chapter_title_that_also_runs_as_a_footer() {
        let _cache = shared_cache();
        // Measured on the sample document: "Lösungen der Übungsaufgaben" is a
        // chapter heading and, on the pages after it, a running footer. Without
        // the heading exemption the chapter disappeared from the outline.
        let mut pages = pages_of(&[
            "# Lösungen der Übungsaufgaben\nfirst answer\nsecond answer",
            "more answers\nstill more\n<u>Lösungen der Übungsaufgaben</u>",
            "further answers\nstill more\n<u>Lösungen der Übungsaufgaben</u>",
            "final answers\nstill more\n<u>Lösungen der Übungsaufgaben</u>",
        ]);
        strip_running_lines(&mut pages);
        assert!(
            pages[0].contains("# Lösungen der Übungsaufgaben"),
            "the chapter heading must survive",
        );
        assert!(
            pages[1..].iter().all(|p| !p.contains("Lösungen")),
            "the running footer must not",
        );
    }

    #[test]
    fn keeps_the_header_row_of_a_table_continued_across_pages() {
        let _cache = shared_cache();
        // A table spanning pages repeats its header row at the top of each one,
        // which looks exactly like running furniture. Stripping it leaves the
        // delimiter and every data row with no column labels at all.
        let header = "| Year | Revenue |";
        let mut pages: Vec<String> = ["10", "12", "14", "16"]
            .iter()
            .map(|v| format!("{header}\n|---|---|\n| 2021 | {v} |"))
            .collect();
        strip_running_lines(&mut pages);
        assert!(
            pages.iter().all(|p| p.starts_with(header)),
            "column labels must survive on every page of the table",
        );
    }

    #[test]
    fn running_headers_are_gone_from_the_real_document() {
        let _cache = shared_cache();
        // The fixture has none; this guards the call site, not the rule.
        let doc = open_document(&fixture("text-simple.pdf")).expect("open");
        assert!(doc.pages[0].text.contains("Lorem ipsum"));
    }

    #[test]
    fn page_text_items_skips_runs_with_no_area() {
        let _cache = shared_cache();
        // A zero-width run draws an invisible box; a caller highlighting it
        // looks broken rather than absent. 75 of 23,107 runs in a real
        // document have no width.
        let items = page_text_items(&fixture("form-fields.pdf"), 1).expect("items");
        assert!(items
            .iter()
            .all(|i| i.rect.width > 0.0 && i.rect.height > 0.0));
    }

    #[test]
    fn filled_form_values_reach_the_page_text() {
        let _cache = shared_cache();
        // Form field values arrive through the ordinary text path, so the
        // assistant can read them with no special handling.
        let doc = open_document(&fixture("form-fields.pdf")).expect("open");
        let text = &doc.pages[0].text;
        assert!(
            text.contains("Ada Lovelace"),
            "form value missing from page text"
        );
        assert!(text.contains("1,284.00"));
    }

    #[test]
    fn a_utf16_form_value_reaches_the_page_text() {
        // A non-ASCII field name or value is stored as a UTF-16BE text string —
        // which is how a Chinese form is filled. pdf-inspector 1.27.1 decoded it as
        // raw bytes and the value vanished from the page text; 1.27.2 decodes it.
        use lopdf::{dictionary, Document, Object, Stream, StringFormat};
        let utf16 = |s: &str| {
            let mut b = vec![0xFE, 0xFF];
            b.extend(s.encode_utf16().flat_map(u16::to_be_bytes));
            Object::String(b, StringFormat::Hexadecimal)
        };
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let font = doc.add_object(
            dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" },
        );
        let content = doc.add_object(Stream::new(
            dictionary! {},
            b"BT /F1 12 Tf 72 720 Td (Contract form) Tj ET".to_vec(),
        ));
        let page_id = doc.new_object_id();
        let field = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx",
            "T" => utf16("金额"), "V" => utf16("合同金额 1,500元"),
            "Rect" => vec![72.into(), 600.into(), 300.into(), 620.into()], "P" => page_id,
        });
        doc.objects.insert(page_id, Object::Dictionary(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => content, "Annots" => vec![field.into()],
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
        }));
        doc.objects.insert(
            pages_id,
            Object::Dictionary(
                dictionary! { "Type" => "Pages", "Kids" => vec![page_id.into()], "Count" => 1 },
            ),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id, "AcroForm" => dictionary! { "Fields" => vec![field.into()] } });
        doc.trailer.set("Root", catalog);
        let dir = std::env::temp_dir().join(format!("pagewise-form-utf16-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("form-utf16.pdf");
        doc.save(&path).unwrap();
        let _cache = shared_cache();
        let opened = open_document(path.to_str().unwrap()).expect("open");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(
            opened.pages[0].text.contains("合同金额 1,500元"),
            "form value lost: {:?}",
            opened.pages[0].text
        );
    }

    #[test]
    fn page_text_items_rejects_a_zero_page() {
        let _cache = shared_cache();
        let err = page_text_items(&fixture("cjk-table.pdf"), 0).unwrap_err();
        assert!(err.contains("1-based"));
    }

    #[test]
    fn page_text_items_is_empty_past_the_end_rather_than_failing() {
        let _cache = shared_cache();
        let items = page_text_items(&fixture("cjk-table.pdf"), 99).expect("items");
        assert!(items.is_empty());
    }

    #[test]
    fn damaged_file_fails_cleanly() {
        let _cache = shared_cache();
        // Coded (24.0), so the front end can say "damaged" and what to do.
        let err = open_document(&fixture("damaged.pdf")).unwrap_err();
        assert!(err.starts_with(doc_check::PDF_DAMAGED), "{err}");
    }

    #[test]
    fn a_password_protected_pdf_says_so() {
        let _cache = shared_cache();
        let err = open_document(&fixture("encrypted.pdf")).unwrap_err();
        assert!(err.starts_with(doc_check::PDF_ENCRYPTED), "{err}");
    }

    #[test]
    fn an_owner_only_protected_pdf_still_opens() {
        let _cache = shared_cache();
        // Restrictions without a user password: the empty password opens it,
        // so it must not be reported as needing one.
        let doc = open_document(&fixture("encrypted-owner-only.pdf")).expect("opens");
        assert!(doc.page_count >= 1);
    }

    #[test]
    fn sample_pdf_extracts_internal_goto_link_table_and_strips_page_footers() {
        let _cache = shared_cache();
        let doc = open_document(&resource("sample.pdf")).expect("sample opens");
        assert_eq!(doc.page_count, 2);
        assert!(doc.pages[0].has_table, "expected pricing table on page 1");
        assert!(
            doc.links
                .iter()
                .any(|l| l.page == 1 && l.url == "pagewise-goto:2"),
            "expected internal link to page 2, got {:?}",
            doc.links
        );
        assert!(
            !doc.pages[0].text.ends_with("1 / 2"),
            "running footer should be stripped"
        );
        assert!(
            !doc.pages[1].text.ends_with("2 / 2"),
            "running footer should be stripped"
        );
    }

    /// A destination's own point, by fit type (51.0): what names no place on the page gives none.
    #[test]
    fn a_destination_keeps_the_point_it_names() {
        use lopdf::Object::{Name, Null, Real};
        let doc = lopdf::Document::new();
        let pages: HashMap<lopdf::ObjectId, u32> = [((7, 0), 3)].into();
        let dest = |tail: Vec<lopdf::Object>| {
            let mut arr = vec![lopdf::Object::Reference((7, 0))];
            arr.extend(tail);
            resolve_dest_value(&doc, &lopdf::Object::Array(arr), &pages, 5, None).unwrap()
        };
        let fit = |name: &str| Name(name.as_bytes().to_vec());
        assert_eq!(
            dest(vec![fit("XYZ"), 72.into(), Real(512.5), Null]),
            Dest {
                page: 3,
                at: Some((72.0, 512.5))
            }
        );
        assert_eq!(
            dest(vec![fit("XYZ"), Null, 300.into()]).at,
            Some((0.0, 300.0))
        );
        assert_eq!(dest(vec![fit("FitH"), 640.into()]).at, Some((0.0, 640.0)));
        assert_eq!(
            dest(vec![
                fit("FitR"),
                10.into(),
                20.into(),
                200.into(),
                400.into()
            ])
            .at,
            Some((10.0, 400.0))
        );
        for whole in [
            vec![],
            vec![fit("Fit")],
            vec![fit("XYZ"), Null, Null, Null],
            vec![fit("XYZ"), 0.into(), 0.into(), 0.into()],
        ] {
            assert_eq!(dest(whole), Dest { page: 3, at: None });
        }
    }

    #[test]
    fn strips_numbered_running_footers_while_keeping_numbered_lists() {
        let _cache = shared_cache();
        let mut pages = pages_of(&[
            "1. Scope of work\nbody one\nPage 1 of 3",
            "1. Scope of work\nbody two\nPage 2 of 3",
            "2. Payment terms\nbody three\nPage 3 of 3",
        ]);
        strip_running_lines(&mut pages);
        assert!(pages[0].starts_with("1. Scope of work"));
        assert!(pages.iter().all(|p| !p.contains("of 3")));
    }

    #[test]
    fn keeps_repeated_bottom_footnotes_and_repairs_soft_hyphens_and_booktabs_captions() {
        let _cache = shared_cache();
        let mut pages = pages_of(&[
            "Revenue summary\nrow one\n* Unaudited management figures",
            "Expense summary\nrow two\n* Unaudited management figures",
            "Cashflow summary\nrow three\n* Unaudited management figures",
        ]);
        strip_running_lines(&mut pages);
        assert!(
            pages
                .iter()
                .all(|p| p.contains("* Unaudited management figures")),
            "asterisk footnotes must survive bottom stripping"
        );

        let cleaned = clean_extracted_markdown(
            "compart\u{00AD} ment and co\u{2011}\nordinated\n\n\
             | Table 1: Quarterly Revenue |  |  |\n\
             |---|---|---|\n\
             | Segment | Q1 | Q2 |\n\
             | Cloud | 120 | 145 |",
        );
        assert!(cleaned.contains("compartment and coordinated"), "{cleaned}");
        assert!(
            cleaned.contains("Table 1: Quarterly Revenue\n\n| Segment | Q1 | Q2 |\n|---|---|---|"),
            "{cleaned}"
        );
    }

    #[test]
    fn unlocks_user_encrypted_pdf_in_session_memory_and_clears_on_close() {
        let _cache = shared_cache();
        let tmp = std::env::temp_dir().join(format!("pagewise-unlock-{}.pdf", std::process::id()));
        std::fs::copy(fixture("encrypted.pdf"), &tmp).unwrap();
        let tmp_str = tmp.to_str().unwrap();

        assert!(unlock_pdf(&tmp, "wrong-password")
            .unwrap_err()
            .starts_with(doc_check::PDF_ENCRYPTED));
        unlock_pdf(&tmp, "secret").expect("correct password unlocks in memory");
        let doc = open_document(tmp_str).expect("unlocked PDF opens");
        assert!(doc.page_count >= 1);
        assert!(cached_pdf_bytes(&tmp).is_some());

        doc_check::remove_session_password(&tmp);
        evict_cached_pdf(&tmp);
        assert!(open_document(tmp_str)
            .unwrap_err()
            .starts_with(doc_check::PDF_ENCRYPTED));
        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn truly_blank_separator_page_skips_vision_queue() {
        let _cache = shared_cache();
        use lopdf::{dictionary, Document, Object, Stream};
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
        });
        let content1 = doc.add_object(Stream::new(
            dictionary! {},
            b"BT /F1 12 Tf 72 700 Td (Chapter One) Tj 0 -18 Td (First line of native prose.) Tj 0 -18 Td (Second line of native prose.) Tj 0 -18 Td (Third line of native prose.) Tj ET".to_vec(),
        ));
        let content2 = doc.add_object(Stream::new(dictionary! {}, Vec::new()));
        let page1 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => resources_id,
            "Contents" => content1,
        });
        let page2 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => content2,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page1.into(), page2.into()],
                "Count" => 2,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let tmp =
            std::env::temp_dir().join(format!("pagewise-blank-sep-{}.pdf", std::process::id()));
        doc.save(&tmp).unwrap();
        let model = open_document(tmp.to_str().unwrap()).expect("opens");
        assert_eq!(model.page_count, 2);
        assert!(!model.pages[0].needs_vision);
        assert!(model.pages[1].text.is_empty());
        assert!(
            !model.pages[1].needs_vision,
            "intentionally blank page with no text or images must not be sent to OCR/vision"
        );
        evict_cached_pdf(&tmp);
        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn prose_region_leaves_math_latex_empty() {
        let _cache = shared_cache();
        let region = extract_region(
            &fixture("text-simple.pdf"),
            1,
            Rect {
                x: 0.0,
                y: 0.0,
                width: 612.0,
                height: 792.0,
            },
        )
        .expect("region");
        assert!(
            region.latex.is_none(),
            "prose face must not pass the math gate"
        );
    }

    #[test]
    fn region_extraction_works_across_rotated_and_cropped_pages() {
        let _cache = shared_cache();
        let rot = fixture("rotated.pdf");
        for page in 1..=4 {
            let region = extract_region(
                &rot,
                page,
                Rect {
                    x: 60.0,
                    y: 50.0,
                    width: 450.0,
                    height: 200.0,
                },
            )
            .expect("rotated region");
            assert!(
                region.text.contains(&format!("Page {page} body text")),
                "page {page} text = {}",
                region.text
            );
        }
        let cropped = extract_region(
            &fixture("cropped.pdf"),
            1,
            Rect {
                x: 20.0,
                y: 40.0,
                width: 350.0,
                height: 150.0,
            },
        )
        .expect("cropped region");
        assert!(
            cropped.text.contains("Marker text"),
            "cropped = {}",
            cropped.text
        );
    }

    #[test]
    fn repairs_merged_summary_rows_and_swallowed_bottom_captions() {
        let _cache = shared_cache();
        let merged = "|序号|设备名称|型号|数量|单价（元）|小计（元）|\n|---|---|---|---|---|---|\n|1|数字化摄影|HY-DR|2 台|1,280,000.00|2,560,000.00|\n|4 合计|影像工作站及软件授权 4,368,000.00|HY-WS 9|4 套|55,000.00|220,000.00|\n\n2.2 合同价格固定。";
        let fixed = repair_booktabs_captions(merged);
        assert!(
            fixed.contains("|4|影像工作站及软件授权|HY-WS 9|4 套|55,000.00|220,000.00|"),
            "{fixed}"
        );
        assert!(fixed.contains("|合计|4,368,000.00|||||"), "{fixed}");

        let swallowed = "|Trace|LRU|ARC|TinyLFU|Sieve-A|\n|---|---|---|---|---|\n|MIX|45.8|44.1|43.9|44.6|\n|Table unique bytes. Lower is better.|Byte miss|ratio (%)|at a capacity|of 2% of|\n\nHere k(o) is the size class.\n\n1:\n\n# 5 Results";
        let fixed_cap = repair_booktabs_captions(swallowed);
        assert!(
            fixed_cap.contains("Table 1: Byte miss ratio (%) at a capacity of 2% of unique bytes. Lower is better."),
            "{fixed_cap}"
        );
        assert!(!fixed_cap.contains("\n1:\n"), "{fixed_cap}");
    }

    #[test]
    fn two_slot_lru_and_stamp_lock_prevent_split_brain() {
        let _cache = exclusive_cache();
        let a = fixture("text-simple.pdf");
        let b = fixture("cropped.pdf");
        open_document(&a).expect("open a");
        open_document(&b).expect("open b");
        // Both A and B stay resident in the 2-slot LRU cache!
        assert!(
            cached_pdf_arc(Path::new(&a)).is_some(),
            "A evicted despite 2-slot LRU"
        );
        assert!(
            cached_pdf_arc(Path::new(&b)).is_some(),
            "B should be cached"
        );

        // Copy `text-simple.pdf` to a temp file, cache it under `stamp_v1`, then
        // overwrite it on disk: querying with `stamp_v1` still serves `stamp_v1`'s
        // snapshot from RAM without split-brain, while querying a bogus stamp errors
        // with `pdf-changed`.
        let tmp = std::env::temp_dir().join(format!("pagewise-stamp-{}.pdf", std::process::id()));
        std::fs::copy(&a, &tmp).unwrap();
        let meta1 = std::fs::metadata(&tmp).unwrap();
        let stamp1 = doc_check::stamp_of_meta(&meta1).unwrap();
        let tmp_str = tmp.to_str().unwrap();
        let items_v1 = page_text_items_checked(tmp_str, 1, Some(&stamp1)).expect("v1 items");
        assert!(!items_v1.is_empty());

        std::fs::copy(&b, &tmp).unwrap();
        let items_pinned = page_text_items_checked(tmp_str, 1, Some(&stamp1))
            .expect("pinned snapshot survives disk overwrite");
        assert_eq!(items_pinned.len(), items_v1.len());

        evict_cached_pdf(&tmp);
        let err = page_text_items_checked(tmp_str, 1, Some(&stamp1)).unwrap_err();
        assert!(err.starts_with(doc_check::PDF_CHANGED), "got {err}");
        let _ = std::fs::remove_file(&tmp);
    }

    /// Two columns 12 points apart come from the extractor line across line, their baselines not even the same: a
    /// sentence of the first is read on in the first (56.0). What crosses both stays in its place, and a table is
    /// read across.
    #[test]
    fn runs_of_two_columns_follow_each_other_down_each_column() {
        let run = |x: f32, y: f32, width: f32, text: &str| {
            text_item(
                Rect {
                    x,
                    y,
                    width,
                    height: 10.0,
                },
                text,
            )
        };
        let texts =
            |items: &[TextItemRect]| items.iter().map(|i| i.text.clone()).collect::<Vec<_>>();
        let columns = |top: f32, name: &str| {
            (0..5)
                .flat_map(|n| {
                    let y = top - n as f32 * 13.0;
                    [
                        run(60.0, y, 90.0, &format!("{name} left {n}")),
                        run(156.0, y, 140.0, "goes on"),
                        run(308.0, y - 4.0, 236.0, &format!("{name} right {n}")),
                    ]
                })
                .collect::<Vec<_>>()
        };
        let mut items = vec![run(120.0, 720.0, 360.0, "The title over both")];
        items.extend(columns(690.0, "first"));
        items.push(run(60.0, 600.0, 484.0, "A figure's words over both"));
        items.extend(columns(570.0, "second"));
        order_by_column(&mut items);
        let mut expected = vec!["The title over both".to_string()];
        for name in ["first", "second"] {
            if name == "second" {
                expected.push("A figure's words over both".into());
            }
            for n in 0..5 {
                expected.extend([format!("{name} left {n}"), "goes on".into()]);
            }
            expected.extend((0..5).map(|n| format!("{name} right {n}")));
        }
        assert_eq!(texts(&items), expected);

        // A table over the page's width, and one column of justified words: as they were.
        let mut table: Vec<_> = (0..8)
            .flat_map(|n| {
                let y = 700.0 - n as f32 * 16.0;
                [60.0, 180.0, 310.0, 430.0].map(|x| run(x, y, 50.0, &format!("cell {x} {n}")))
            })
            .collect();
        let as_read = texts(&table);
        order_by_column(&mut table);
        assert_eq!(texts(&table), as_read);
        let mut lines: Vec<_> = (0..20)
            .flat_map(|n| {
                let y = 700.0 - n as f32 * 13.0;
                let shift = (n * 37 % 90) as f32;
                [
                    run(60.0, y, 190.0 + shift, &format!("line {n}")),
                    run(258.0 + shift, y, 286.0 - shift, "to its end"),
                ]
            })
            .collect();
        let as_read = texts(&lines);
        order_by_column(&mut lines);
        assert_eq!(texts(&lines), as_read);
    }

    /// The front end always pins `expectedStamp`, which used to send every
    /// request for a document over 1,000 pages down a whole-document extraction with no two-column
    /// ordering. One page, from the snapshot, ordered like a small document (30.1).
    #[test]
    fn large_document_pinned_read_extracts_one_page_in_column_order() {
        let _cache = exclusive_cache();
        use lopdf::{dictionary, Document, Object, Stream};
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        });
        let resources_id =
            doc.add_object(dictionary! { "Font" => dictionary! { "F1" => font_id } });
        let filler = doc.add_object(Stream::new(
            dictionary! {},
            b"BT /F1 12 Tf 72 700 Td (Filler page) Tj ET".to_vec(),
        ));
        let mut columns = String::from("BT /F1 11 Tf ");
        for (row, y) in [700, 680, 660].iter().enumerate() {
            columns.push_str(&format!(
                "1 0 0 1 72 {y} Tm (Left {row}) Tj 1 0 0 1 330 {y} Tm (Right {row}) Tj "
            ));
        }
        columns.push_str("ET");
        let last = doc.add_object(Stream::new(dictionary! {}, columns.into_bytes()));
        let total = POSITIONS_PAGE_LIMIT as u32 + 1;
        let kids: Vec<Object> = (1..=total)
            .map(|n| {
                doc.add_object(dictionary! {
                    "Type" => "Page",
                    "Parent" => pages_id,
                    "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
                    "Resources" => resources_id,
                    "Contents" => if n == total { last } else { filler },
                })
                .into()
            })
            .collect();
        doc.objects.insert(
            pages_id,
            Object::Dictionary(
                dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => total as i64 },
            ),
        );
        let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog_id);
        let tmp = std::env::temp_dir().join(format!("pagewise-large-{}.pdf", std::process::id()));
        doc.save(&tmp).unwrap();
        let path = tmp.to_str().unwrap();
        let stamp = doc_check::stamp_of_meta(&std::fs::metadata(&tmp).unwrap()).unwrap();

        let pinned = page_text_items_checked(path, total, Some(&stamp)).expect("pinned items");
        let order = [
            "Left 0", "Left 1", "Left 2", "Right 0", "Right 1", "Right 2",
        ];
        assert_eq!(
            pinned.iter().map(|i| i.text.trim()).collect::<Vec<_>>(),
            order
        );
        // Asserted on one held entry: parallel tests may evict the shared 2-slot cache.
        let cached = get_or_load_pdf_for_stamp(path, Some(&stamp)).expect("cached");
        lock_unpoisoned(&cached.large_positions).clear();
        let items = large_page_text_items(&cached, total).expect("items");
        let texts: Vec<&str> = items.iter().map(|i| i.text.trim()).collect();
        assert_eq!(texts, order);
        assert_eq!(
            lock_unpoisoned(&cached.large_positions).len(),
            1,
            "only the requested page"
        );

        evict_cached_pdf(&tmp);
        let _ = std::fs::remove_file(&tmp);
    }

    /// A share that has gone answers with another error than "not found": the
    /// open document is read on from memory all the same (57.0).
    #[cfg(unix)]
    #[test]
    fn a_document_whose_file_cannot_be_reached_is_read_on_from_memory() {
        let _cache = exclusive_cache();
        let dir = std::env::temp_dir().join(format!("pagewise-share-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dir = std::fs::canonicalize(&dir).unwrap();
        let file = dir.join("open.pdf");
        std::fs::write(&file, b"%PDF-1.4 the bytes it was opened with").unwrap();
        let path = file.to_str().unwrap();
        let opened = get_or_load_pdf(path).expect("opened");
        assert!(held_path(&file).is_none(), "the file is there");

        std::fs::remove_file(&file).unwrap();
        std::fs::remove_dir(&dir).unwrap();
        std::fs::write(&dir, b"not a folder").unwrap();
        let error = std::fs::metadata(&file).unwrap_err();
        assert_ne!(error.kind(), std::io::ErrorKind::NotFound);
        let held = get_or_load_pdf(path).expect("held");
        assert_eq!(held.bytes, opened.bytes);

        evict_cached_pdf(&file);
        assert!(held_path(&file).is_none(), "closed: nothing is held");
        std::fs::remove_file(&dir).unwrap();
    }

    /// A file rewritten while it is read is never cached as bytes of one
    /// length under another's stamp (v31 R-10).
    #[test]
    fn bytes_are_cached_under_their_own_stamp_while_a_writer_rewrites_them() {
        let _cache = exclusive_cache();
        let dir = std::env::temp_dir().join(format!("pagewise-r10-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("racing.pdf");
        std::fs::write(&file, vec![b'a'; 4096]).unwrap();
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let writer = {
            let (file, stop) = (file.clone(), std::sync::Arc::clone(&stop));
            std::thread::spawn(move || {
                let mut n = 0usize;
                while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                    n += 1;
                    std::fs::write(&file, vec![b'b'; 4096 + (n % 7) * 1024]).unwrap();
                }
            })
        };
        for _ in 0..200 {
            let (key, stamp, raw) = read_with_stamp(file.to_str().unwrap()).unwrap();
            assert_eq!(raw.len() as u64, key.1, "bytes and key disagree on length");
            assert!(
                stamp.ends_with(&format!(":{}", raw.len())),
                "stamp {stamp} is not for {} bytes",
                raw.len()
            );
        }
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        writer.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The watcher is armed with what was parsed, not with the file as it is
    /// afterwards (v31 R-07).
    #[test]
    fn the_cached_stamp_is_the_parsed_snapshots_after_the_file_changes() {
        let _cache = exclusive_cache();
        let dir = std::env::temp_dir().join(format!("pagewise-r07-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("doc.pdf");
        std::fs::copy(fixture("text-simple.pdf"), &file).unwrap();
        let path = file.to_str().unwrap();
        let parsed = get_or_load_pdf(path).unwrap().stamp.clone();
        std::thread::sleep(std::time::Duration::from_millis(20));
        let mut changed = std::fs::read(&file).unwrap();
        changed.extend_from_slice(b"\n% recompiled\n");
        std::fs::write(&file, changed).unwrap();
        assert_eq!(cached_stamp(path).as_deref(), Some(parsed.as_str()));
        let now = doc_check::stamp_of_meta(&std::fs::metadata(&file).unwrap()).unwrap();
        assert_ne!(now, parsed, "the file did change on disk");
        evict_cached_pdf(&file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cyclic_dest_dictionary_does_not_overflow_stack() {
        let mut doc = lopdf::Document::with_version("1.5");
        let id = (10, 0);
        let mut dict = lopdf::Dictionary::new();
        dict.set("D", lopdf::Object::Reference(id));
        doc.objects.insert(id, lopdf::Object::Dictionary(dict));
        let obj_to_page = HashMap::new();
        assert_eq!(
            resolve_dest_value(&doc, &lopdf::Object::Reference(id), &obj_to_page, 1, None),
            None
        );
    }

    /// A one-page PDF whose content stream is `content`, with Helvetica as /F1.
    fn one_page_pdf(name: &str, content: &[u8]) -> std::path::PathBuf {
        use lopdf::{dictionary, Document, Object, Stream};
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        });
        let resources_id =
            doc.add_object(dictionary! { "Font" => dictionary! { "F1" => font_id } });
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.to_vec()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => resources_id, "Contents" => content_id,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(
                dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 },
            ),
        );
        let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog_id);
        let tmp = std::env::temp_dir().join(format!("pagewise-{name}-{}.pdf", std::process::id()));
        doc.save(&tmp).unwrap();
        tmp
    }

    /// Text in a Type 3 font stands on its line, however the font mirrors y (56.0): the extractor put all that
    /// Chrome writes in an OpenType font one line down. The dvips kind, which it is made for, stays as it was.
    #[test]
    fn type3_text_stands_on_its_line() {
        let _cache = shared_cache();
        use lopdf::{dictionary, Document, Object, Stream};
        let at = |name: &str, bbox: [i64; 4], page: &str, line: &str, rises: i64| {
            let mut doc = Document::with_version("1.4");
            let pages_id = doc.new_object_id();
            let shape = format!("600 0 0 0 500 700 d1 50 0 400 {rises} re f");
            let glyph = doc.add_object(Stream::new(dictionary! {}, shape.into_bytes()));
            let font = doc.add_object(dictionary! {
                "Type" => "Font", "Subtype" => "Type3",
                "FontMatrix" => vec![Object::Real(0.001), 0.into(), 0.into(), Object::Real(-0.001), 0.into(), 0.into()],
                "FontBBox" => bbox.iter().map(|&n| n.into()).collect::<Vec<Object>>(),
                "FirstChar" => 65, "LastChar" => 66, "Widths" => vec![600.into(), 600.into()],
                "Encoding" => dictionary! { "Type" => "Encoding",
                    "Differences" => vec![65.into(), Object::Name(b"A".to_vec()), Object::Name(b"B".to_vec())] },
                "CharProcs" => dictionary! { "A" => glyph, "B" => glyph },
            });
            let content = format!("{page} BT /F1 20 Tf {line} Tm (ABAB) Tj ET");
            let content = doc.add_object(Stream::new(dictionary! {}, content.into_bytes()));
            let page = doc.add_object(dictionary! {
                "Type" => "Page", "Parent" => pages_id, "Contents" => content,
                "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
                "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
            });
            let pages =
                dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 };
            doc.objects.insert(pages_id, Object::Dictionary(pages));
            let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
            doc.trailer.set("Root", catalog);
            let tmp =
                std::env::temp_dir().join(format!("pagewise-t3-{name}-{}.pdf", std::process::id()));
            doc.save(&tmp).unwrap();
            let path = tmp.to_str().unwrap();
            let items = page_text_items(path, 1).unwrap();
            // A box drawn over the line, from the page's top left, reads it.
            let read = extract_region(
                path,
                1,
                Rect {
                    x: 90.0,
                    y: 172.0,
                    width: 100.0,
                    height: 20.0,
                },
            );
            assert_eq!(read.unwrap().text, "ABAB", "{name}");
            std::fs::remove_file(&tmp).ok();
            assert_eq!(items.len(), 1, "{name}");
            items[0].rect
        };
        // As Skia writes it: the page is mirrored, the line back again, and the glyphs rise in negative y.
        let skia = at(
            "skia",
            [-13, 234, 948, -700],
            "1 0 0 -1 0 792 cm",
            "1 0 0 -1 100 192",
            -700,
        );
        // As dvips does: only the line is mirrored, and the glyphs rise in positive y.
        let dvips = at("dvips", [-13, -234, 948, 700], "", "1 0 0 -1 100 600", 700);
        for rect in [skia, dvips] {
            assert!(
                (rect.y - 600.0).abs() < 1.0 && (rect.height - 20.0).abs() < 1.0,
                "{rect:?}"
            );
        }
    }

    /// Text a reader cannot see — white on the page, under 1 pt, or clip-only
    /// (render mode 7) — is counted per page; visible text is not (43).
    #[test]
    fn hidden_text_is_counted_per_page() {
        let _cache = shared_cache();
        let visible = one_page_pdf(
            "visible-text",
            b"BT /F1 12 Tf 72 700 Td (Plain visible prose on the page.) Tj ET",
        );
        let model = open_document(visible.to_str().unwrap()).expect("opens");
        assert_eq!(model.pages[0].hidden_text_chars, 0);
        evict_cached_pdf(&visible);
        let _ = std::fs::remove_file(&visible);

        let hidden = one_page_pdf(
            "hidden-text",
            b"BT /F1 12 Tf 72 700 Td (Plain visible prose on the page.) Tj ET \
              BT 1 1 1 rg /F1 12 Tf 72 650 Td (WHITEWORDS) Tj ET \
              BT 0 0 0 rg /F1 0.5 Tf 72 600 Td (tinywords) Tj ET \
              BT 7 Tr /F1 12 Tf 72 550 Td (CLIPWORDS) Tj ET",
        );
        let model = open_document(hidden.to_str().unwrap()).expect("opens");
        let count = model.pages[0].hidden_text_chars;
        evict_cached_pdf(&hidden);
        let _ = std::fs::remove_file(&hidden);
        // WHITEWORDS (10) + tinywords (9) + CLIPWORDS (9).
        assert_eq!(count, 28, "{:?}", model.pages[0].text);
    }

    fn run(page: u32, x: f32, reason: Invisibility) -> HiddenRun {
        HiddenRun {
            page,
            rect: Rect {
                x,
                y: 100.0,
                width: 50.0,
                height: 10.0,
            },
            chars: 5,
            reason,
        }
    }

    /// An OCR layer over a scan is unpainted by design, and white text over a
    /// photo shows: neither counts. Tiny text counts wherever it is.
    #[test]
    fn hidden_text_over_an_image_is_not_counted_unless_tiny() {
        let figures = [Figure {
            page: 1,
            rect: Rect {
                x: 0.0,
                y: 0.0,
                width: 300.0,
                height: 300.0,
            },
        }];
        let runs = [
            run(1, 10.0, Invisibility::NotPainted),
            run(1, 10.0, Invisibility::WhiteFill),
            run(1, 10.0, Invisibility::Tiny),
            run(1, 400.0, Invisibility::NotPainted),
            run(2, 10.0, Invisibility::WhiteFill),
        ];
        let counts = hidden_text_chars(&runs, &figures);
        assert_eq!(
            counts.get(&1),
            Some(&10),
            "tiny over the image + unpainted beside it"
        );
        assert_eq!(counts.get(&2), Some(&5), "the image is on another page");
    }

    #[test]
    fn only_text_dense_with_replacement_characters_is_garbled() {
        assert!(!is_garbled_text(
            "A good page of text with one stray \u{fffd} symbol."
        ));
        assert!(!is_garbled_text(&format!(
            "{}{}",
            "a".repeat(2000),
            "\u{fffd}".repeat(5)
        )));
        assert!(is_garbled_text(
            "\u{fffd}\u{fffd}\u{fffd} \u{fffd}\u{fffd} abc"
        ));
        assert!(!is_garbled_text(""));
        // Dense with it, a page is garbled whatever its fonts report (58.0).
        let texts = vec!["\u{fffd}".repeat(10), "fine".to_string()];
        let garbled = garbled_pages(b"not a pdf", &texts, &HashMap::new());
        assert_eq!(garbled, HashMap::from([(0, false)]));
    }

    /// Fonts that name their CMap (58.0). `cargo test named_cmaps -- --nocapture` shows what is read.
    #[test]
    fn pages_in_fonts_that_name_their_cmap_are_left_to_the_viewer() {
        let doc = open_document(&fixture("named-cmaps.pdf")).expect("opens");
        let viewer: Vec<u32> = (doc.pages.iter())
            .filter(|p| p.viewer_text)
            .map(|p| p.page)
            .collect();
        // Every encoding, both ways of setting, and a page with one such line.
        assert_eq!(viewer, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14]);
        for page in &doc.pages {
            assert!(!page.text.contains('\u{fffd}'), "page {}", page.page);
            assert_eq!(page.text.is_empty(), page.page != 12, "page {}", page.page);
        }
        // English that only shares its resources with the font keeps its text.
        assert!(doc.pages[11].text.contains("Clause 8 of this agreement"));
        // Beside a font with gaps pdf.js would answer bare codes: OCR reads it.
        assert!(doc.pages[12].needs_vision && !doc.pages[12].viewer_text);
        assert!(doc.outline.iter().all(|h| !h.title.contains('\u{fffd}')));
    }

    #[test]
    fn a_document_without_such_fonts_is_not_looked_through() {
        for name in ["text-pages.pdf", "cjk-table.pdf", "tagged-headings.pdf"] {
            let cached = get_or_load_pdf(&fixture(name)).unwrap();
            assert!(cached.lopdf_meta().unwrap().named_cmaps.is_empty());
        }
    }
}
