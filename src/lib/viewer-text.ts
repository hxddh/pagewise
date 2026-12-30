/**
 * The words of a page the extractor cannot read and pdf.js can (58.0).
 *
 * A Chinese, Japanese or Korean font may name its CMap (`/GBK-EUC-H`) and say
 * nothing of what its codes stand for: that is in tables Adobe publishes. pdf.js
 * has them, so the page is drawn and selected right, and the extractor has not,
 * so its text was U+FFFD: nothing was found by search, and Copy, the assistant
 * and the export had only that. `inspect.rs` names such pages (`viewer_text`).
 *
 * This is the one place that reads them. `pageTextItems` takes a page's runs
 * from here, for highlights, citations and links; its text goes into `docCache`
 * once, for everything else. Where pdf.js has no words either, both stay empty
 * and the page is recognised from its picture, as a scan is.
 */
import type { TextContent, TextItem } from "pdfjs-dist/types/src/display/api";
import { docCache } from "./doc-cache";
import { regionToPdf } from "./ocr/ocr-region";
import { inReadingOrder, joinWords, type LaidWord } from "./ocr/ocr-result";
import { MIN_INDEX_CHARS } from "./page-text-merge";
import { getPageGeometry, getPdfDocument } from "./pdf";
import { subRectForSlice } from "./quote-rect";
import type { PdfRect, TextItemRect } from "./types";

export interface ViewerText {
  /** PDF points, bottom-left origin, in reading order: what `page_text_items_cmd` answers for other pages. */
  items: TextItemRect[];
  text: string;
}

/** What is no letter anyone wrote: a code the font's tables do not have either. */
const UNREAD = /[\uFFFD\p{Cc}\p{Co}\p{Cn}]/gu;
/** More of them than this, and the words are not to be relied on (as `GARBLED_MIN_SHARE` in `inspect.rs`). */
const MAX_UNREAD_SHARE = 0.05;
/** The upright forms of marks set in a vertical line, which pdf.js answers with: `︒` for `。`. */
const VERTICAL_MARKS = "︐︑︒︓︔︕︖";
const MARKS = "，、。：；！？";

const written = (text: string) => text.replace(/[︐-︖]/g, (c) => MARKS[VERTICAL_MARKS.indexOf(c)]!).normalize("NFC");

/** A run's box in the page's own space, and turned so that its line runs to the right and the next is below. */
function boxes(item: TextItem, vertical: boolean): { rect: PdfRect; upright: PdfRect; turn: number } {
  const [a, b, c, d, x, y] = item.transform as [number, number, number, number, number, number];
  const along = Math.hypot(a, b) || 1;
  const size = Math.hypot(c, d) || along;
  const [dx, dy] = [a / along, b / along];
  const [ux, uy] = c || d ? [c / size, d / size] : [-dy, dx];
  // Its corners: a horizontal run stands on its origin, a vertical one hangs from it, half to each side.
  const [from, to, low, high] = vertical ? [-size / 2, size / 2, -item.height, 0] : [0, item.width, 0, size];
  const corners = [
    [from, low],
    [to, low],
    [to, high],
    [from, high],
  ].map(([s, t]) => [x + s! * dx + t! * ux, y + s! * dy + t! * uy] as const);
  const box = (points: ReadonlyArray<readonly [number, number]>): PdfRect => {
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    const [left, bottom] = [Math.min(...xs), Math.min(...ys)];
    return { x: left, y: bottom, width: Math.max(...xs) - left, height: Math.max(...ys) - bottom };
  };
  // Quarter turns: which way the line runs, a vertical one downwards.
  const [rx, ry] = vertical ? [-ux, -uy] : [dx, dy];
  const turn = ((Math.round(Math.atan2(ry, rx) / (Math.PI / 2)) % 4) + 4) % 4;
  const turned = corners.map(([px, py]) => [[px, py], [py, -px], [-px, -py], [-py, px]][turn] as [number, number]);
  return { rect: box(corners), upright: box(turned), turn };
}

/** A page's text content as runs and text; null when it is not words. */
export function wordsOf(content: TextContent): ViewerText | null {
  const runs: Array<LaidWord & { turn: number; space: boolean }> = [];
  let [chars, unread, space] = [0, 0, true];
  for (const item of content.items) {
    if (!("str" in item)) continue;
    const text = written(item.str).trim();
    if (text) {
      chars += text.replace(/\s/g, "").length;
      unread += text.match(UNREAD)?.length ?? 0;
      const { rect, upright, turn } = boxes(item, content.styles[item.fontName]?.vertical === true);
      const kept = text.replace(UNREAD, "").trim();
      if (kept && rect.width > 0 && rect.height > 0) {
        runs.push({ text: kept, rect: upright, out: { text: kept, rect }, turned: turn !== 0, turn, space: space || /^\s/.test(item.str) });
      }
    }
    space = item.hasEOL || (text ? /\s$/.test(item.str) : space || item.str !== "");
  }
  if (runs.length === 0 || unread > chars * MAX_UNREAD_SHARE) return null;

  const lines: Array<{ words: LaidWord[]; paraId: number }> = [];
  let last: (typeof runs)[number] | null = null;
  for (const run of runs) {
    const high = last ? Math.max(last.rect.height, run.rect.height) : 0;
    const gap = last ? run.rect.x - (last.rect.x + last.rect.width) : 0;
    const level = last ? Math.abs(run.rect.y + run.rect.height / 2 - last.rect.y - last.rect.height / 2) : 0;
    if (last && run.turn === last.turn && level < high * 0.5 && gap > -high) {
      run.glued = !run.space && gap < high * 0.2;
      lines[lines.length - 1]!.words.push(run);
    } else {
      lines.push({ words: [run], paraId: lines.length });
    }
    last = run;
  }
  return inReadingOrder(lines, true);
}

/** What pdf.js reads on a page, or null: it reads nothing there, or nothing that is words. */
export async function viewerText(path: string, page: number): Promise<ViewerText | null> {
  const doc = await getPdfDocument(path);
  return wordsOf(await (await doc.getPage(page)).getTextContent());
}

/** The words of such a page inside a box drawn on it, which arrives as `extractRegion` takes it: from the top left. */
export async function viewerRegion(path: string, page: number, region: PdfRect): Promise<string> {
  const [read, geometry] = await Promise.all([viewerText(path, page), getPageGeometry(path, page)]);
  const box = regionToPdf(region, geometry.view);
  const inside = ({ x, y, width, height }: PdfRect) => {
    const [cx, cy] = [x + width / 2 - box.x, y + height / 2 - box.y];
    return cx >= 0 && cx <= box.width && cy >= 0 && cy <= box.height;
  };
  return (read?.items ?? [])
    .map(({ text, rect }) => [...text].reduce(([out, at], ch) => {
      const next = at + ch.length;
      return [inside(subRectForSlice(rect, at, next, text, geometry)) ? out + ch : out, next] as [string, number];
    }, ["", 0] as [string, number])[0].trim())
    .filter(Boolean)
    .reduce(joinWords, "");
}

const isViewerPage = (path: string, page: number) => docCache.get(path)?.viewerTextPages?.includes(page) === true;

/** Read one such page now, for someone who waits for it. False when it is not one, or has too few words to go by: a stamp on a scan leaves its body to be recognised. */
export async function readViewerPage(path: string, page: number): Promise<boolean> {
  if (!isViewerPage(path, page)) return false;
  const stamp = docCache.get(path)?.stamp;
  const read = await viewerText(path, page).catch(() => null);
  if (!read || docCache.get(path)?.stamp !== stamp) return false;
  docCache.upsertPageText(path, page, read.text);
  return read.text.trim().length >= MIN_INDEX_CHARS;
}

/** Pages read since the last notice go into the document together, this often. */
const NOTICE_MS = 250;

const readings = new Map<string, Promise<void>>();

/** All of the document's such pages, one after another behind whatever the reader is looking at. Resolves when done. */
export function readViewerText(path: string): Promise<void> {
  const doc = docCache.get(path);
  const waiting = doc?.viewerTextPages ?? [];
  if (!doc || waiting.length === 0) return Promise.resolve();
  const stamp = doc.stamp;
  const live = () => docCache.get(path)?.stamp === stamp;
  const read = async () => {
    let landed: Array<{ page: number; text: string }> = [];
    let since = performance.now();
    const land = () => {
      if (landed.length > 0 && live()) docCache.upsertPageTexts(path, landed);
      landed = [];
      since = performance.now();
    };
    for (const page of waiting) {
      if (!live()) return;
      const words = await viewerText(path, page).catch(() => null);
      if (words) landed.push({ page, text: words.text });
      if (performance.now() - since > NOTICE_MS) land();
    }
    land();
  };
  const reading = read().finally(() => {
    if (readings.get(path) === reading) readings.delete(path);
  });
  readings.set(path, reading);
  return reading;
}

/** The reading of `readViewerText` that is under way, if one is. */
export function viewerTextReading(path: string): Promise<void> | undefined {
  return readings.get(path);
}
