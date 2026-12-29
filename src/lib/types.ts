import type { DocAnnotation } from "./pdf-annotations";
export type PreviewQuality = "auto" | "crisp" | "performance";

export type PageTextSource = "native" | "vision" | "ocr";

export interface PageText {
  page: number;
  text: string;
  /**
   * Where the text came from. Vision text was paid for per page; native text is
   * free to recompute on every open. Merges must never let the free one win.
   * OCR text (14.0) is local and free, but costs seconds per page and is the
   * least faithful of the three: native text outranks it, vision text too.
   */
  source?: PageTextSource;
  /** Characters of the text layer a reader cannot see; goes with native text only, and absent when there are none (57.0). */
  hiddenTextChars?: number;
}

/** A rectangle in PDF points. Bottom-left origin, as the Rust side documents. */
export interface PdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where a located quote stands on one run (55.0). The rect is the whole run's; `part` says which of its
 * characters are the quote's, `[from, to)` of its text, and is absent when they all are or cannot be told.
 */
export interface QuoteRect extends PdfRect {
  part?: { text: string; from: number; to: number };
}

export interface DocHeading {
  title: string;
  page: number;
  level: number;
  /** Where on the page the document says it starts: a PDF point, bottom-left origin (51.0). */
  at?: [number, number];
}

export interface DocLink {
  page: number;
  url: string;
  /** The line the link sits on, or "" when none could be matched. */
  context: string;
  rect: PdfRect;
  /** Where on its target page an internal link points; absent when only the page is named (51.0). */
  target?: [number, number];
}

export interface DocFigure {
  page: number;
  rect: PdfRect;
}

/** Everything one parse of a PDF yields. Mirrors `inspect::DocumentModel`. */
export interface DocumentModel {
  page_count: number;
  title: string | null;
  pages: {
    page: number;
    text: string;
    needs_vision: boolean;
    has_table: boolean;
    /** Characters a reader cannot see (white, under 1 pt, or clip-only text) — 43. */
    hidden_text_chars?: number;
    /** Its fonts are ones only pdf.js can read (58.0): see `viewer-text.ts`. */
    viewer_text?: boolean;
  }[];
  outline: DocHeading[];
  /** Headings the document declares itself, when it is a tagged PDF. */
  structure_outline: DocHeading[];
  links: DocLink[];
  figures: DocFigure[];
}

/** A run of text on a page and where it sits. Rect is bottom-left origin. */
export interface TextItemRect {
  text: string;
  rect: PdfRect;
  /** OCR runs on a `/Rotate` page: the box upright, for reading-order geometry (v31). */
  layout?: PdfRect;
  /** Words were taken out of the text and not of the rect: a place in one is no longer a place in the other. */
  cut?: boolean;
}

export interface RegionText {
  text: string;
  table: string | null;
  latex?: string | null;
}

export interface LoadedDocument {
  path: string;
  name: string;
  kind: "pdf" | "image";
  pages: PageText[];
  totalPages: number;
  /**
   * Freshness key (mtime + size) for the file on disk. Keys the persistent page
   * index; empty/absent means the index cache is bypassed for this document.
   */
  stamp?: string;
  /**
   * Content fingerprint — what the file is, as opposed to where it is. The
   * reader's marks, findings and chat are keyed on it beside the path, so a
   * renamed or moved file finds its own record. Empty when unobtainable; see
   * `file-identity.ts`.
   */
  identity?: string;
  /** Title from the PDF's metadata, when it has one. */
  title?: string;
  /**
   * The document's sections — already arbitrated.
   *
   * Bookmarks if it has them, else its tagged headings, else headings recovered
   * from the text. Resolved once at load so the reader's sidebar and the model
   * are never looking at two different lists; see `preferAuthoredOutline`.
   */
  outline?: DocHeading[];
  links?: DocLink[];
  figures?: DocFigure[];
  /** Pages whose text contains a table. */
  tablePages?: number[];
  /** Pages whose words, text and runs alike, are pdf.js's: the extractor cannot read their fonts (58.0). */
  viewerTextPages?: number[];
  /**
   * Notes already written on the document by whoever sent it — highlights,
   * sticky notes, questions in the margin. Not the reader's own marks, which
   * live in `mark-store` and use the other coordinate convention.
   */
  annotations?: DocAnnotation[];
  /** PageWise's own annotations in an exported "PDF with evidence", restored as marks (v32). */
  evidence?: DocAnnotation[];
  /** Every page was looked at for them, so `evidence` is all there is, or there is none (52.0). */
  evidenceComplete?: true;
  /** Seeded page dimensions (e.g. page 1) so initial mount avoids a scale=1→fit reflow (29.0). */
  initialPageSizes?: Array<{ page: number; size: { width: number; height: number } }>;
  /** True during progressive fast-shell mount while full Rust text extraction is still finishing (29.0). */
  extracting?: boolean;
  /**
   * What each page calls itself, when that differs from where it sits.
   *
   * Absent for the great majority of documents — see `page-labels.ts`. Present
   * means the reader and the app count differently, and every number crossing
   * between them has to say which kind it is.
   */
  pageLabels?: string[];
}
