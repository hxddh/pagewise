// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessageChunk } from "ai";

function streamOf(chunks: UIMessageChunk[]): ReadableStream<UIMessageChunk> {
  return new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); } });
}
const text = (id: string, t: string) =>
  [
    { type: "text-start", id },
    { type: "text-delta", id, delta: t },
    { type: "text-end", id },
  ] as UIMessageChunk[];
vi.mock("../lib/pagewise-chat-transport", () => ({
  PagewiseChatTransport: class {
    async sendMessages() {
      return streamOf([
        { type: "start" } as UIMessageChunk,
        ...(cutShort ?? []),
        ...(cutShort ? [] : [
        ...text("a", 'The fee is 5% 〔p4 "five percent"〕. Done.'),
        { type: "steering-message", id: "citation-check:1", parts: [{ type: "text", text: "check" }] } as UIMessageChunk,
        ...text("b", '〔p4 "five percent"〕 → The fee is 7% 〔p4 "seven percent"〕.'),
        // The real transport stamps finishedAt here, on the finish event.
        { type: "finish", messageMetadata: { startedAt: 1, finishedAt: 2 } } as unknown as UIMessageChunk,
        ]),
      ]);
    }
    async reconnectToStream() { return null; }
  },
}));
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

/** What the run's stream ends with; `null` for the finished correction above. */
let cutShort: UIMessageChunk[] | null = null;

const { useDocAgent } = await import("../hooks/useDocAgent");
afterEach(cleanup);

describe("citation corrections on a completed run (38.0)", () => {
  it("are applied in place even when the finish event already stamped the message", async () => {
    const cap: { current: ReturnType<typeof useDocAgent> | null } = { current: null };
    function Probe() { cap.current = useDocAgent("doc-c"); return null; }
    render(<Probe />);
    await act(async () => {
      await cap.current!.run.send({ path: "/a.pdf", docName: "a.pdf", docKind: "pdf", viewingPage: 1, totalPages: 9, text: "fee?" });
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    const answer = cap.current!.messages.list.find((m) => m.role === "assistant")!;
    const texts = answer.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text);
    expect(texts).toEqual(['The fee is 7% 〔p4 "seven percent"〕. Done.']);
    expect((answer.metadata as { citationFixesApplied?: number }).citationFixesApplied).toBe(1);
  });

  it.each([
    ["the provider fails", { type: "error", errorText: "socket hang up" }],
    ["the token limit is reached", { type: "finish", messageMetadata: { startedAt: 1, finishedAt: 2, finishReason: "length" } }],
  ])("leave the sentence as it was when %s in the middle of a line (48.0)", async (_, end) => {
    cutShort = [
      ...text("a", 'The fee is 5% 〔p4 "five percent"〕. Done.'),
      { type: "steering-message", id: "citation-check:1", parts: [{ type: "text", text: "check" }] } as UIMessageChunk,
      ...text("b", '〔p4 "five percent"〕 → The'),
      end as unknown as UIMessageChunk,
    ];
    const cap: { current: ReturnType<typeof useDocAgent> | null } = { current: null };
    function Probe() { cap.current = useDocAgent("doc-cut"); return null; }
    render(<Probe />);
    await act(async () => {
      await cap.current!.run.send({ path: "/a.pdf", docName: "a.pdf", docKind: "pdf", viewingPage: 1, totalPages: 9, text: "fee?" });
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
    cutShort = null;
    const answer = cap.current!.messages.list.find((m) => m.role === "assistant")!;
    const texts = answer.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text);
    expect(texts).toEqual(['The fee is 5% 〔p4 "five percent"〕. Done.']);
  });
});
