import { lettersBox } from "../../lib/letter-places";
import type { AskSelection, PageSelectionSlice } from "./useAskSelection";

/** A word written with spaces around it, or a number with its points and commas. Chinese has no word to complete. */
const WORD = /(?:\d+(?:[.,]\d+)+|[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}\p{N}])+(?:['’][\p{Script=Latin}\p{M}]+)*/gu;

/** How far the word cut at `at` goes to each side; nothing when `at` is between words. */
export function cutWord(text: string, at: number): { before: number; after: number } {
  for (const m of text.matchAll(WORD)) {
    const end = m.index + m[0].length;
    if (m.index < at && at < end) return { before: at - m.index, after: end - at };
  }
  return { before: 0, after: 0 };
}

const solid = (text: string) => text.replace(/\s+/g, "");

type Box = AskSelection["rects"][number];

/** The letters of a node from `from` to `to`, and where they are. */
function letters(node: Node, from: number, to: number): { text: string; box: Box } | null {
  if (from >= to) return null;
  const r = document.createRange();
  r.setStart(node, from);
  r.setEnd(node, to);
  return { text: r.toString(), box: lettersBox(r) ?? r.getBoundingClientRect() };
}

/** One line's box with the letters beside it. */
function joined(a: Box, b: Box): Box {
  const [left, top] = [Math.min(a.left, b.left), Math.min(a.top, b.top)];
  return { left, top, width: Math.max(a.left + a.width, b.left + b.width) - left, height: Math.max(a.top + a.height, b.top + b.height) - top };
}

/**
 * The selection as it is kept (56.0): with the rest of a word that the drag began or ended in the middle of. A mark
 * said "ayment is due wit" for good. Only what is kept: what is copied is what was selected. `live` is the window's
 * selection; when it is no longer the one `sel` was taken from, `sel` stays as it is.
 */
export function wholeWords(sel: AskSelection, live: Selection | null): AskSelection {
  if (!live?.rangeCount || solid(live.toString()) !== solid(sel.text)) return sel;
  const range = live.getRangeAt(0);
  const { startContainer: a, startOffset, endContainer: b, endOffset } = range;
  const text = (n: Node) => (n.nodeType === Node.TEXT_NODE ? (n.nodeValue ?? "") : "");
  const head = letters(a, startOffset - cutWord(text(a), startOffset).before, startOffset);
  const tail = letters(b, endOffset, endOffset + cutWord(text(b), endOffset).after);
  if (!head && !tail) return sel;
  const whole = (part: string) => `${head?.text ?? ""}${part}${tail?.text ?? ""}`;
  const pages: PageSelectionSlice[] = (sel.pages ?? [{ page: sel.page, pageBox: sel.pageBox, rects: sel.rects }]).map((p) => ({ ...p, rects: [...p.rects] }));
  const [first, last] = [pages[0], pages[pages.length - 1]];
  if (!first || !last || first.rects.length === 0 || last.rects.length === 0) return sel;
  if (head) first.rects[0] = joined(first.rects[0]!, head.box);
  if (tail) last.rects[last.rects.length - 1] = joined(last.rects[last.rects.length - 1]!, tail.box);
  if (head && first.text) first.text = head.text + first.text;
  if (tail && last.text) last.text += tail.text;
  return { ...sel, text: whole(sel.text), rects: first.rects, pages };
}
