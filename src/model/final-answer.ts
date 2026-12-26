import type { LanguageModelV4CallOptions, LanguageModelV4Middleware, LanguageModelV4Prompt, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { isRunNote, noteRunNote } from "../lib/agent-steering";
import type { ReasoningEffort } from "./types";

/**
 * A run's last step says "no tools" and still sends them, which keeps the provider's prompt cache. Some
 * servers do not know the field, and some models call one all the same: the SDK then ended the run with
 * an error, after all it had read (53.0). Here the call is dropped and the answer asked for once more,
 * this time with no tools to call.
 *
 * A step that ends with no words and no call — only thinking, which can use up the room there is for both,
 * or nothing at all — is asked for its answer once more too (54.0).
 */

/** Words before a stray call that are an answer already, and not "let me read on". */
const ANSWERED_CHARS = 400;

const ANSWER_NOW = "No more tools can be used. Answer the question now, from what is above.";

const NO_ANSWER_CAME = "No answer was given. Write the answer now, or call the tool it still needs.";

/** `prompt` with `note` as the last thing said. */
function withNote(prompt: LanguageModelV4Prompt, note: string): LanguageModelV4Prompt {
  const text = { type: "text" as const, text: note };
  const last = prompt.at(-1);
  noteRunNote(note);
  // Not a second user message in a row, which some local chat templates refuse.
  if (last?.role === "user") return [...prompt.slice(0, -1), { ...last, content: [...last.content, text] }];
  return [...prompt, { role: "user", content: [text] }];
}

function withoutTools(params: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  const { tools: _tools, toolChoice: _choice, ...rest } = params;
  return { ...rest, prompt: withNote(params.prompt, ANSWER_NOW) };
}

/** What a tool shows or writes needs no words after it; what it reads does. */
const READS = new Set(["search", "read", "outline", "look"]);

/** Whether the reader has an answer to the question already, so that a silent step may end the run. */
function answeredBefore(prompt: LanguageModelV4Prompt): boolean {
  for (const message of [...prompt].reverse()) {
    if (message.role === "user") return message.content.some((p) => p.type === "text" && isRunNote(p.text));
    if (message.role !== "assistant" || typeof message.content === "string") continue;
    if (message.content.some((p) => p.type === "tool-call" && READS.has(p.toolName))) return false;
    if (message.content.some((p) => p.type === "text" && p.text.trim())) return true;
  }
  return false;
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

/** `weaker`: the level to think at when thinking left no room for the answer. */
export const answerAskedFor = (weaker?: ReasoningEffort): LanguageModelV4Middleware => ({
  specificationVersion: "v4",
  wrapStream: async ({ doStream, params, model }) => {
    const first = await doStream();
    const last = params.toolChoice?.type === "none";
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
            if (last) continue;
            return controller.enqueue(value);
          }
          if (value.type === "text-delta") said += value.delta.trim().length;
          if (value.type !== "finish") return controller.enqueue(value);
          const why = value.finishReason.unified;
          const strayed = last && called;
          const silent = !called && said === 0 && why !== "error" && why !== "content-filter" && !answeredBefore(params.prompt);
          if (!strayed && !silent) return controller.enqueue(value);
          if (said >= ANSWERED_CHARS) return controller.enqueue({ ...value, finishReason: { ...value.finishReason, unified: "stop" } });
          const request = last ? withoutTools(params) : { ...params, prompt: withNote(params.prompt, NO_ANSWER_CAME) };
          again = (await model.doStream(why === "length" && weaker ? { ...request, reasoning: weaker } : request)).stream.getReader();
          for (;;) {
            const next = await again.read();
            if (next.done) return controller.close();
            const part = next.value;
            // The step has begun: its start, and what answered it, were told by the first request.
            if (part.type === "stream-start" || part.type === "response-metadata" || (last && isToolPart(part))) continue;
            if (part.type === "finish") {
              const unified = last && part.finishReason.unified === "tool-calls" ? "stop" : part.finishReason.unified;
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
});
