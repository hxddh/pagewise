import type { RegionText } from "../../lib/types";

/** Cap a quote so a large selection cannot flood the composer. */
export const MAX_QUOTE = 500;

/** Cut at `max` UTF-16 units without splitting a surrogate pair (`𝑥` from a TeX PDF), v31.4. */
export function capQuote(text: string, max = MAX_QUOTE): string {
  if (text.length <= max) return text;
  const cut = /[\ud800-\udbff]/.test(text[max - 1] ?? "") ? max - 1 : max;
  return `${text.slice(0, cut)}…`;
}

/**
 * The math reader's signature on prose, as the extractor judges it (`reads_as_glued_prose`): two consecutive
 * words of the region's text glued in the LaTeX (`$However,thesesystems…n^a…$`, v31.4) — a formula keeps its
 * words in commands, braces or spaced `\text{…}` — or, two lines read as one, a run of 20 letters outside
 * any command name.
 */
function gluedProse(latex: string, text: string): boolean {
  const words = [...text.matchAll(/\p{L}{3,}/gu)];
  const glued = words.slice(1).some((w, i) => {
    const prev = words[i]!;
    // Words a space apart, with at most prose punctuation: `ABC + DEF` is no pair (Codex on #204).
    const gap = text.slice(prev.index! + prev[0].length, w.index!);
    if (!/\s/.test(gap) || !/^[\s,.;:!?'"’”“‘()]*$/.test(gap)) return false;
    return latex.includes(text.slice(prev.index!, w.index! + w[0].length).replace(/\s+/g, ""));
  });
  return glued || /\p{L}{20,}/u.test(latex.replace(/\\[A-Za-z]+/g, " "));
}

/** The extractor's footnote marks (`2023<sup>3</sup>`) are not the page's words. */
export function plainRegionText(text: string): string {
  return text.replace(/<\/?su[bp]>/g, "");
}

/** A table or a formula under a region, worth quoting verbatim; prose is not (it is the reader's own selection). */
export function structuredQuote(region: RegionText): { kind: "table" | "latex"; value: string } | null {
  const table = region.table?.trim();
  if (table) return { kind: "table", value: table };
  const latex = region.latex?.trim();
  if (latex && !gluedProse(latex, plainRegionText(region.text))) return { kind: "latex", value: `$${latex}$` };
  return null;
}
