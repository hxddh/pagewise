import { useI18n } from "../i18n";
import { Button } from "./ui/Button";
import type { PageWiseMessageMetadata } from "../lib/message-metadata";

/** The ends that are not one: an answer cut off mid-sentence looked finished (58.0). A stop by the reader has no reason here. */
const CUT: Partial<Record<string, string>> = {
  length: "agent.truncated",
  stopped: "agent.stopped",
  interrupted: "agent.cutOff",
  error: "agent.cutOff",
  "content-filter": "agent.filtered",
};
const NOT_DONE = { mark: "agent.notMarked", record: "agent.notRecorded", export: "agent.notExported", unmark: "agent.notUnmarked", withdraw: "agent.notWithdrawn" };
/** A failed run's own message has Retry, and more of the same length would be cut again. */
const RETRIED_ELSEWHERE = new Set(["length", "error"]);

/**
 * What an answer cost and what happened to it (docs/MODEL-CONFIG.md, "Each
 * answer's footer"): the model that answered, its own tokens in and out with
 * cache reads and reasoning tokens apart, and a line when the answer was cut
 * at the length limit or a setting was ignored by the model. Scan tokens are
 * the scan model's and are left out of this line.
 *
 * Since 45.0 the answer has one row under it: the line (model and tokens) is
 * the first thing in the answer's More menu, and the notes — a cut answer, an
 * ignored setting — stay in the row, because they change how to read it.
 */
export function AnswerUsage({
  metadata,
  only,
  onRetry,
}: {
  metadata: PageWiseMessageMetadata | undefined;
  /** One half: the line (model and tokens, in the answer's More menu) or the notes (inline). */
  only?: "line" | "notes";
  /** Asks again, for an answer that did not reach its end or did not do what was asked (58.0, 61.0); `true` of all the pages. */
  onRetry?: (readAll?: boolean) => void;
}) {
  const { t, locale } = useI18n();
  if (!metadata) return null;
  const model = metadata.respondedModel ?? metadata.model;
  const input = metadata.inputTokens !== undefined ? Math.max(0, metadata.inputTokens - (metadata.indexInputTokens ?? 0)) : undefined;
  const output = metadata.outputTokens !== undefined ? Math.max(0, metadata.outputTokens - (metadata.indexOutputTokens ?? 0)) : undefined;
  const n = (v: number) => v.toLocaleString(locale ?? undefined);
  const parts: string[] = [];
  if (input !== undefined && output !== undefined) parts.push(t("agent.usageTokens", { input: n(input), output: n(output) }));
  if (metadata.cacheReadTokens) parts.push(t("agent.usageCached", { tokens: n(metadata.cacheReadTokens) }));
  if (metadata.reasoningTokens) parts.push(t("agent.usageReasoning", { tokens: n(metadata.reasoningTokens) }));
  const cut = CUT[metadata.finishReason ?? ""];
  const ignored = metadata.unsupported ?? [];
  // One alone before 59.0.
  const notDone = [metadata.notDone ?? []].flat();
  const again = (cut !== undefined && !RETRIED_ELSEWHERE.has(metadata.finishReason ?? "")) || (cut === undefined && notDone.length > 0);
  const line = only !== "notes" && Boolean(model || parts.length > 0);
  const notes = only !== "line" && (cut !== undefined || notDone.length > 0 || metadata.coverage !== undefined || ignored.length > 0);
  if (!line && !notes) return null;
  return (
    <span className="message-usage">
      {line && (
        <span className="message-usage-line">
          {model && <span className="message-usage-model">{model}</span>}
          {parts.length > 0 && (
            <span className="message-usage-tokens">
              {model ? " · " : ""}
              {parts.join(" · ")}
            </span>
          )}
        </span>
      )}
      {notes && cut && <span className="message-usage-note">{t(cut)}</span>}
      {notes && notDone.map((action) => <span key={action} className="message-usage-note">{t(NOT_DONE[action])}</span>)}
      {notes && again && onRetry && (
        <Button variant="ghost" size="sm" onClick={() => onRetry()}>
          {t("agent.retry")}
        </Button>
      )}
      {notes && metadata.coverage && (
        <span className="message-usage-note">
          {metadata.coverage.read >= metadata.coverage.of
            ? t("agent.readWhole", { total: metadata.coverage.of })
            : t("agent.readSome", { read: metadata.coverage.read, total: metadata.coverage.of })}
          {/* Found before it was stopped, and not in the answer above. */}
          {metadata.readOn?.found && ` · ${t("agent.readingFound", { count: metadata.readOn.found.length })}`}
        </span>
      )}
      {/* Once it was asked to read them all, and there is no more it can. What it takes is said before it is asked for (62.0). */}
      {notes && metadata.coverage && !metadata.coverage.asked && onRetry && (
        <Button variant="ghost" size="sm" onClick={() => onRetry(true)}>
          {t(metadata.readOn?.pages && metadata.coverage.read < metadata.coverage.of ? "agent.readOn" : "agent.readAll")}
        </Button>
      )}
      {notes && metadata.coverage && !metadata.coverage.asked && onRetry && !!metadata.readOn?.tokens && (
        <span>{t("agent.readCost", { tokens: metadata.readOn.tokens.toLocaleString(locale ?? undefined, { notation: "compact", maximumSignificantDigits: 2 }).replace(/(\d)(\p{Script=Han})/u, "$1 $2") })}</span>
      )}
      {notes && ignored.map((line) => {
        // Stored as "feature — what the provider said".
        const [feature, ...said] = line.split(" — ");
        return (
          <span key={line} className="message-usage-note" title={said.join(" — ") || undefined}>
            {t("agent.usageIgnored", { feature: feature ?? line })}
          </span>
        );
      })}
    </span>
  );
}

/** Whether `AnswerUsage` has a line to show: a model name or token counts. */
export function hasUsageLine(metadata: PageWiseMessageMetadata | undefined): boolean {
  if (!metadata) return false;
  return Boolean(
    metadata.respondedModel ?? metadata.model ?? (metadata.inputTokens !== undefined && metadata.outputTokens !== undefined),
  );
}
