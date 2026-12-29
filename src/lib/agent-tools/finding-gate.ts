import { docCache } from "../doc-cache";
import { resolvePlacement } from "../finding-anchors";
import type { Finding } from "../finding-store";
import { MIN_INDEX_CHARS } from "../page-text-merge";
import { findingsLoaded } from "../finding-store";
import { excerptAround } from "../passage-excerpt";
import { quotedData } from "../prompt-fence";
import { claimedWords } from "../trust-text";

/**
 * What keeps the assistant's record traceable (v32): a claim enters it only with
 * wording its page can show. Every finding the assistant writes is then also a
 * highlight on the page — the assistant's "mark" — instead of an entry the
 * reader cannot trace. A page with no text layer (a scan not yet read) cannot
 * show anything, so a claim on it is kept as unverified, as before.
 *
 * Returns why the claim was refused, for the model to correct, or null.
 */
export interface TraceabilityRefusal {
  reason: string;
  mismatch?: string[];
}

export async function checkTraceable(
  path: string,
  draft: { pages: number[]; claim: string; evidence?: string; stamp: string; value?: string },
  signal?: AbortSignal,
): Promise<TraceabilityRefusal | null> {
  const quote = (draft.evidence ?? "").trim();
  const pages = docCache.getPages(path);
  const hasText = draft.pages.some(
    (n) => (pages.find((p) => p.page === n)?.text.trim().length ?? 0) >= MIN_INDEX_CHARS,
  );
  if (!quote) {
    return hasText
      ? {
          reason:
            "not recorded: quote the cited page's own words in `evidence`, so the reader can see them on the page",
        }
      : null;
  }
  const probe: Finding = {
    id: `draft-${draft.pages.join("-")}-${quote.length}`,
    pages: draft.pages,
    claim: draft.claim,
    evidence: quote,
    createdAt: Date.now(),
    stamp: draft.stamp,
    ...(draft.value?.trim() ? { value: draft.value.trim() } : {}),
  };
  const placement = await resolvePlacement(path, probe).catch(() => null);
  if (placement?.status === "absent") {
    // Where it is said outright, once (58.0): told only that it was not there, a small model gave the same page four times.
    const having = pages.filter((p) => !draft.pages.includes(p.page) && onPage(p.text, quote));
    if (having.length === 1) return { reason: `not recorded: \`evidence\` is on page ${having[0]!.page}, not on the cited page(s) — record it again with pages [${having[0]!.page}]` };
    return {
      reason:
        "not recorded: `evidence` is not on the cited page(s) word for word — quote the page exactly, or cite the page that has it",
    };
  }
  // Marked for its wording alone, it is kept with the mark unless the quick model finds the same (57.0): a mark can be
  // wrong, and refusing on one lost true conclusions.
  if (placement?.status === "mismatch" && !(placement.wordingOnly && !(await confirmed(draft.claim, placement.passage ?? "", signal)))) {
    const words = claimedWords(placement.unstated);
    const detail = words.length > 0 ? ` (${words.join(", ")})` : "";
    return {
      reason: `not recorded: \`claim\` disagrees with the cited passage${detail}, which reads ${quotedData(excerptAround(placement.passage ?? "", quote, placement.unstated), 300)} — verify the exact wording and figures before recording`,
      mismatch: words,
    };
  }
  return null;
}

const bare = (words: string) => words.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const onPage = (text: string, quote: string) => bare(quote).length >= 12 && bare(text).includes(bare(quote));

/**
 * Evidence copied from two clauses with the number between them left out (58.0) is on the page sentence by sentence and
 * nowhere as one: the longest stretch that is one stands for it. Anything with a sentence the page lacks stays as given.
 */
export function onePassage(path: string, cited: readonly number[], evidence: string): string {
  const texts = docCache.getPages(path).filter((p) => cited.includes(p.page)).map((p) => bare(p.text));
  const has = (words: string) => texts.some((text) => text.includes(bare(words)));
  if (has(evidence)) return evidence;
  const sentences = evidence.split(/(?<=[。！？；])|(?<=[.!?;])\s+/).filter((s) => bare(s));
  if (sentences.length < 2 || !sentences.every((s) => bare(s).length >= 8 && has(s))) return evidence;
  let best = "";
  for (let from = 0; from < sentences.length; from += 1) {
    for (let to = sentences.length; to > from; to -= 1) {
      const run = sentences.slice(from, to).join(/[。；]/.test(evidence) ? "" : " ").trim();
      if (run.length > best.length && has(run)) best = run;
    }
  }
  return best || evidence;
}

async function confirmed(claim: string, passage: string, signal?: AbortSignal): Promise<boolean> {
  const { contradictionsConfirmed } = await import("../second-reading");
  return (await contradictionsConfirmed([{ claim, passage }], signal))[0] === true;
}

export async function untraceable(
  path: string,
  draft: { pages: number[]; claim: string; evidence?: string; stamp: string; value?: string },
): Promise<string | null> {
  return (await checkTraceable(path, draft))?.reason ?? null;
}

/**
 * Why a write must not happen now: the document closed or changed while its pages were read. Its record
 * has left memory, and writing would replace what is stored with this one entry (Codex on #208).
 * Null when it is still the document the run is about.
 */
export function closedSince(path: string, stamp: string | undefined): string | null {
  return findingsLoaded(path) && docCache.get(path)?.stamp === stamp
    ? null
    : "not recorded: the document was closed or changed while its pages were read";
}
