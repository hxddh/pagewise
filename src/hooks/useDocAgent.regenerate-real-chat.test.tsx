// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessage, UIMessageChunk } from "ai";

const h = vi.hoisted(() => ({ calls: 0, sent: [] as unknown[] }));
function streamOf(chunks: UIMessageChunk[]): ReadableStream<UIMessageChunk> {
  return new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); } });
}
vi.mock("../lib/pagewise-chat-transport", () => ({
  PagewiseChatTransport: class {
    async sendMessages({ messages }: { messages: UIMessage[] }) {
      h.calls += 1;
      h.sent.push(JSON.parse(JSON.stringify(messages)));
      return streamOf([
        { type: "start" } as UIMessageChunk,
        { type: "text-start", id: "t" } as UIMessageChunk,
        { type: "text-delta", id: "t", delta: `answer ${h.calls}` } as UIMessageChunk,
        { type: "text-end", id: "t" } as UIMessageChunk,
        { type: "finish" } as UIMessageChunk,
      ]);
    }
    async reconnectToStream() { return null; }
  },
}));
vi.mock("../lib/agent", () => ({ createDocAgent: () => ({ tools: {} }) }));
vi.mock("../lib/settings", () => ({
  loadSettings: async () => ({ provider: "openai", model: "gpt-4o-mini", apiKey: "sk-test" }),
}));
vi.mock("../lib/pdf", () => ({ capturePageFilePart: async () => null }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

const { useDocAgent } = await import("../hooks/useDocAgent");
afterEach(cleanup);

const BASE = { path: "/a.pdf", docName: "a.pdf", docKind: "pdf" as const, viewingPage: 1, totalPages: 3, includeViewingPage: false };

describe("regenerate with real useChat", () => {
  it("replaces the last answer without duplicating the question", async () => {
    const cap: { current: ReturnType<typeof useDocAgent> | null } = { current: null };
    function Probe() { cap.current = useDocAgent("doc-r"); return null; }
    render(<Probe />);
    await act(async () => { await cap.current!.run.send({ ...BASE, text: "q1" }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    await act(async () => { await cap.current!.run.send({ ...BASE, text: "q2" }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    await act(async () => { await cap.current!.run.regenerate(BASE); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const shape = cap.current!.messages.list.map((m) =>
      `${m.role}:${m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("|")}`,
    );
    expect(shape).toEqual(["user:q1", "assistant:answer 1", "user:q2", "assistant:answer 3"]);
  });
});
