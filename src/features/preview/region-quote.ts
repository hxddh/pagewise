import type { RegionText } from "../../lib/types";

/** Cap a quote so a large selection cannot flood the composer. */
export const MAX_QUOTE = 500;

/** Cut at `max` UTF-16 units without splitting a surrogate pair (`𝑥` from a TeX PDF), v31.4. */
export function capQuote(text: string, max = MAX_QUOTE): string {
  if (text.length <= max) return text;
  const cut = /[\ud800-\udbff]/.test(text[max - 1] ?? "") ? max - 1 : max;
  return `${text.slice(0, cut)}…`;
}

const FUNCTIONS = new Set([
  ...["sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh", "exp", "log", "max", "min", "lim", "sup", "inf"],
  ...["det", "arg", "var", "cov", "mod", "gcd", "lcm", "ker", "dim", "deg", "sgn", "erf"],
]);

/**
 * Prose reads as words; a formula has few. The extractor applies the same rule (`quotable_latex`):
 * a footnote mark gave TeX prose a script, and it came back as `$However,thesesystems…n^a…$` (v31.4).
 */
function readsAsProse(text: string): boolean {
  // Distinct words: an operator named three times (`Var(X) + Var(Y)`) is one (Codex on #204).
  const words = text.split(/[^\p{L}]+/u).map((w) => w.toLowerCase());
  return new Set(words.filter((w) => [...w].length >= 3 && !FUNCTIONS.has(w))).size >= 3;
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
  if (latex && !readsAsProse(plainRegionText(region.text))) return { kind: "latex", value: `$${latex}$` };
  return null;
}
