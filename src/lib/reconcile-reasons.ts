import { claimedWords } from "./trust-text";

/**
 * The `{{reasons}}` of `cite.popover.reconcilePrompt` (v42.1).
 *
 * A mismatch is not always a number: a swapped party, a dropped negation or a
 * figure read from the wrong column all come back with no unstated quantity,
 * and the prompt then read "flagged because of ." — asking the model to fix a
 * problem it was not told. An empty list gets the generic reason instead.
 */
export function reconcileReasons(
  unstated: readonly string[] | undefined,
  locale: string,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  // The claim's own figures and words, never the check's shorthand (57.0).
  const list = claimedWords(unstated);
  if (list.length === 0) return t("cite.popover.reconcileReasonFallback");
  return list.join(locale === "zh-CN" ? "、" : ", ");
}
