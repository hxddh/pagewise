import { useI18n } from "../i18n";
import type { PageWiseMessageMetadata } from "../lib/message-metadata";

/**
 * What an answer cost and what happened to it (docs/MODEL-CONFIG.md, "Each
 * answer's footer"): the model that answered, its own tokens in and out with
 * cache reads and reasoning tokens apart, and a line when the answer was cut
 * at the length limit or a setting was ignored by the model. Scan tokens are
 * the scan model's and are left out of this line.
 *
 * Since 45.0 it sits at the end of the answer's one toolbar row: the model
 * name stays, the token counts come up when the pointer or focus is on the
 * answer's footer, and a cut answer or an ignored setting is always shown.
 */
export function AnswerUsage({ metadata }: { metadata: PageWiseMessageMetadata | undefined }) {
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
  const cut = metadata.finishReason === "length";
  const ignored = metadata.unsupported ?? [];
  if (!model && parts.length === 0 && !cut && ignored.length === 0) return null;
  return (
    <span className="message-usage">
      {(model || parts.length > 0) && (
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
      {cut && <span className="message-usage-note">{t("agent.truncated")}</span>}
      {ignored.map((line) => {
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
