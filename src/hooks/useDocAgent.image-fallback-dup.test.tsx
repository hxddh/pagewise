// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessageChunk } from "ai";

/**
 * A provider that rejects the page screenshot ("does not support image input")
 * is retried without the image by sendWithImageFallback. Before the retry it
 * calls rollbackOptimisticUser to drop the first optimistic user row — but the
 * real Chat has already pushed an (empty) assistant row for the failed attempt
 * (the `start` chunk carries messageMetadata), so the "last message is the user
 * row" check fails and nothing is removed. The retry then appends a second copy
 * of the question.
 */
const h = vi.hoisted(() => ({ calls: 0, sent: [] as unknown[][] }));

function streamOf(chunks: UIMessageChunk[]): ReadableStream<UIMessageChunk> {
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  });
}

vi.mock("../lib/pagewise-chat-transport", () => ({
  PagewiseChatTransport: class {
    async sendMessages({ messages }: { messages: unknown[] }) {
      h.calls += 1;
      h.sent.push(JSON.parse(JSON.stringify(messages)));
      if (h.calls === 1) {
        return streamOf([
          { type: "start", messageMetadata: { startedAt: 1, model: "gpt-4o-mini" } } as UIMessageChunk,
          { type: "start-step" } as UIMessageChunk,
          { type: "error", errorText: "This model does not support image input" } as UIMessageChunk,
        ]);
      }
      return streamOf([
        { type: "start", messageMetadata: { startedAt: 2, model: "gpt-4o-mini" } } as UIMessageChunk,
        { type: "start-step" } as UIMessageChunk,
        { type: "text-start", id: "t" } as UIMessageChunk,
        { type: "text-delta", id: "t", delta: "answer" } as UIMessageChunk,
        { type: "text-end", id: "t" } as UIMessageChunk,
        { type: "finish-step" } as UIMessageChunk,
        { type: "finish" } as UIMessageChunk,
      ]);
    }
    async reconnectToStream() {
      return null;
    }
  },
}));
vi.mock("../lib/agent", () => ({ createDocAgent: () => ({ tools: {} }) }));
vi.mock("../lib/settings", () => ({
  loadSettings: async () => ({ provider: "openai", model: "gpt-4o-mini", apiKey: "sk-test" }),
}));
vi.mock("../lib/pdf", () => ({
  capturePageFilePart: async () => ({ type: "file", mediaType: "image/png", url: "data:image/png;base64,AAAA" }),
}));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

const { useDocAgent } = await import("../hooks/useDocAgent");

afterEach(cleanup);

describe("image-input fallback", () => {
  it("retrying without the screenshot leaves one copy of the question", async () => {
    const cap: { current: ReturnType<typeof useDocAgent> | null } = { current: null };
    function Probe() {
      cap.current = useDocAgent("doc-a");
      return null;
    }
    render(<Probe />);
    await act(async () => {
      await cap.current!.run.send({
        text: "what is on this page?",
        path: "/a.pdf",
        docName: "a.pdf",
        docKind: "pdf",
        viewingPage: 1,
        totalPages: 3,
        includeViewingPage: true,
      });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const msgs = cap.current!.messages.list;
    expect(h.calls).toBe(2);
    const users = msgs.filter((m) => m.role === "user");
    expect(msgs.map((m) => `${m.role}:${m.parts.map((p) => p.type).join(",")}`)).toEqual([
      "user:text",
      "assistant:step-start,text",
    ]);
    expect(users).toHaveLength(1);
  });

  it("the retry request no longer carries the screenshot the provider rejected", () => {
    // Runs after the test above (same module state): h.sent[1] is the retry.
    const retry = h.sent[1] as Array<{ role: string; parts: Array<{ type: string }> }>;
    expect(retry).toBeDefined();
    const fileParts = retry.flatMap((m) => m.parts).filter((p) => p.type === "file");
    expect(fileParts).toHaveLength(0);
  });
});
