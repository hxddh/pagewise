/**
 * What goes in the page's outer margin, and in what order.
 *
 * The margin is where a mark, a conclusion and the answer that talked about the
 * page all become visible at once — the three inks the app already draws on the
 * paper (yellow, violet) plus the accent for a turn that cited it. 19.0 moved
 * marks out of the sidebar and into this margin; 20.0 turned it into the
 * margin column: while the panel is closed the entries carry their words, so a
 * short answer and its sentence states sit beside the page they are about and
 * the panel does not have to open for the common case.
 *
 * TWO READINGS OF THE SAME MARGIN. With the panel open the margin is dots —
 * one per mark, finding and citing answer — because the reader has already
 * bought those entries in the panel; with it closed the margin is the column.
 * Both read the same sources; `gutterEntries` is the dots' list and
 * `columnEntries` the column's.
 *
 * WHO STAYS IN THE COLUMN, WHO GOES TO THE RECORD. The column holds, per page,
 * up to `MAX_MARGIN_ENTRIES` of each kind: the sentences of answers that cite
 * the page (each with its state), the findings placed on it, the reader's own
 * marks. Everything past those caps, and everything struck or superseded, is
 * the record panel's — it is the ledger, and the margin is the page. The whole
 * answer is never the column's: a sentence is the unit of a check (20.0) and
 * of the margin, and the full prose stays in the panel, one click away.
 *
 * Read synchronously from the stores, like the two layers: the caller bumps a
 * `revision` when the document's record changes and this re-reads. No geometry
 * is computed here — where an entry sits is the scroller's business
 * (`page-layout.ts`) and the column's rule (`columnTops`).
 */
import { getMarks, type Mark } from "../../lib/mark-store";
import {
  findingsOnPage,
  getFindings,
  isSuperseded,
  type Finding,
} from "../../lib/finding-store";
import type { AnswerNote, PageCitation } from "../../lib/page-citations";
import { plainWords } from "../../lib/plain-formula";
import type { Citation } from "../../lib/citations";
import type { SentenceReason, SentenceState } from "../../lib/answer-sentences";

export type GutterKind = "mark" | "finding" | "answer";

export interface GutterEntry {
  kind: GutterKind;
  /** The mark, finding or message this entry stands for. */
  id: string;
  /** The short note a hover shows. */
  note: string;
  /** Marks: true when `note` is the reader's own words, false for highlighted
   *  text — the same distinction `MarkLayer` makes for the on-page mark. */
  fromNote?: boolean;
  /** 1-based page the entry belongs to. */
  page: number;
  /** The words the column draws (20.0): a mark's text or note, a finding's
   *  claim, the sentence of an answer that cited this page. */
  text: string;
  /** Marks: the version of the file its place is from (55.0). */
  stamp?: string;
  /** Answers: the state of the sentence, in the five of `answer-sentences.ts`. */
  state?: SentenceState;
  /** Answers: what put the sentence in its state — the worst marker's reason. */
  reason?: SentenceReason;
  /** Answers: for a `mismatch`, the numbers the passage does not state. */
  unstated?: string[];
  /** Answers: the clause the state is about, which the card shows instead of the sentence's start (53.0). */
  clause?: string;
  /** Marks: the assistant made it, so it wears its ink, not the reader's (58.0). */
  assistant?: boolean;
  /** Answers: the markers behind the sentence, for the title and the anchor. */
  citations?: Citation[];
}

/**
 * Most entries of one kind the margin draws for one page — as dots while the
 * panel is open, as cards while it is closed.
 *
 * Past this the strip runs down the margin faster than the eye can use it, and
 * the list that holds everything is the record panel's. The same argument
 * `FindingLayer` makes for its margin tabs.
 */
export const MAX_MARGIN_ENTRIES = 12;

/**
 * The smallest distance two cards in the column may sit apart, as a fraction
 * of the page's height (20.0).
 *
 * Every entry belongs beside the passage it is about; two about the same
 * paragraph would be drawn on top of each other. On a page of ~1,250px that is a
 * whole card; on a shorter one a card takes more of the page (53.0).
 */
export const COLUMN_MIN_STEP = 0.06;

/** A card's height with `lines` lines of its passage, and its state under them, in pixels. */
const cardPx = (lines: number) => 22 + 18 * lines;

/** How many lines of its passage each card shows: three, or fewer where a short page is crowded (53.0). */
export function cardLines(count: number, pageHeight: number): number {
  return [3, 2].find((lines) => count * cardPx(lines) <= pageHeight) ?? 1;
}

/**
 * Lowest top edge a margin card may sit at, as a fraction of the page's height,
 * so a three-line card near the foot of the page stays inside `.page-gutter-column`
 * instead of clipping at the bottom edge.
 */
export const COLUMN_MAX_TOP = 0.9;

/**
 * Where each column entry sits, as a fraction of the page's height.
 *
 * Entries keep the anchor they came with — the passage's own place on the page
 * — unless that would draw them over the entry before them, in which case they
 * are pushed just below it. If pushing near the foot of the page would send a
 * card past `COLUMN_MAX_TOP`, an upward pass pulls the bottom group up just
 * enough to keep every card inside the page's height.
 */
export function columnTops(tops: ReadonlyArray<number | undefined>, pageHeight = Infinity): number[] {
  if (tops.length === 0) return [];
  const card = Math.min(COLUMN_MAX_TOP, cardPx(cardLines(tops.length, pageHeight)) / pageHeight);
  const lowest = Math.min(COLUMN_MAX_TOP, 1 - card);
  const step = Math.min(Math.max(COLUMN_MIN_STEP, card), lowest / Math.max(1, tops.length - 1));
  const order = tops
    .map((top, i) => ({ i, top: top ?? 0 }))
    .sort((a, b) => a.top - b.top || a.i - b.i);
  const out = new Array<number>(tops.length).fill(0);
  let floor = 0;
  for (const { i, top } of order) {
    const placed = Math.max(top, floor);
    out[i] = placed;
    floor = placed + step;
  }
  let ceiling = lowest;
  for (let k = order.length - 1; k >= 0; k -= 1) {
    const { i } = order[k]!;
    if (out[i]! > ceiling) {
      out[i] = Math.max(0, ceiling);
    }
    ceiling = out[i]! - step;
  }
  return out;
}

/** A dot's button is this high, and as wide as the margin: what a pointer can hit (58.0). */
export const DOT_SIZE = 20;

/**
 * The dots' places (58.0): each level with the line it is about, by the middle of that line, in pixels from the
 * page's top. Lines nearer than a button is high share the first one's place, so no two buttons overlap and none is
 * pushed away from its line. What has no line, an answer about the page as a whole, is at the page's top.
 */
export function dotPlaces(middles: ReadonlyArray<number | undefined>, pageHeight: number): { at: number; of: number[] }[] {
  const places: { at: number; of: number[] }[] = [];
  const order = middles.map((m, i) => ({ i, at: Math.min(Math.max((m ?? 0) * pageHeight, DOT_SIZE / 2), pageHeight - DOT_SIZE / 2) }));
  for (const { i, at } of order.sort((a, b) => a.at - b.at || a.i - b.i)) {
    const last = places[places.length - 1];
    if (last && at - last.at < DOT_SIZE) last.of.push(i);
    else places.push({ at, of: [i] });
  }
  return places;
}

/**
 * How much of a passage a column card shows before it is cut, in characters
 * (20.0).
 *
 * The card holds three lines at the column's fixed width — about this many
 * characters of Latin text at the card's type size. The excerpt is cut at a
 * word boundary so the card never ends mid-word; the ellipsis says the passage
 * goes on. The stylesheet's line clamp is the backstop for text that wraps
 * past this (CJK has no word boundaries to cut at).
 */
export const MAX_CARD_EXCERPT = 64;

/** The passage as a card shows it: cut at a word boundary, with an ellipsis. */
export function cardExcerpt(text: string): string {
  if (text.length <= MAX_CARD_EXCERPT) return text;
  const cut = text.slice(0, MAX_CARD_EXCERPT);
  const at = cut.lastIndexOf(" ");
  const body = (at > 0 ? cut.slice(0, at) : cut).replace(/\s+$/, "");
  return `${body}…`;
}

/** Marks on this page, as margin entries — the reader's own ink. */
function markEntries(path: string, page: number): GutterEntry[] {
  const marks: Mark[] = getMarks(path).filter((m) => m.page === page);
  return marks.slice(0, MAX_MARGIN_ENTRIES).map((mark) => ({
    kind: "mark" as const,
    id: mark.id,
    note: mark.note || mark.text,
    fromNote: !!mark.note,
    page,
    text: mark.note || mark.text,
    stamp: mark.stamp,
    ...(mark.origin === "assistant" ? { assistant: true } : {}),
  }));
}

/** Findings on this page that still stand, as margin entries. */
function findingEntries(path: string, page: number): GutterEntry[] {
  const all = getFindings(path);
  const findings: Finding[] = findingsOnPage(path, page).filter(
    // Struck by the reader, or replaced by a later claim: both stay in the
    // record, where the history is the point; neither is drawn as though it
    // still stood. The same rule the finding layer applies to the page.
    (f) => !f.struck && !isSuperseded(all, f.id),
  );
  return findings.slice(0, MAX_MARGIN_ENTRIES).map((finding) => ({
    kind: "finding" as const,
    id: finding.id,
    note: plainWords(finding.claim),
    page,
    text: plainWords(finding.claim),
  }));
}

/**
 * What the margin's dots for one page stand for: marks first, then findings, then answers —
 * the reader's own ink, the assistant's conclusions, the conversation. Where each is drawn is `dotPlaces`.
 */
export function gutterEntries(
  path: string,
  page: number,
  citations?: Map<number, PageCitation[]> | null,
): GutterEntry[] {
  const out: GutterEntry[] = [...markEntries(path, page), ...findingEntries(path, page)];

  const cited = citations?.get(page) ?? [];
  for (const citation of cited.slice(0, MAX_MARGIN_ENTRIES)) {
    out.push({
      kind: "answer",
      id: citation.messageId,
      note: citation.quote ?? "",
      page,
      text: citation.quote ?? "",
      // Where its words are is looked up like a card's (58.0).
      ...(citation.quote ? { citations: [{ pages: [page], quote: citation.quote, raw: "", index: 0 }] } : {}),
    });
  }

  return out;
}

/**
 * The margin column's entries for one page (20.0): the same marks and
 * findings, and — in place of one entry per citing answer — one per *sentence*
 * of an answer that cites this page, carrying the state of its evidence.
 *
 * A sentence is the unit the checks produce and the unit a reader reads; an
 * answer with three sentences about this page is three entries, each of which
 * can be verified, doubted or unchecked on its own.
 */
export function columnEntries(
  path: string,
  page: number,
  notes?: Map<number, AnswerNote[]> | null,
): GutterEntry[] {
  const out: GutterEntry[] = [...markEntries(path, page), ...findingEntries(path, page)];
  const pageNotes = (notes?.get(page) ?? []).slice(0, MAX_MARGIN_ENTRIES);
  for (const note of pageNotes) {
    out.push({
      kind: "answer",
      id: note.messageId,
      note: plainWords(note.text),
      page,
      text: plainWords(note.text),
      state: note.state,
      reason: note.reason,
      ...(note.unstated ? { unstated: note.unstated } : {}),
      ...(note.clause ? { clause: plainWords(note.clause) } : {}),
      citations: note.citations,
    });
  }
  return out;
}
