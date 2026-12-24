import { docCache } from "./doc-cache";
import { markColorOf } from "./evidence-colors";
import { findingsLoaded, getFindings } from "./finding-store";
import { loadPageRuns as pageRuns } from "./finding-anchor-cache";
import { evidenceRestored, getMarks, importMarks, marksLoaded, noteEvidenceRestored, type NewMark } from "./mark-store";
import { getPageGeometry, hideBakedAnnotations } from "./pdf";
import { PAGEWISE_AUTHOR } from "./pdf-annotations";
import type { LoadedDocument, PdfRect, TextItemRect } from "./types";

/**
 * The "PDF with evidence" export, opened again (v32).
 *
 * The export writes the reader's marks and the record's located findings into a
 * copy as highlights and boxes, each tagged `pagewise-` (`annotate.rs`). Opened
 * again — by the reader, or by a colleague they sent it to — those used to be
 * dead paint: pdf.js drew them, and nothing could click, search or ask about
 * them, because the copy's content differs and no record follows it. Here they
 * come back as marks, with what was written on them as their note: clickable,
 * searchable, and read by the assistant like any mark.
 *
 * Only into a document with no work of its own, so an export is restored once
 * and never doubled over marks or findings already made on it. Both halves —
 * the stored marks and the scanned annotations — arrive asynchronously, so this
 * runs after each and acts when both are in.
 */
const restored = new Set<string>();
/** A scan that finished before its document was committed (a switch still staging it): kept for the commit. */
const staged = new Map<string, { stamp: string | undefined; evidence: NonNullable<LoadedDocument["evidence"]> }>();

export function stageEvidence(path: string, stamp: string | undefined, evidence: NonNullable<LoadedDocument["evidence"]>): void {
  if (evidence.length > 0) staged.set(path, { stamp, evidence });
}

export async function restoreEvidence(path: string): Promise<number> {
  const doc = docCache.get(path);
  const pending = staged.get(path);
  const notes = doc?.evidence ?? (pending && pending.stamp === doc?.stamp ? pending.evidence : undefined);
  // Both halves of the reader's work must be in before "no work of its own" means anything (Codex on #208).
  if (!doc || !notes || notes.length === 0 || !marksLoaded(path) || !findingsLoaded(path)) return 0;
  const key = `${path}\u0000${doc.stamp ?? ""}`;
  // This copy, at this path: another file with the same bytes keeps a record of its own (Codex on #208).
  const history = doc.identity ? `${doc.identity}\u0000${path}` : null;
  // Restored before (the reader may since have deleted every mark), or the record holds this document's work:
  // the record, not the export's baked paint, is what is shown. Checked on every open, before the per-session
  // fast path, because each open is a fresh PDF whose annotation storage paints everything again (Codex on #208).
  const before = history ? await evidenceRestored(history).catch(() => false) : false;
  if (before || getMarks(path).length > 0 || getFindings(path).length > 0) {
    void hideBakedAnnotations(path, notes.map((n) => n.id)).catch(() => {});
    return 0;
  }
  if (restored.has(key)) return 0;
  restored.add(key);

  const inputs: NewMark[] = [];
  for (const note of notes) {
    const geometry = await getPageGeometry(path, note.page).catch(() => null);
    // All or nothing: a page that cannot be placed leaves the whole restore for the next open (Codex on #208).
    if (!geometry) {
      restored.delete(key);
      return 0;
    }
    const [left, , , top] = geometry.view;
    // Annotations are absolute and bottom-left; marks are offsets from the visible box, top-left.
    const toView = (r: PdfRect): PdfRect => ({ x: r.x - left, y: top - (r.y + r.height), width: r.width, height: r.height });
    const rects = (note.rects && note.rects.length > 0 ? note.rects : [note.rect]).map(toView);
    let covered = note.quoted;
    if (!covered) {
      const runs = await pageRuns(path, note.page).catch(() => null);
      // A read that failed is not a page without words: leave the whole restore for the next open (Codex on #208).
      if (!runs || runs.reason === "failed") {
        restored.delete(key);
        return 0;
      }
      covered = coveredText(runs.items, note.rects?.length ? note.rects : [note.rect]);
    }
    // Signed "PageWise" alone, it is the assistant's; the reader's carry their name before it (`export-annotated.ts`).
    const assistant = note.author === PAGEWISE_AUTHOR;
    const color = assistant ? undefined : markColorOf(note.color);
    inputs.push({
      page: note.page,
      rects,
      text: covered,
      note: note.contents,
      stamp: doc.stamp ?? "",
      ...(note.subtype === "Square" ? { kind: "region" as const } : {}),
      ...(assistant ? { origin: "assistant" as const } : {}),
      ...(color && color !== "yellow" ? { color } : {}),
    });
  }
  // The document may have changed while geometry was read.
  if (docCache.get(path)?.stamp !== doc.stamp || getMarks(path).length > 0 || getFindings(path).length > 0) return 0;
  const n = importMarks(path, inputs);
  if (n > 0) {
    staged.delete(path);
    if (history) await noteEvidenceRestored(history, path).catch(() => false);
    // The restored marks are what the reader sees and edits: the export's baked copies are not painted under them.
    void hideBakedAnnotations(path, notes.map((a) => a.id)).catch(() => {});
  }
  return n;
}

/**
 * The words a highlight covers, read back from the page (Codex on #208): the export writes the note, not
 * the quotation, so a restored mark would otherwise carry no text. Each run on the same line as a
 * rectangle gives the share of its characters the rectangle spans. Absolute, bottom-left coordinates.
 */
export function coveredText(items: readonly TextItemRect[], rects: readonly PdfRect[]): string {
  const parts: string[] = [];
  for (const r of rects) {
    const line = items
      .filter((it) => {
        const overlapY = Math.min(it.rect.y + it.rect.height, r.y + r.height) - Math.max(it.rect.y, r.y);
        return overlapY >= Math.min(it.rect.height, r.height) * 0.5;
      })
      // Reading order: line by line from the top (bottom-left coordinates), then left to right (Codex on #208).
      .sort((a, b) => {
        const [ca, cb] = [a.rect.y + a.rect.height / 2, b.rect.y + b.rect.height / 2];
        return Math.abs(ca - cb) > Math.min(a.rect.height, b.rect.height) / 2 ? cb - ca : a.rect.x - b.rect.x;
      })
      .map((it) => {
        const from = Math.max(it.rect.x, r.x);
        const to = Math.min(it.rect.x + it.rect.width, r.x + r.width);
        if (to <= from || it.rect.width <= 0) return "";
        const chars = [...it.text];
        const a = Math.round(((from - it.rect.x) / it.rect.width) * chars.length);
        const b = Math.round(((to - it.rect.x) / it.rect.width) * chars.length);
        return chars.slice(a, b).join("").trim();
      })
      .filter(Boolean);
    const joined = joinRuns(line);
    if (joined) parts.push(joined);
  }
  return joinRuns(parts).replace(/\s+/g, " ").trim();
}

/** Han, kana, and the full-width punctuation and forms that set solid with them. */
const SOLID = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;

/**
 * Runs joined as the page sets them (v34): a space between words, none between
 * two Chinese or Japanese characters, or beside full-width punctuation. OCR of
 * a Chinese page gives one run per character, and joining every run with a
 * space turned "合同金额" into "合 同 金 额" — a quotation no page contains.
 */
export function joinRuns(runs: readonly string[]): string {
  const FULL_WIDTH = /[\u3000-\u303f\uff00-\uffef]/u;
  let out = "";
  let last = "";
  for (const run of runs) {
    const chars = [...run];
    if (chars.length === 0) continue;
    const first = chars[0]!;
    const solid = (SOLID.test(last) && SOLID.test(first)) || FULL_WIDTH.test(last) || FULL_WIDTH.test(first);
    if (out && !solid) out += " ";
    out += run;
    last = chars[chars.length - 1]!;
  }
  return out;
}

/** Test seam. */
export function __resetEvidenceRoundtripForTests(): void {
  restored.clear();
  staged.clear();
}
