/** What is always shown of a long file name's end, before its extension: in characters, a wide one counting for two. */
const END = 12;
/** A start shorter than this is not worth the cut. */
const LEAST_START = 6;

let segmenter: Intl.Segmenter | null | undefined;
/**
 * Characters as a reader counts them: an accent, an emoji of several parts or a rare ideograph is one, and is not cut.
 * The segmenter takes 8 ms to make, on the way to the first screen: a name of plain letters or Chinese has no need of it.
 */
export function characters(text: string): string[] {
  if (/^[\x20-\x7e\u3000-\u303f\u4e00-\u9fff\uff01-\uff60]*$/.test(text)) return text.split("");
  segmenter ??= typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
  return segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text);
}
const width = (char: string) => (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u.test(char) ? 2 : 1);

/**
 * A long file name as a start that may be shortened and an end that may not (57.0): "Supply agreement 2024 final v2.pdf"
 * and "… v3.pdf" differ in what an ellipsis at the end takes away. Null when the name is short enough to stay whole.
 */
export function cutName(name: string): { start: string; end: string } | null {
  const extension = /\.[a-z0-9]{1,5}$/i.exec(name)?.[0] ?? "";
  const stem = characters(name.slice(0, name.length - extension.length));
  let at = stem.length;
  for (let used = 0; at > 0; at -= 1) {
    used += width(stem[at - 1]!);
    if (used > END) break;
  }
  // A space at the cut goes with the start, where the ellipsis takes it.
  while (at < stem.length && stem[at]!.trim() === "") at += 1;
  if (at < LEAST_START) return null;
  return { start: stem.slice(0, at).join(""), end: stem.slice(at).join("") + extension };
}
