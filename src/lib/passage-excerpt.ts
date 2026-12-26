/** What an excerpt may hold, as long as the popover can show without scrolling. */
const MAX_CHARS = 260;
const FIGURE = /\d[\d,.]*\d|\d/g;

/** "6 percent" and "4%" are the same kind of figure. */
const unitOf = (text: string) => {
  const unit = /^\s*(%|％|per\s?cent|\p{Script=Han}|\p{L}+)/u.exec(text)?.[1]?.toLowerCase().replace(/\s/g, "") ?? "";
  return /^(％|percent)$/.test(unit) ? "%" : unit.replace(/s$/, "");
};

/** The figure in `passage` nearest `at` of the kind the sentence got wrong: "4 percent" where it said "6 percent". */
function contradicting(passage: string, wrong: readonly string[], at: number): [number, number] | null {
  const units = new Set(wrong.flatMap((w) => [...w.matchAll(FIGURE)].map((m) => unitOf(w.slice(m.index + m[0].length)))));
  let best: [number, number] | null = null;
  for (const m of passage.matchAll(FIGURE)) {
    const end = m.index + m[0].length;
    if (!units.has(unitOf(passage.slice(end, end + 12)))) continue;
    if (!best || Math.abs(m.index - at) < Math.abs(best[0] - at)) best = [m.index, Math.min(passage.length, end + 12)];
  }
  return best;
}

/**
 * The part of a long passage that shows why a citation is flagged (54.0): round the words quoted and the
 * figure that differs. The passage's first words were shown, and the reason was often past their end.
 */
export function excerptAround(passage: string, quote: string | null | undefined, wrong: readonly string[] = []): string {
  if (passage.length <= MAX_CHARS) return passage;
  const words = (quote ?? "").split(/[…]|\.{3}/)[0]!.trim().split(/\s+/).filter(Boolean);
  const found = words.length > 0 ? new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*"), "i").exec(passage) : null;
  let [from, to] = found ? [found.index, found.index + found[0].length] : [0, 0];
  const figure = contradicting(passage, wrong, from);
  if (figure) {
    const [a, b] = found ? [Math.min(from, figure[0]), Math.max(to, figure[1])] : figure;
    // Too far apart for both: the figure is what the reader has to see.
    [from, to] = b - a <= MAX_CHARS ? [a, b] : figure;
  }
  to = Math.min(to, from + MAX_CHARS);
  const spare = Math.floor((MAX_CHARS - (to - from)) / 2);
  let start = Math.max(0, Math.min(from - spare, passage.length - MAX_CHARS));
  let end = Math.min(passage.length, start + MAX_CHARS);
  // Whole words at both cuts, where the script has spaces.
  const head = start > 0 ? passage.slice(start, from).search(/\s/) : -1;
  if (head >= 0 && head < 20) start += head + 1;
  const tail = end < passage.length ? passage.slice(to, end).search(/\s\S*$/) : -1;
  if (tail >= 0 && end - (to + tail) < 20) end = to + tail;
  return `${start > 0 ? "…" : ""}${passage.slice(start, end).trim()}${end < passage.length ? "…" : ""}`;
}
