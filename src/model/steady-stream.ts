import { APICallError, type LanguageModelV4Middleware, type LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { waitingSteer } from "../lib/agent-steering";
import { retryAfterSeconds } from "../lib/llm-errors";
import { noteModelWait } from "../lib/model-wait";

/**
 * One request, kept going where nothing is lost by it (54.0): a connection that drops before a word of the
 * answer was shown is made again, once. After a word it is not: the SDK's own stream retry wrote the
 * answer a second time under the first. A step's tool calls are held until it ends, so none runs of a
 * step that did not. A rate limit longer than the SDK waits for (a minute) fails at once, saying how long.
 */

const RETRY_AFTER_MS = 800;
/** The SDK waits out a `Retry-After` up to this; a longer one it ignores, and asks three times in seven seconds. */
const SDK_WAITS_SECONDS = 60;

type Part = LanguageModelV4StreamPart;

const NO_USAGE = {
  inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });

/** The connection itself failed (`fetch.ts`), and not because it was refused or the address was unknown. */
function isDrop(error: unknown): boolean {
  if (error instanceof TypeError) return !/refused|not allowed|ENOTFOUND|timed out/i.test(error.message);
  return error instanceof Error && error.cause !== undefined && isDrop(error.cause);
}

const endedEarly = (error: unknown): boolean => error instanceof Error && /without a finish reason/i.test(error.message);

/** Names a rate limit's wait to the reader; one too long to sit through is not tried again. */
function rateLimited(error: unknown): unknown {
  const seconds = retryAfterSeconds(error);
  if (seconds === undefined || !APICallError.isInstance(error)) return error;
  if (seconds <= SDK_WAITS_SECONDS) {
    noteModelWait({ kind: "rate", until: Date.now() + seconds * 1000 });
    return error;
  }
  const { message, url, requestBodyValues, statusCode, responseHeaders, responseBody, data } = error;
  return new APICallError({ message, url, requestBodyValues, statusCode, responseHeaders, responseBody, data, cause: error.cause, isRetryable: false });
}

const SENTENCE_END = /[。！？!?]["'”’」』）)]*|\.["'”’)]*(?=\s)|\n/g;

/**
 * Where, from `from` on, the answer can stop for what the reader has just said (58.0): the end of a sentence or a
 * line, but not inside a citation, a code block or a tool call written out as text. -1 while there is none.
 */
export function restsAt(text: string, from: number): number {
  for (const m of text.matchAll(SENTENCE_END)) {
    const end = m.index + m[0].length;
    if (end < from) continue;
    const before = text.slice(0, end);
    if (!before.trim() || before.lastIndexOf("〔") > before.lastIndexOf("〕")) continue;
    if (((before.match(/```/g) ?? []).length & 1) === 1) continue;
    if (/^\s*(?:\w+\s*:?\s*)?\{/.test(before.trimEnd().split("\n").at(-1)!)) continue;
    return end;
  }
  return -1;
}

export const steadyStream: LanguageModelV4Middleware = {
  specificationVersion: "v4",
  wrapStream: async ({ doStream, params, model }) => {
    const signal = params.abortSignal;
    const open = async (request: typeof doStream) => {
      noteModelWait({ kind: "reply", since: Date.now() });
      try {
        return await request();
      } catch (error) {
        noteModelWait(null);
        throw rateLimited(error);
      }
    };
    let again = false;
    const askAgain = async () => {
      again = true;
      await pause(RETRY_AFTER_MS, signal);
      return open(() => model.doStream(params));
    };
    const first = await open(doStream).catch((error: unknown) => {
      if (signal?.aborted || !isDrop(error)) throw error;
      return askAgain();
    });

    let reader = first.stream.getReader();
    let shown = false;
    let begun = false;
    let retried = false;
    let held: Part[] = [];
    let written = "";
    const thinking = new Set<string>();

    const stream = new ReadableStream<Part>({
      async pull(controller) {
        /** Makes the request again in place of the one that failed; false when it is to fail. */
        const recovers = async (error: unknown): Promise<boolean> => {
          if (again || shown || signal?.aborted) return false;
          if (!isDrop(error) && !endedEarly(error) && !begun) return false; // the SDK's own retries, made before anything came
          void reader.cancel().catch(() => {});
          const next = await askAgain();
          held = [];
          for (const id of thinking) controller.enqueue({ type: "reasoning-end", id });
          thinking.clear();
          reader = next.stream.getReader();
          retried = true;
          return true;
        };
        for (;;) {
          let next: Awaited<ReturnType<typeof reader.read>>;
          try {
            next = await reader.read();
          } catch (error) {
            if (await recovers(error)) continue;
            noteModelWait(null);
            if (signal?.aborted) throw error;
            // Told as part of the step, so that it is worded for the reader like any other failure.
            controller.enqueue({ type: "error", error });
            controller.enqueue({ type: "finish", finishReason: { unified: "error", raw: undefined }, usage: NO_USAGE });
            return controller.close();
          }
          if (next.done) {
            noteModelWait(null);
            return controller.close();
          }
          let part = next.value;
          if (part.type === "error") {
            // A server that never says why it stopped, after whole tool calls: they are what it had to say.
            if (endedEarly(part.error) && !shown && held.some((p) => p.type === "tool-call")) continue;
            if (await recovers(part.error)) continue;
            noteModelWait(null);
            held = [];
            return controller.enqueue(part);
          }
          if (part.type === "stream-start" || part.type === "response-metadata" || part.type === "raw") {
            if (retried) continue;
            return controller.enqueue(part);
          }
          // Its own ids: a server numbers the parts of both requests from the same start.
          if (retried && "id" in part && typeof part.id === "string") part = { ...part, id: `retry-${part.id}` } as Part;
          noteModelWait(null);
          if (part.type === "finish") {
            for (const p of held) controller.enqueue(p);
            const calls = held.some((p) => p.type === "tool-call");
            const stopped = calls && part.finishReason.unified === "error";
            return controller.enqueue(stopped ? { ...part, finishReason: { ...part.finishReason, unified: "tool-calls" } } : part);
          }
          begun = true;
          if (part.type.startsWith("tool-")) {
            held.push(part);
            continue;
          }
          if (part.type === "reasoning-start") thinking.add(part.id);
          if (part.type === "reasoning-end") thinking.delete(part.id);
          if (part.type === "text-delta") {
            const before = written.length;
            written += part.delta;
            if (part.delta.trim()) shown = true;
            const rest = waitingSteer().length > 0 && held.length === 0 ? restsAt(written, before) : -1;
            if (rest >= 0) {
              void reader.cancel().catch(() => {});
              if (rest > before) controller.enqueue({ ...part, delta: written.slice(before, rest) });
              controller.enqueue({ type: "text-end", id: part.id });
              controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: NO_USAGE });
              return controller.close();
            }
          }
          return controller.enqueue(part);
        }
      },
      cancel(reason) {
        noteModelWait(null);
        return reader.cancel(reason);
      },
    });
    return { ...first, stream };
  },
};
