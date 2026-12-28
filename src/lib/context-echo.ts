import { stripDsmlToolMarkup } from "./agent-loop-guards";
import { citationRe } from "./citations";

/**
 * Lines the app writes for the model, not for the reader (48.0): small models
 * copy them into the answer — the reading budget, the document map, the note
 * that asks for corrections — and the reader saw the app's own plumbing.
 *
 * Each pattern is the exact form its builder writes (`model-output.ts`,
 * `agent-view-context.ts`, `run-citation-check.ts`), so a sentence about a
 * budget is never one of them; `context-echo.test.ts` runs the builders.
 */
const APP_LINE_RE = new RegExp(
  [
    String.raw`Budget: usedTokens \d`,
    String.raw`Active document: ".*" \(\d+ pages?\)\.`,
    String.raw`Document map:\s*$`,
    String.raw`--- Page \d+(?: \([^\n]*\))? ---\s*$`,
    String.raw`Read the pages, then reply with one line per citation and nothing else:`,
  ]
    .map((p) => `^\\s*${p}`)
    .join("|"),
);

/** The document map's rows: the app's only under its heading. "- Tables on pp. 3, 7" alone answers "which pages have tables?". */
const MAP_ROW_RE = /^\s*- (?:Outline: +p\d+ |(?:Tables|Figures) on pp\. \d|Unindexed\/scan pp\. \d|(?:Reader marks|PDF annotations) on p\d+: |Annotated pp\. \d)/;
const MAP_HEAD_RE = /^\s*(?:Document map:\s*$|Active document: ")/;

/** The marker's own example, copied out of an instruction instead of filled in. */
const EXAMPLE_MARKER_RE = /〔pN "exact words from page N"〕/g;

/** A correction line whose marker lost its brackets, so it could not be placed: `p12 → the sentence`. */
const LOOSE_FIX_LINE_RE = /^\s*p\d+(?:-\d+)? → /;

/** Tags around a citation and nothing else: a page's struck words are read as `<s>…</s>`, and a model writes its marker so too (56.0). */
const TAGGED_MARKER_RE = new RegExp(String.raw`(?:<(?:s|del|strike|u|b|i|em|strong|sup|sub|small|mark|cite|ref|span)\s*>\s*)+((?:${citationRe().source}\s*)+?)(?:\s*</[a-z]+\s*>)+|~~\s*((?:${citationRe().source}\s*)+?)\s*~~`, "gi");

/** `text` without the app's own lines. `afterCheck`: it answers the citation check, so loose correction lines go too. */
export function stripContextEcho(text: string, afterCheck = false): string {
  const lines = text.split("\n");
  let underMap = false;
  const kept = lines.filter((l) => !((underMap ||= MAP_HEAD_RE.test(l)) && MAP_ROW_RE.test(l)) && !APP_LINE_RE.test(l) && !(afterCheck && LOOSE_FIX_LINE_RE.test(l)));
  const out = kept.length === lines.length ? text : kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const plain = /[<~]/.test(out) && out.includes("〔") ? out.replace(TAGGED_MARKER_RE, (_, a?: string, _b?: string, c?: string) => (a ?? c)!.trimEnd()) : out;
  return plain.includes("〔pN ") ? plain.replace(EXAMPLE_MARKER_RE, "") : plain;
}

/** An answer's text as the reader sees it: no leaked tool markup, none of the app's own lines. */
export function answerAsShown(text: string): string {
  return stripContextEcho(stripDsmlToolMarkup(text));
}

/** A finished answer's parts, cleaned; the same array when there was nothing to take out. */
export function stripEchoFromParts<P extends { type: string; text?: string }>(parts: P[], isCheck: (part: P) => boolean): P[] {
  let afterCheck = false;
  let changed = false;
  const out = parts.map((p) => {
    if (isCheck(p)) afterCheck = true;
    if (p.type !== "text" || !p.text) return p;
    const text = stripContextEcho(p.text, afterCheck);
    if (text === p.text) return p;
    changed = true;
    return { ...p, text };
  });
  return changed ? out : parts;
}
