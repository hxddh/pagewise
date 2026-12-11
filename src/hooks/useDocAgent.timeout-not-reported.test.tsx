// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessageChunk } from "ai";
import { streamText, toUIMessageStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";

/**
 * AGENT_TIMEOUT (chunk/first-chunk/total) aborts the run *inside* streamText.
 * The UI stream then carries `{type:"abort", reason:"TimeoutError…"}` and closes
 * normally. useChat's `isAbort` is only set by its own abortController (Stop),
 * so onFinish fires with isAbort=false, isError=false: the hook stamps
 * finishedAt on the cut-off answer and never reaches the
 * `consumeRunTimedOut() → agent.timedOut` branch. A dead connection looks like
 * a complete (truncated) answer with no notice — exactly what agent-abort.ts
 * says it fixed.
 */
async function realTimeoutChunks(): Promise<UIMessageChunk[]> {
  const model = new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => ({
      stream: new ReadableStream({
        start(c) {
          c.enqueue({ type: "stream-start", warnings: [] });
          c.enqueue({ type: "text-start", id: "t" });
          c.enqueue({ type: "text-delta", id: "t", delta: "The answer begins and then " });
          abortSignal?.addEventListener("abort", () => {
            try { c.error(abortSignal.reason); } catch { /* closed */ }
          });
        },
      }),
    }),
  });
  const r = streamText({ model, prompt: "x", timeout: { chunkMs: 30 } } as never) as unknown as { stream: ReadableStream };
  const ui = toUIMessageStream({ stream: r.stream } as never) as ReadableStream<UIMessageChunk>;
  const out: UIMessageChunk[] = [];
  const reader = ui.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out.push(value);
  }
  return out;
}

const h = vi.hoisted(() => ({ chunks: [] as unknown[] }));
vi.mock("../lib/pagewise-chat-transport", async () => {
  const { noteRunTimedOut } = await import("../lib/agent-abort");
  return {
    PagewiseChatTransport: class {
      async sendMessages() {
        // what the real transport's onAbort does for a TimeoutError reason
        noteRunTimedOut();
        const chunks = h.chunks as UIMessageChunk[];
        return new ReadableStream<UIMessageChunk>({
          start(c) {
            for (const ch of chunks) c.enqueue(ch);
            c.close();
          },
        });
      }
      async reconnectToStream() { return null; }
    },
  };
});
vi.mock("../lib/agent", () => ({ createDocAgent: () => ({ tools: {} }) }));
vi.mock("../model/roles", () => ({
  ensureRole: async () => ({
    role: "assistant",
    connection: { id: "c_test0001", kind: "ollama", label: "Test", baseURL: "http://localhost:11434/v1" },
    model: "test-model",
    capabilities: { vision: true, tools: true, contextTokens: 32768, efforts: [], verbosity: false, sources: {} },
  }),
  assistantBlock: () => null,
}));
vi.mock("../lib/pdf", () => ({ capturePageFilePart: async () => null }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

const { useDocAgent } = await import("../hooks/useDocAgent");
afterEach(cleanup);

describe("run deadline", () => {
  it("tells the reader a timed-out run timed out", async () => {
    h.chunks = await realTimeoutChunks();
    expect((h.chunks as UIMessageChunk[]).some((c) => c.type === "abort")).toBe(true);

    const cap: { current: ReturnType<typeof useDocAgent> | null } = { current: null };
    function Probe() { cap.current = useDocAgent("doc-t"); return null; }
    render(<Probe />);
    await act(async () => {
      await cap.current!.run.send({
        text: "summarise", path: "/a.pdf", docName: "a.pdf", docKind: "pdf",
        viewingPage: 1, totalPages: 3,
      });
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(cap.current!.run.error?.message).toBe("agent.timedOut");
  });
});
