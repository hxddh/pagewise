import type { LanguageModelV4CallOptions, LanguageModelV4Middleware, LanguageModelV4StreamPart } from "@ai-sdk/provider";

/**
 * A run's last step says "no tools" and still sends them, which keeps the provider's prompt cache. Some
 * servers do not know the field, and some models call one all the same: the SDK then ended the run with
 * an error, after all it had read (53.0). Here the call is dropped and the answer asked for once more,
 * this time with no tools to call.
 */

/** Words before a stray call that are an answer already, and not "let me read on". */
const ANSWERED_CHARS = 400;

const ANSWER_NOW = "No more tools can be used. Answer the question now, from what is above.";

function withoutTools(params: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  const { tools: _tools, toolChoice: _choice, ...rest } = params;
  return { ...rest, prompt: [...params.prompt, { role: "user", content: [{ type: "text", text: ANSWER_NOW }] }] };
}

type Finish = Extract<LanguageModelV4StreamPart, { type: "finish" }>;

/** Both requests were made, so both are counted. */
function addUsage(a: Finish["usage"], b: Finish["usage"]): Finish["usage"] {
  const add = (m?: number, n?: number) => (m === undefined && n === undefined ? undefined : (m ?? 0) + (n ?? 0));
  const [i, o, j, p] = [a.inputTokens, a.outputTokens, b.inputTokens, b.outputTokens];
  return {
    ...b,
    inputTokens: { total: add(i.total, j.total), noCache: add(i.noCache, j.noCache), cacheRead: add(i.cacheRead, j.cacheRead), cacheWrite: add(i.cacheWrite, j.cacheWrite) },
    outputTokens: { total: add(o.total, p.total), text: add(o.text, p.text), reasoning: add(o.reasoning, p.reasoning) },
  };
}

const isToolPart = (part: LanguageModelV4StreamPart): boolean => part.type.startsWith("tool-");

export const finalAnswerWithoutTools: LanguageModelV4Middleware = {
  specificationVersion: "v4",
  wrapStream: async ({ doStream, params, model }) => {
    const first = await doStream();
    if (params.toolChoice?.type !== "none") return first;
    let called = false;
    let said = 0;
    let again: ReadableStreamDefaultReader<LanguageModelV4StreamPart> | null = null;
    const reader = first.stream.getReader();
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      async pull(controller) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return controller.close();
          if (isToolPart(value)) {
            called = true;
            continue;
          }
          if (value.type === "text-delta") said += value.delta.trim().length;
          if (value.type !== "finish" || !called) return controller.enqueue(value);
          const stop: Finish = { ...value, finishReason: { ...value.finishReason, unified: "stop" } };
          if (said >= ANSWERED_CHARS) return controller.enqueue(stop);
          again = (await model.doStream(withoutTools(params))).stream.getReader();
          for (;;) {
            const next = await again.read();
            if (next.done) return controller.close();
            const part = next.value;
            // The step has begun: its start, and what answered it, were told by the first request.
            if (part.type === "stream-start" || part.type === "response-metadata" || isToolPart(part)) continue;
            if (part.type === "finish") {
              const unified = part.finishReason.unified === "tool-calls" ? "stop" : part.finishReason.unified;
              controller.enqueue({ ...part, finishReason: { ...part.finishReason, unified }, usage: addUsage(value.usage, part.usage) });
              continue;
            }
            // Its own ids: a server numbers the parts of both requests from the same start.
            controller.enqueue("id" in part && typeof part.id === "string" ? ({ ...part, id: `again-${part.id}` } as typeof part) : part);
          }
        }
      },
      async cancel(reason) {
        await Promise.allSettled([reader.cancel(reason), again?.cancel(reason)]);
      },
    });
    return { ...first, stream };
  },
};
