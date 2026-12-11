import { docCache } from "../doc-cache";
import { resolvePlacement } from "../finding-anchors";
import type { Finding } from "../finding-store";
import { MIN_INDEX_CHARS } from "../page-text-merge";
import { findingsLoaded } from "../finding-store";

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
    return {
      reason:
        "not recorded: `evidence` is not on the cited page(s) word for word — quote the page exactly, or cite the page that has it",
    };
  }
  if (placement?.status === "mismatch") {
    const detail = placement.unstated?.length ? ` (${placement.unstated.join(", ")})` : "";
    return {
      reason: `not recorded: \`claim\` disagrees with the cited passage${detail} — verify the exact wording and figures before recording`,
      mismatch: placement.unstated ?? [],
    };
  }
  return null;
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
