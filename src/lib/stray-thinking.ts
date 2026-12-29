/**
 * Thinking that was shown as the answer before its `</think>` came (57.0). A server whose template opens the
 * tag itself sends only the closing one, so the first such reply is known for what it is at its end:
 * `text-recovery.ts` marks the part, and everything that reads an answer has it as reasoning from here.
 */
const KEY = "pagewise";

export const THOUGHT_ALOUD = { [KEY]: { thinking: true } };

type Part = { type: string; text?: string; providerMetadata?: Record<string, Record<string, unknown> | undefined> };

const isThought = (part: Part) => part.type === "text" && part.providerMetadata?.[KEY]?.thinking === true;

/** The parts with such text as `reasoning`; the same array when there is none. */
export function thinkingApart<P extends { type: string }>(parts: P[]): P[] {
  if (!parts.some((p) => isThought(p as Part))) return parts;
  return parts.map((p) => (isThought(p as Part) ? ({ type: "reasoning", text: (p as Part).text ?? "", state: "done" } as unknown as P) : p));
}

const seen = new WeakMap<object, object>();

/** A transcript with it apart. A message that has none is itself, and one that has is the same object each time. */
export function transcriptOf<M extends { parts: Array<{ type: string }> }>(messages: M[]): M[] {
  let changed = false;
  const out = messages.map((m) => {
    const parts = thinkingApart(m.parts);
    if (parts === m.parts) return m;
    changed = true;
    const known = seen.get(m) as M | undefined;
    if (known) return known;
    const made = { ...m, parts };
    seen.set(m, made);
    return made;
  });
  return changed ? out : messages;
}

/** What a step answered, without it. */
export function answerOfStep(step: { text?: string; content?: ReadonlyArray<unknown> }): string {
  const content = (step.content ?? []) as Part[];
  if (!content.some(isThought)) return step.text ?? "";
  return content.map((p) => (p.type === "text" && !isThought(p) ? (p.text ?? "") : "")).join("");
}
