import { applyCitationMoves } from "./answer-markdown";
import { fixCitations, isCitationCheckMessage, type CitationMove } from "./citation-fixes";
import { stripEchoFromParts } from "./context-echo";
import { getPageWiseMetadata, type PageWiseUIMessage } from "./message-metadata";
import { thinkingApart } from "./stray-thinking";

/**
 * An answer as it is kept once its run has ended: its page numbers and corrections put in, what it copied out of its
 * instructions taken out, and how it ended said. The same message when there is nothing to change.
 */
export function settledAnswer(
  m: PageWiseUIMessage,
  { whole, broke, stopped = false, moves }: { /** It reached its own end. */ whole: boolean; /** It failed or timed out with words written. */ broke: boolean; /** The reader stopped it, with words written (60.0). */ stopped?: boolean; moves: CitationMove[] },
): PageWiseUIMessage {
  const existing = getPageWiseMetadata(m) ?? {};
  const hasCitationCheck = m.parts.some(
    (p) => p.type === "steering-message" && isCitationCheckMessage((p as { id?: string }).id ?? ""),
  );
  type Part = (typeof m.parts)[number] & { text?: string; id?: string };
  const placed = moves.length === 0
    ? (thinkingApart(m.parts) as Part[])
    : (thinkingApart(m.parts) as Part[]).map((p) => (p.type === "text" && p.text ? { ...p, text: applyCitationMoves(p.text, moves) } : p));
  const fixed = fixCitations(placed, { finished: whole });
  const touched = fixed.parts.length !== m.parts.length || fixed.parts.some((p, i) => p !== m.parts[i]);
  // What the model copied out of its instructions and tool results goes (48.0), after the
  // corrections are placed: what is kept, exported and sent back is what the reader saw.
  const parts = stripEchoFromParts(
    fixed.parts,
    (p) => p.type === "steering-message" && isCitationCheckMessage(p.id ?? ""),
  );
  const rewritten = touched || parts !== fixed.parts;
  if (!rewritten && !hasCitationCheck && !broke && !stopped && existing.finishedAt != null) return m;
  const metadata = {
    ...existing,
    ...(existing.finishedAt == null ? { finishedAt: Date.now() } : {}),
    ...(broke && !hasCitationCheck ? { finishReason: "error" } : stopped ? { finishReason: "stopped" } : {}),
    ...(hasCitationCheck || touched
      ? {
          citationFixesApplied: fixed.corrected,
          ...(fixed.removed > 0 ? { citationRemoved: fixed.removed } : {}),
          ...(fixed.rewritten ? { citationRewritten: true } : {}),
        }
      : {}),
  };
  return { ...m, ...(rewritten ? { parts: parts as typeof m.parts } : {}), metadata };
}
