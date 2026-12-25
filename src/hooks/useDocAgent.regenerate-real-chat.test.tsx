// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessage, UIMessageChunk } from "ai";

const h = vi.hoisted(() => ({ calls: 0, sent: [] as unknown[], next: null as null | "offline" | "partial" | "silent" | "endless" }));
function streamOf(chunks: UIMessageChunk[]): ReadableStream<UIMessageChunk> {
  return new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); } });
}
vi.mock("../lib/pagewise-chat-transport", () => ({
  PagewiseChatTransport: class {
    async sendMessages({ messages, abortSignal }: { messages: UIMessage[]; abortSignal?: AbortSignal }) {
      h.calls += 1;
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
});
