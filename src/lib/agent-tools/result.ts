import type { PageLink } from "../page-links";

/**
 * What a read puts into the model's context.
 *
 * There was no shared shape: six tools assembled objects at thirty-one separate
 * `return {` sites, with nineteen kinds of field on one and one on another. That
 * is not a tidiness complaint — it is why two problems went unnoticed for
 * several releases. The survey was sending 1,273 tokens of per-page character
 * counts, and five standing notes were being resent per call, and nothing in
 * the codebase showed, in one place, what the tools actually put into the
 * context. A type does.
 *
 * The rule this encodes: a result carries **what was read** and **what was
 * found beside it**, and nothing that says the same thing every time. Standing
 * instructions belong in the system prompt, where they are sent once and land
 * inside the cached prefix. Only text that genuinely varies with the situation
 * — a quota reached, a page that changed under a read — rides along here.
 */

/** A passage the reader singled out, carried beside the page it sits on. */
export interface MarkAttachment {
  page: number;
  text: string;
  note?: string;
}

/** External PDF annotation / sticky note / form value on a delivered page (29.0). */
export interface AnnotationAttachment {
  page: number;
  subtype: string;
  author?: string;
  quoted?: string;
  contents?: string;
}

/**
 * Things found beside the text, which the text itself does not contain.
 *
 * Each is explained once in the system prompt. Nothing here carries prose.
 */
export interface ReadAttachments {
  /** Hyperlink destinations; they live in the PDF's annotations, not the text. */
  links?: PageLink[];
  /** Passages the reader marked, with their notes. Read-only. */
  marks?: MarkAttachment[];
  /** Passages the assistant itself left marked with `show` (45.0): never the reader's. */
  assistantMarks?: MarkAttachment[];
  /** Third-party PDF highlights, redlines, sticky notes, or filled form fields on the page. */
  annotations?: AnnotationAttachment[];
}

