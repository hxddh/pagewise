// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessage, UIMessageChunk } from "ai";

const h = vi.hoisted(() => ({ during: () => {}, calls: 0, sent: [] as unknown[], next: null as null | "offline" | "partial" | "silent" | "readThenFail" | "refused" | "endless" }));
function streamOf(chunks: UIMessageChunk[]): ReadableStream<UIMessageChunk> {
  return new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); } });
}
vi.mock("../lib/pagewise-chat-transport", () => ({
  PagewiseChatTransport: class {
    options: { onError: (error: unknown) => string };
    constructor(options: { onError: (error: unknown) => string }) { this.options = options; }
    async sendMessages({ messages, abortSignal }: { messages: UIMessage[]; abortSignal?: AbortSignal }) {
      h.calls += 1;
      h.during();
      h.sent.push(JSON.parse(JSON.stringify(messages)));
      if (h.next === "offline") throw new Error("offline");
      if (h.next === "endless")
        return new ReadableStream<UIMessageChunk>({
          start(c) {
            for (const ch of [{ type: "start" }, { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "The first words" }]) c.enqueue(ch as UIMessageChunk);
            abortSignal?.addEventListener("abort", () => { c.enqueue({ type: "abort" } as UIMessageChunk); c.close(); });
          },
        });
      if (h.next === "silent") return streamOf([{ type: "start" } as UIMessageChunk, { type: "abort" } as UIMessageChunk]);
      if (h.next === "refused") {
        const error = Object.assign(new Error("Bad Request"), { name: "AI_APICallError", statusCode: 400, url: "http://localhost:11434/v1", responseBody: '{"error":{"message":"prompt is too long"}}' });
        return streamOf([{ type: "start" } as UIMessageChunk, { type: "error", errorText: this.options.onError(error) } as UIMessageChunk]);
      }
      if (h.next === "readThenFail")
        return streamOf([
          { type: "start" },
          { type: "start-step" },
          { type: "tool-input-available", toolCallId: "r1", toolName: "read", input: { pages: "2-3" } },
          { type: "tool-output-available", toolCallId: "r1", output: { pages: [{ page: 2, text: "what page 2 says" }] } },
          { type: "finish-step" },
          { type: "start-step" },
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: "half an" },
          { type: "error", errorText: "the connection dropped" },
        ] as UIMessageChunk[]);
      if (h.next === "partial")
        return streamOf([
          { type: "start" } as UIMessageChunk,
          { type: "text-start", id: "t" } as UIMessageChunk,
          { type: "text-delta", id: "t", delta: "half an" } as UIMessageChunk,
          { type: "error", errorText: "the connection dropped" } as UIMessageChunk,
        ]);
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

const BASE = { path: "/a.pdf", docName: "a.pdf", docKind: "pdf" as const, viewingPage: 1, totalPages: 3 };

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

  /** Asking again took the old answer away before a new one had come (51.0). */
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  const shapeOf = (agent: ReturnType<typeof useDocAgent>) =>
    agent.messages.list.map((m) => `${m.role}:${m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("|")}`);
  async function twoTurns(id: string) {
    h.calls = 0;
    h.next = null;
    const cap: { current: ReturnType<typeof useDocAgent> | null } = { current: null };
    function Probe() { cap.current = useDocAgent(id); return null; }
    render(<Probe />);
    for (const text of ["q1", "q2"]) {
      await act(async () => { await cap.current!.run.send({ ...BASE, text }); });
      await settle();
    }
    return cap as { current: ReturnType<typeof useDocAgent> };
  }
  const WHOLE = ["user:q1", "assistant:answer 1", "user:q2", "assistant:answer 2"];

  it.each(["offline", "partial", "silent"] as const)("keeps the old answer when the new one fails (%s)", async (how) => {
    const cap = await twoTurns(`doc-${how}`);
    h.next = how;
    let ok: boolean | undefined;
    await act(async () => { ok = await cap.current.run.regenerate(BASE); });
    await settle();
    expect(ok).toBe(false);
    expect(shapeOf(cap.current)).toEqual(WHOLE);
    if (how !== "silent") expect(cap.current.run.error).toBeTruthy();
    // And asking again afterwards still replaces it.
    h.next = null;
    await act(async () => { await cap.current.run.regenerate(BASE); });
    await settle();
    expect(shapeOf(cap.current)).toEqual(["user:q1", "assistant:answer 1", "user:q2", "assistant:answer 4"]);
  });

  it("keeps the question, its answer and the turns after it when an edit fails", async () => {
    const cap = await twoTurns("doc-edit");
    const first = cap.current.messages.list[0]!.id;
    h.next = "offline";
    let ok: boolean | undefined;
    await act(async () => { ok = await cap.current.run.edit(first, { ...BASE, text: "q1, better" }); });
    await settle();
    expect(ok).toBe(false);
    expect(shapeOf(cap.current)).toEqual(WHOLE);
    h.next = null;
    await act(async () => { await cap.current.run.edit(first, { ...BASE, text: "q1, better" }); });
    await settle();
    expect(shapeOf(cap.current)).toEqual(["user:q1, better", "assistant:answer 4"]);
    expect(cap.current.messages.list[0]!.id).toBe(first);
  });

  it.each(["regenerate", "edit"] as const)("keeps what was there when the reader stops the new answer after some words (%s, 53.0)", async (how) => {
    const cap = await twoTurns(`doc-stop-${how}`);
    const first = cap.current.messages.list[0]!.id;
    h.next = "endless";
    let done!: Promise<boolean>;
    await act(async () => {
      done = how === "edit" ? cap.current.run.edit(first, { ...BASE, text: "q1, better" }) : cap.current.run.regenerate(BASE);
      await new Promise((r) => setTimeout(r, 120));
    });
    expect(shapeOf(cap.current).at(-1)).toBe("assistant:The first words");
    expect(cap.current.run.isReplacing()).toBe(true);
    let ok: boolean | undefined;
    await act(async () => { cap.current.run.stop(); ok = await done; });
    await settle();
    // False opens the edit form again, with the reader's words in it.
    expect(ok).toBe(false);
    expect(cap.current.run.isReplacing()).toBe(false);
    expect(shapeOf(cap.current)).toEqual(WHOLE);
  });

  it("how far all the pages were read goes with the answer put back, and not with the one that came (62.0)", async () => {
    const { noteStoppedAt } = await import("../lib/read-on");
    const cap = await twoTurns("doc-read-all");
    const at = { coverage: { read: 3, of: 3 }, readOn: { tokens: 0, pages: "1-3", found: [{ page: 2, quote: "x" }] } };
    const kept = () => (cap.current.messages.list.at(-1)!.metadata as { readOn?: object } | undefined)?.readOn;
    h.during = () => noteStoppedAt(at);
    try {
      h.next = "offline";
      await act(async () => { await cap.current.run.regenerate({ ...BASE, readAll: true }); });
      await settle();
      expect(shapeOf(cap.current)).toEqual(WHOLE);
      expect(kept()).toEqual(at.readOn);
      h.next = null;
      await act(async () => { await cap.current.run.regenerate({ ...BASE, readAll: true }); });
      await settle();
      expect(shapeOf(cap.current).at(-1)).toBe("assistant:answer 4");
      expect(kept()).toBeUndefined();
    } finally {
      h.during = () => {};
    }
  });

  it("keeps the words of a new question's answer that was stopped", async () => {
    const cap = await twoTurns("doc-stop-new");
    h.next = "endless";
    let done!: Promise<boolean>;
    await act(async () => { done = cap.current.run.send({ ...BASE, text: "q3" }); await new Promise((r) => setTimeout(r, 120)); });
    await act(async () => { cap.current.run.stop(); await done; });
    await settle();
    expect(shapeOf(cap.current)).toEqual([...WHOLE, "user:q3", "assistant:The first words"]);
  });

  it("leaves a new question that failed in the transcript, to be retried there", async () => {
    const cap = await twoTurns("doc-new");
    h.next = "offline";
    const onAsked = vi.fn();
    await act(async () => { await cap.current.run.send({ ...BASE, text: "q3", onAsked }); });
    await settle();
    expect(onAsked).toHaveBeenCalledOnce();
    expect(shapeOf(cap.current)).toEqual([...WHOLE, "user:q3"]);
  });

  /** Retry read everything again, and paid for it again (53.0). */
  describe("retry after a failure", () => {
    const sentParts = () => (h.sent.at(-1) as UIMessage[]).at(-1)!;
    async function failedAfterReading(id: string) {
      const cap = await twoTurns(id);
      h.next = "readThenFail";
      await act(async () => { await cap.current.run.send({ ...BASE, text: "q3" }); });
      await settle();
      expect(cap.current.run.error).toBeTruthy();
      expect(shapeOf(cap.current)).toEqual([...WHOLE, "user:q3", "assistant:half an"]);
      return cap;
    }

    it("goes on from what was read, and writes the broken-off words anew", async () => {
      const cap = await failedAfterReading("doc-resume");
      h.next = null;
      await act(async () => { expect(await cap.current.run.retry(BASE)).toBe(true); });
      await settle();
      expect(sentParts().role).toBe("assistant");
      expect(JSON.stringify(sentParts())).toContain("what page 2 says");
      expect(JSON.stringify(sentParts())).not.toContain("half an");
      expect(shapeOf(cap.current)).toEqual([...WHOLE, "user:q3", "assistant:answer 4"]);
      expect(cap.current.run.error).toBeFalsy();
    });

    it("keeps the words and what was read when it fails again, and can be tried again", async () => {
      const cap = await failedAfterReading("doc-again");
      h.next = "offline";
      await act(async () => { await cap.current.run.retry(BASE); });
      await settle();
      expect(shapeOf(cap.current)).toEqual([...WHOLE, "user:q3", "assistant:half an"]);
      h.next = null;
      await act(async () => { await cap.current.run.retry(BASE); });
      await settle();
      expect(JSON.stringify(sentParts())).toContain("what page 2 says");
      expect(shapeOf(cap.current)).toEqual([...WHOLE, "user:q3", "assistant:answer 5"]);
    });

    it("asks afresh once the server has refused what was read, rather than send it again and again", async () => {
      const cap = await failedAfterReading("doc-refused");
      h.next = "refused";
      await act(async () => { await cap.current.run.retry(BASE); });
      await settle();
      expect(JSON.stringify(sentParts())).toContain("what page 2 says");
      expect(shapeOf(cap.current)).toEqual([...WHOLE, "user:q3", "assistant:half an"]);
      h.next = null;
      await act(async () => { await cap.current.run.retry(BASE); });
      await settle();
      expect(sentParts().role).toBe("user");
      expect(shapeOf(cap.current)).toEqual([...WHOLE, "user:q3", "assistant:answer 5"]);
    });

    it("asks afresh when nothing had been read, and when it is the old answer that stands there", async () => {
      const cap = await twoTurns("doc-fresh");
      h.next = "partial";
      await act(async () => { await cap.current.run.send({ ...BASE, text: "q3" }); });
      await settle();
      h.next = null;
      await act(async () => { await cap.current.run.retry(BASE); });
      await settle();
      expect(sentParts().role).toBe("user");
      expect(shapeOf(cap.current)).toEqual([...WHOLE, "user:q3", "assistant:answer 4"]);

      h.next = "offline";
      await act(async () => { await cap.current.run.regenerate(BASE); });
      await settle();
      h.next = null;
      await act(async () => { await cap.current.run.retry(BASE); });
      await settle();
      expect(sentParts().role).toBe("user");
      expect(shapeOf(cap.current)).toEqual([...WHOLE, "user:q3", "assistant:answer 6"]);
    });
  });
});
