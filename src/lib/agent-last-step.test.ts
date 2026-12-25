import { afterEach, expect, it, vi } from "vitest";
import { estimateTokens } from "./token-estimate";

/**
 * The whole run against a server of the reader's own (53.0): what it is sent, and what the reader gets.
 * Two failures were found there: a model that calls a tool on the step told to use none ended the run in
 * an error after all it had read, and a 16k window was asked to hold three pages and room for 8,000 tokens.
 */
const PATH = "/d.pdf";
const PAGE = "The supplier shall deliver the goods described in schedule and the buyer shall pay the price agreed for them within the period stated in this clause. ".repeat(20);
type Body = { messages: Array<{ role: string }>; tools?: unknown[]; tool_choice?: unknown; max_tokens?: number };
type Chunk = { type: string; errorText?: string; delta?: string };

async function run(contextTokens: number, answer: (body: Body, n: number) => Response): Promise<Chunk[]> {
  vi.resetModules();
  const store = await import("../model/store");
  store.__resetModelStoreForTests({
    version: 1,
    connections: [{ id: "c_custom01", kind: "openai-compatible", label: "C", baseURL: "https://llm.example.test/v1", declared: { vision: false, tools: true, contextTokens, reasoningEfforts: [] } }],
    roles: { assistant: { connection: "c_custom01", model: "m", reasoning: "auto", verbosity: "auto" }, vision: "off", quick: null },
  });
  let n = 0;
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: { body: unknown }) => answer(JSON.parse(String(init.body)) as Body, ++n)));
  const { docCache } = await import("./doc-cache");
  const pages = Array.from({ length: 40 }, (_, i) => ({ page: i + 1, text: `Page ${i + 1}. ${PAGE}`, source: "text" }));
  docCache.set({ path: PATH, name: "d.pdf", kind: "pdf", totalPages: 40, stamp: "s", identity: "i", extracting: false, outline: [], pages } as never);
  const { createDocAgent } = await import("./agent");
  const { PagewiseChatTransport } = await import("./pagewise-chat-transport");
  const { beginAgentMessage } = await import("./agent-view-context");
  const transport = new PagewiseChatTransport({
    agent: createDocAgent() as never,
    onError: (e) => String((e as Error).message ?? e),
    resolveModelLabel: async () => "m",
    resolveImagesAllowed: async () => false,
    resolveContextTokens: async () => contextTokens,
  });
  const text = "Summarise the contract";
  beginAgentMessage({ path: PATH, docName: "d.pdf", viewingPage: 1, totalPages: 40, userText: text, selection: null });
  const stream = await transport.sendMessages({
    chatId: "c", trigger: "submit-message", messageId: undefined, abortSignal: new AbortController().signal,
    messages: [{ id: "u", role: "user", parts: [{ type: "text", text }] }],
  } as never);
  const out: Chunk[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out.push(value as Chunk);
  }
}

const frames = (list: unknown[]) =>
  new Response(list.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
const chunk = (delta: unknown, finish: string | null = null) => ({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] });
const read = (n: number, words = "", count = 3) => {
  const from = 2 + ((n - 1) * count) % 32;
  const call = { index: 0, id: `c${n}`, type: "function", function: { name: "read", arguments: JSON.stringify({ pages: `${from}-${from + count - 1}` }) } };
  return frames([chunk({ role: "assistant", content: words }), chunk({ tool_calls: [call] }), chunk({}, "tool_calls")]);
};
const words = (out: Chunk[]) => out.filter((c) => c.type === "text-delta").map((c) => c.delta).join("");

afterEach(() => vi.unstubAllGlobals());

it("answers when the model calls a tool on the step told to use none", async () => {
  const sent: Body[] = [];
  const out = await run(32_768, (body, n) => {
    sent.push(body);
    return body.tools ? read(n, "Let me read on. ") : frames([chunk({ role: "assistant", content: "The answer." }), chunk({}, "stop")]);
  });
  expect(out.filter((c) => c.type === "error" || c.type === "tool-input-error")).toEqual([]);
  expect(words(out)).toContain("The answer.");
  // Asked for once more, and only once, with nothing to call.
  expect(sent.filter((b) => !b.tools)).toHaveLength(1);
  expect(sent.at(-2)?.tool_choice).toBe("none");
});

it("keeps an answer that was already written when a stray call follows it", async () => {
  const long = "The supplier delivers within thirty days. ".repeat(12);
  const sent: Body[] = [];
  const out = await run(32_768, (body, n) => {
    sent.push(body);
    return read(n, body.tool_choice === "none" ? long : "");
  });
  expect(out.filter((c) => c.type === "error")).toEqual([]);
  expect(words(out)).toContain(long.trim());
  expect(sent.every((b) => b.tools)).toBe(true);
});

it.each([[16_384, 3], [16_384, 4], [16_384, 6], [32_768, 6]])("asks for no more than a window of %i holds, reading %i pages at a time", async (contextTokens, count) => {
  const totals: number[] = [];
  const out = await run(contextTokens, (body, n) => {
    totals.push(estimateTokens(JSON.stringify([body.messages, body.tools])) + (body.max_tokens ?? 0));
    if (body.tool_choice === "none") return frames([chunk({ role: "assistant", content: "Done." }), chunk({}, "stop")]);
    return read(n, "", count);
  });
  expect(words(out)).toContain("Done.");
  expect(totals.length).toBeGreaterThan(1);
  expect(Math.max(...totals)).toBeLessThanOrEqual(contextTokens);
});
