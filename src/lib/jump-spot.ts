/**
 * Where a jump lands: a page, and the place on it (51.0).
 *
 * A link, a bookmark, a heading and "see Section 7" all mean a line, not a
 * page: in a long specification most of them point below the top third, and
 * turning to the page left the reader to find it. The place is the PDF's own
 * point when it names one, else the line the heading's words are on.
 */
import { pageRuns } from "./finding-anchors";
import { joinWords } from "./ocr/ocr-result";
import { getPageGeometry, type PageGeometry } from "./pdf";
import { locateQuoteAll } from "./quote-locate";
import type { DocHeading, PdfRect, TextItemRect } from "./types";

export interface JumpSpot {
  page: number;
  /** A PDF point, bottom-left origin. */
  at?: readonly [number, number];
  /** The heading to find on the page when there is no point. */
  title?: string;
}

/** Room kept above the target line, in points: it reads as a heading, not as a cut edge. */
const HEADROOM = 6;
/** A run this far left of the point still belongs to it. */
const LEFT_SLACK = 8;

const top = (r: PdfRect) => r.y + r.height;

/** The heading's line: its words where they begin a run, before any mention inside one. */
function headingRun(items: readonly TextItemRect[], title: string): TextItemRect | undefined {
  const words = title.replace(/^#+\s*/, "").replace(/\*\*/g, "").trim();
  // A title of a word or two is too short to be looked for as a quote: the whole run must be it.
  const squash = (t: string) => t.replace(/\s+/g, "").toLowerCase();
  const whole = items.filter((it) => squash(it.text) === squash(words));
  if (whole.length > 0) return whole.sort((x, y) => y.rect.height - x.rect.height)[0];
  const found = locateQuoteAll(items, words).map((m) => m.items[0]!);
  const start = words.slice(0, 4).toLowerCase();
  const leads = found.filter((it) => it.text.trimStart().toLowerCase().startsWith(start));
  return (leads.length > 0 ? leads : found).sort((a, b) => b.rect.height - a.rect.height)[0];
}

/** The point the document names, or the line the words are on. */
async function placeOf(path: string, spot: JumpSpot): Promise<readonly [number, number] | PdfRect | null> {
  if (spot.at) return spot.at;
  if (!spot.title) return null;
  return headingRun((await pageRuns(path, spot.page)).items, spot.title)?.rect ?? null;
}

/** How far down the page, as the reader sees it turned or not, a point is, or a line's upper edge; null when off it. */
function down(geometry: PageGeometry, place: readonly [number, number] | PdfRect): number | null {
  const y =
    "width" in place
      ? Math.min(geometry.toViewportPoint(place.x, place.y)[1], geometry.toViewportPoint(place.x + place.width, top(place))[1])
      : geometry.toViewportPoint(place[0], place[1])[1];
  return Number.isFinite(y) && y <= geometry.viewportHeight ? Math.max(0, y / geometry.viewportHeight) : null;
}

/**
 * How far down page `page` each of its headings stands (55.0), for the ones that can be found: the document's own
 * point, or the line its words are on where it gives none, or gives several headings the same, as a writer does that
 * only means the page. `readText` is false for a page whose words are not read yet: asking for them would read it.
 */
export async function headingTops(path: string, page: number, headings: readonly DocHeading[], readText = true): Promise<Map<DocHeading, number>> {
  const out = new Map<DocHeading, number>();
  try {
    const geometry = await getPageGeometry(path, page);
    const vague = new Set(headings.filter((h) => !h.at || headings.some((o) => o !== h && o.at?.join() === h.at!.join())));
    const items = readText && vague.size > 0 ? (await pageRuns(path, page)).items : [];
    for (const h of headings) {
      const place = vague.has(h) ? headingRun(items, h.title)?.rect : h.at;
      const y = place ? down(geometry, place) : null;
      if (y !== null) out.set(h, y);
    }
  } catch {
    // Not found is an answer: the page begins at its first heading then.
  }
  return out;
}

/** How far down its page the view should start, 0 to 1; null when only the page is known. */
export async function spotTop(path: string, spot: JumpSpot): Promise<number | null> {
  try {
    const place = await placeOf(path, spot);
    if (!place) return null;
    const geometry = await getPageGeometry(path, spot.page);
    const y = down(geometry, place);
    return y === null ? null : Math.max(0, y - HEADROOM / geometry.viewportHeight);
  } catch {
    return null;
  }
}

export interface Passage {
  heading: string | null;
  snippet: string;
  /** What to draw of the page: a strip from the target down. */
  region: PdfRect | undefined;
}

const STRIP_HEIGHT = 170;
const SNIPPET_CHARS = 200;
const HEADING_CHARS = 90;

/** What the reader finds at a spot, for its card; null when only the page is known. */
export async function passageAt(path: string, spot: JumpSpot): Promise<Passage | null> {
  try {
    const place = await placeOf(path, spot);
    if (!place) return null;
    const [{ items }, geometry] = await Promise.all([pageRuns(path, spot.page), getPageGeometry(path, spot.page)]);
    const [x, y] = "width" in place ? [place.x, top(place)] : place;
    // The first line at or under the point, and what the page reads after it.
    let first = -1;
    items.forEach((it, i) => {
      // Over half of the line is under the point; a few writers put the point on the baseline itself.
      const under = it.rect.y + it.rect.height / 2 <= y || Math.abs(it.rect.y - y) <= 1;
      if (!under || it.rect.x + it.rect.width < x - LEFT_SLACK || !it.text.trim()) return;
      if (first < 0 || top(it.rect) > top(items[first]!.rect) + 1) first = i;
    });
    const lines = first < 0 ? [] : linesFrom(items, first);
    const head = lines[0] && lines[0].length <= HEADING_CHARS ? lines[0] : null;
    const rest = (head ? lines.slice(1) : lines).reduce(joinWords, "");
    const [x0, y0, x1, y1] = geometry.view;
    const upright = geometry.toViewportPoint(x0, y1)[1] < geometry.toViewportPoint(x0, y0)[1];
    const from = Math.min(y1, (first < 0 ? y : top(items[first]!.rect)) + HEADROOM);
    const bottom = Math.max(y0, from - STRIP_HEIGHT);
    return {
      heading: head,
      snippet: rest.length > SNIPPET_CHARS ? `${rest.slice(0, SNIPPET_CHARS - 1).trimEnd()}…` : rest,
      // A turned page's strip would run the wrong way: the whole page is drawn instead.
      region: upright ? { x: x0, y: bottom, width: x1 - x0, height: from - bottom } : undefined,
    };
  } catch {
    return null;
  }
}

/** Runs from `first` on, joined into lines, enough of them for a card. */
function linesFrom(items: readonly TextItemRect[], first: number): string[] {
  const lines: string[] = [];
  let baseline = Number.NaN;
  let chars = 0;
  for (let i = first; i < items.length && chars < SNIPPET_CHARS + HEADING_CHARS; i += 1) {
    const { text, rect } = items[i]!;
    const words = text.replace(/\s+/g, " ").trim();
    if (!words) continue;
    if (Math.abs(rect.y - baseline) <= rect.height / 2) lines[lines.length - 1] = joinWords(lines[lines.length - 1]!, words);
    else lines.push(words);
    baseline = rect.y;
    chars += words.length;
  }
  return lines;
}
