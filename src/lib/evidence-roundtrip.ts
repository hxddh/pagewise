import { loadLocaleCatalog } from "../i18n";
import { docCache } from "./doc-cache";
import { markColorOf } from "./evidence-colors";
import { findingsComplete, getFindings, subscribeFindings } from "./finding-store";
import { loadPageRuns as pageRuns } from "./finding-anchor-cache";
import { confirmMarks, evidenceRestored, getMarks, importMarks, marksComplete, noteEvidenceRestored, subscribeMarks, type NewMark } from "./mark-store";
import { getPageGeometry, hideBakedAnnotations } from "./pdf";
import { PAGEWISE_AUTHOR, PAGEWISE_MAX_CONTENTS } from "./pdf-annotations";
import type { Finding } from "./finding-store";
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
 * Beside whatever the document already holds (52.0). Until then a single mark
 * of the reader's own kept all of a colleague's out: they were hidden, never
 * shown, and the next export left them behind. What the record already has — the
 * same note over the same words — is recognised and not doubled. Once per copy:
 * after that the record is what is shown, a mark deleted from it included.
 *
 * Both halves — the stored marks and the scanned annotations — arrive
 * asynchronously, so this runs after each and acts when both are in.
 */
const done = new Set<string>();
const running = new Map<string, Promise<number>>();
/** A scan that finished before its document was committed (a switch still staging it): kept for the commit. */
const staged = new Map<string, { stamp: string | undefined; evidence: NonNullable<LoadedDocument["evidence"]>; complete: boolean }>();

export function stageEvidence(path: string, stamp: string | undefined, evidence: NonNullable<LoadedDocument["evidence"]>, complete = true): void {
  if (evidence.length > 0 || complete) staged.set(path, { stamp, evidence, complete });
}

const copyKey = (doc: LoadedDocument) => `${doc.path}\u0000${doc.stamp ?? ""}`;
/** This copy, at this path: another file with the same bytes keeps a record of its own (Codex on #208). */
const historyKey = (doc: LoadedDocument) => (doc.identity ? `${doc.identity}\u0000${doc.path}` : null);

function evidenceOf(doc: LoadedDocument) {
  const pending = staged.get(doc.path);
  const held = pending && pending.stamp === doc.stamp ? pending : undefined;
  return { notes: doc.evidence ?? held?.evidence ?? [], complete: Boolean(doc.evidenceComplete || held?.complete) };
}

async function restoredBefore(doc: LoadedDocument): Promise<boolean> {
  const history = historyKey(doc);
  return done.has(copyKey(doc)) || (history !== null && (await evidenceRestored(history).catch(() => false)));
}

/** Whether the record holds all an earlier export wrote on this copy, so that a new export may replace it. */
export async function evidenceSettled(path: string): Promise<boolean> {
  const doc = docCache.get(path);
  if (!doc) return false;
  const { notes, complete } = evidenceOf(doc);
  return (complete && notes.length === 0) || restoredBefore(doc);
}

export function restoreEvidence(path: string): Promise<number> {
  const now = running.get(path);
  if (now) return now;
  const run = restore(path).finally(() => running.delete(path));
  running.set(path, run);
  return run;
}

const recordComplete = (path: string) => marksComplete(path) && findingsComplete(path);
const waiting = new Map<string, () => void>();

/** Restore once the record is read: a store that could not be read at opening is read again later (Codex on #268). */
function restoreWhenRead(path: string): void {
  if (waiting.has(path)) return;
  const check = (changed: string) => {
    if (changed !== path || !recordComplete(path)) return;
    waiting.get(path)?.();
    waiting.delete(path);
    void Promise.resolve(running.get(path)).then(() => restoreEvidence(path));
  };
  const stops = [subscribeMarks(check), subscribeFindings(check)];
  waiting.set(path, () => stops.forEach((stop) => stop()));
}

const area = (r: PdfRect) => r.width * r.height;
const shared = (a: PdfRect, b: PdfRect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
/** The same words: each first line and each last line lie on one another. */
function sameSpot(a: readonly PdfRect[], b: readonly PdfRect[]): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  return [0, a.length - 1].every((i) => shared(a[i]!, b[i]!) >= 0.7 * Math.max(area(a[i]!), area(b[i]!)));
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Whether an annotation is a finding the record holds: all of what the export writes for it, in either language, over
 * the words it is about. One that only began like a claim was dropped, a colleague's remark after it included (Codex on
 * #266); in doubt it is kept, as a mark too many is seen and a lost one is not.
 */
async function findingTest(path: string, findings: readonly Finding[]) {
  const catalogs = await Promise.all([loadLocaleCatalog("en"), loadLocaleCatalog("zh-CN")]);
  const checked = (page: number) => catalogs.flatMap(({ annotations: a }) => [a.confirmed, a.foundOnPage.replace("{{page}}", String(page))]);
  const [{ resolvePlacement }, { quotedParts }] = await Promise.all([import("./finding-anchors"), import("./quote-rect")]);
  return async (note: { page: number; contents: string; rects: readonly PdfRect[] }): Promise<boolean> => {
    const said = oneLine(note.contents);
    for (const f of findings) {
      if (!checked(note.page).some((how) => oneLine(`${f.claim}\n\n${how}`.slice(0, PAGEWISE_MAX_CONTENTS)) === said)) continue;
      const placed = await resolvePlacement(path, f).catch(() => null);
      if (!placed || !("anchor" in placed)) continue;
      const { page, rects, secondPage } = placed.anchor;
      for (const at of [{ page, rects }, ...(secondPage ? [secondPage] : [])]) {
        if (at.page !== note.page) continue;
        // Over its words, by estimate in a copy made before 60.0, and over their whole lines, each once, in one before 55.0.
        const lines = at.rects.filter((r, i) => i === 0 || r.x !== at.rects[i - 1]!.x || r.y !== at.rects[i - 1]!.y);
        const written = [lines, ...(await Promise.all([true, false].map((measured) => quotedParts(path, at.page, at.rects, measured))))];
        if (written.some((rects) => sameSpot(rects, note.rects))) return true;
      }
    }
    return false;
  };
}

async function restore(path: string): Promise<number> {
  const doc = docCache.get(path);
  if (!doc) return 0;
  const { notes } = evidenceOf(doc);
  // Both halves of the reader's work must be in before it can be told what is missing from it (Codex on #208).
  if (notes.length === 0) return 0;
  if (!recordComplete(path)) {
    restoreWhenRead(path);
    return 0;
  }
  // Restored before, and the reader may since have deleted some or all: the record, not the export's baked
  // paint, is what is shown. Each open is a fresh PDF whose annotation storage paints everything again (Codex on #208).
  if (await restoredBefore(doc)) {
    void hideBakedAnnotations(path, notes.map((n) => n.id)).catch(() => {});
    return 0;
  }
  const history = historyKey(doc);

  const inputs: NewMark[] = [];
  const isFinding = await findingTest(path, getFindings(path));
  for (const note of notes) {
    const geometry = await getPageGeometry(path, note.page).catch(() => null);
    // All or nothing: a page that cannot be placed leaves the whole restore for the next open (Codex on #208).
    if (!geometry) return 0;
    const [left, , , top] = geometry.view;
    // Annotations are absolute and bottom-left; marks are offsets from the visible box, top-left.
    const toView = (r: PdfRect): PdfRect => ({ x: r.x - left, y: top - (r.y + r.height), width: r.width, height: r.height });
    const rects = (note.rects && note.rects.length > 0 ? note.rects : [note.rect]).map(toView);
    if (await isFinding({ page: note.page, contents: note.contents, rects: note.rects?.length ? note.rects : [note.rect] })) continue;
    let covered = note.quoted;
    if (!covered) {
      const runs = await pageRuns(path, note.page).catch(() => null);
      // A read that failed is not a page without words: leave the whole restore for the next open (Codex on #208).
      if (!runs || runs.reason === "failed") return 0;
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
  const { joinedLines } = await import("./quote-rect");
  // The document may have changed while geometry was read.
  if (docCache.get(path)?.stamp !== doc.stamp) return 0;
  // What the record has already: my own marks, in a copy that went out and came back.
  const mine = getMarks(path);
  const known = new Set<string>();
  const missing = inputs.filter((m) => {
    const note = (m.note ?? "").trim();
    const twin = mine.find((x) => !known.has(x.id) && x.page === m.page && x.note.trim() === note && sameSpot(joinedLines(x.rects), joinedLines(m.rects)));
    if (twin) known.add(twin.id);
    return !twin;
  });
  const n = importMarks(path, missing);
  // More than the record can hold: none is taken in, and the export's own stay on the page and in the next copy.
  if (n < missing.length) return 0;
  confirmMarks(path, known, doc.stamp ?? "");
  done.add(copyKey(doc));
  if (history) await noteEvidenceRestored(history, path).catch(() => false);
  // The restored marks are what the reader sees and edits: the export's baked copies are not painted under them.
  void hideBakedAnnotations(path, notes.map((a) => a.id)).catch(() => {});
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
  done.clear();
  running.clear();
  staged.clear();
  for (const stop of waiting.values()) stop();
  waiting.clear();
}
