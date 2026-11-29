/**
 * Tell the model which of its citations did not check out.
 *
 * The chips under an answer tell the READER which quotes were not found on
 * their pages. Until this, the model was never told — so the next answer could
 * restate the same unfound quote with the same confidence, and the only party
 * who could not see the red chip was the one who wrote it. The same split 12.0
 * closed for the record ("the panel warned the reader and told the model
 * nothing"), closed here for answers.
 *
 * Only the answer immediately before this question is read: that is what the
 * reader is looking at and most likely asking about, and older answers have
 * already had their turn to be corrected. Only citations whose check is
 * already known are named — this runs inside `prepareCall`, which cannot wait
 * on IPC, and a check that has not come back yet is not a failure.
 *
 * Rides on the user message with the rest of the volatile context, never on
 * the system prompt, for the reason `agent-record-context.ts` gives.
 */
import { readCitation } from "./citation-check";
import { cachedReview, reviewBasis } from "./claim-review";
import { claimBefore } from "./answer-tables";
import { extractCitations } from "./citations";
import { sanitizeForPrompt } from "./agent-view-context";

/** Most failed citations named in one note. */
export const MAX_FAILED_CITATIONS = 5;

type ModelMessage = { role: string; content: unknown };

/** The text of a model message, whichever shape its content has. */
function textOf(message: ModelMessage): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .map((part) =>
      part && typeof part === "object" && (part as { type?: unknown }).type === "text"
        ? String((part as { text?: unknown }).text ?? "")
        : "",
    )
    .join("\n");
}

/** The assistant's answer just before the newest user message, or "". */
export function previousAnswerText(messages: readonly ModelMessage[] | undefined): string {
  if (!messages) return "";
  let i = messages.length - 1;
  while (i >= 0 && messages[i]!.role !== "user") i -= 1;
  const parts: string[] = [];
  for (i -= 1; i >= 0 && messages[i]!.role !== "user"; i -= 1) {
    if (messages[i]!.role === "assistant") parts.unshift(textOf(messages[i]!));
  }
  return parts.join("\n");
}

/**
 * Why a found quote does not hold, in words the model can act on (v31 R-02).
 * A `mismatch` carries three kinds of reason, and until v31 all three were
 * read out as "X in your sentence is not in that passage" — so a quote of
 * struck-out text came back as "~~$500~~ in your sentence is not in that
 * passage" about a sentence that said $350. A struck label (`~~…~~`) is said
 * to be struck out; the rest — numbers and flipped poles — as before.
 */
export function mismatchWhy(reasons: readonly string[]): string {
  const struck = reasons.filter((r) => r.startsWith("~~"));
  const skipped = reasons.filter((r) => r.startsWith("… "));
  const rest = reasons.filter((r) => !r.startsWith("~~") && !r.startsWith("… "));
  const parts = [
    ...(rest.length > 0 ? [`${sanitizeForPrompt(rest.join(", "), 80)} in your sentence is not in that passage`] : []),
    ...(struck.length > 0
      ? [`${sanitizeForPrompt(struck.join(", "), 80)} is struck out on that page (deleted), yet your sentence states it as in force`]
      : []),
    // v31 R-04: an ellipsis that skipped a negation, exception or number.
    ...(skipped.length > 0
      ? [`the ellipsis in your quote skips ${sanitizeForPrompt(skipped.join(", "), 80)}, which your sentence leaves out`]
      : []),
  ];
  return parts.join("; and ") || "the passage does not agree with your sentence";
}

export function buildCitationFeedback(path: string | null, messages: readonly ModelMessage[] | undefined): string {
  if (!path) return "";
  const answer = previousAnswerText(messages);
  if (!answer) return "";
  const failed: string[] = [];
  const seen = new Set<string>();
  for (const c of extractCitations(answer)) {
    const claim = claimBefore(answer, c.index);
    const check = readCitation(path, answer, c);
    // The passage the sentence was matched to, as the review was asked about it (v31 R-19).
    const review =
      c.quote && claim ? cachedReview(path, claim, c.quote, reviewBasis(check)) : null;
    const isContradicted = review?.verdict === "contradicts";
    if (
      !isContradicted &&
      check?.status !== "unlocated" &&
      check?.status !== "outOfRange" &&
      check?.status !== "mismatch"
    ) {
      continue;
    }
    if (seen.has(c.raw)) continue;
    seen.add(c.raw);
    const pages = c.pages.length > 1 ? `p${c.pages[0]}-${c.pages[c.pages.length - 1]}` : `p${c.pages[0]}`;
    const why = isContradicted
      ? `the passage contradicts your sentence (${sanitizeForPrompt(review.reason, 120)})`
      : check?.status === "outOfRange"
        ? "that page does not exist"
        : check?.status === "mismatch"
          ? `the words are there, but ${mismatchWhy(check.unstated ?? [])}`
          : "these words are not on that page";
    failed.push(`- ${pages} '${sanitizeForPrompt(c.quote ?? "", 160)}' — ${why}`);
    if (failed.length >= MAX_FAILED_CITATIONS) break;
  }
  if (failed.length === 0) return "";
  return (
    `\n\nIn your previous answer, these citations were checked against the document and did not hold:\n` +
    `${failed.join("\n")}\n` +
    `Do not repeat them as they stand. If one matters to this question, read the page and quote what it ` +
    `actually says; if it was wrong, say so plainly.`
  );
}
