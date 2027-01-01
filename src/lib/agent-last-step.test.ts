import { afterEach, describe, expect, it, vi } from "vitest";
import { estimateTokens } from "./token-estimate";

/**
 * The whole run against a server of the reader's own (53.0): what it is sent, and what the reader gets.
 * Two failures were found there: a model that calls a tool on the step told to use none ended the run in
 * an error after all it had read, and a 16k window was asked to hold three pages and room for 8,000 tokens.
 */
const PATH = "/d.pdf";
const PAGE = "The supplier shall deliver the goods described in schedule and the buyer shall pay the price agreed for them within the period stated in this clause. ".repeat(20);
type Body = { messages: Array<{ role: string }>; tools?: unknown[]; tool_choice?: unknown; max_tokens?: number; reasoning_effort?: string };
type Chunk = { type: string; errorText?: string; delta?: string };

async function run(contextTokens: number, answer: (body: Body, n: number) => Response, declared: object = {}, onChunk?: (chunk: Chunk) => void, text = "Summarise the contract"): Promise<Chunk[]> {
  vi.resetModules();
  const store = await import("../model/store");
  store.__resetModelStoreForTests({
    version: 1,
    connections: [{ id: "c_custom01", kind: "openai-compatible", label: "C", baseURL: "https://llm.example.test/v1", declared: { vision: false, tools: true, contextTokens, reasoningEfforts: [], ...declared } }],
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
    onChunk?.(value as Chunk);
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

/** A reply that stops arriving: the connection drops after `list`. */
const dropped = (list: unknown[]) => {
  const left = list.map((f) => new TextEncoder().encode(`data: ${JSON.stringify(f)}\n\n`));
  return new Response(
    new ReadableStream({ pull: (c) => (left.length > 0 ? c.enqueue(left.shift()!) : void setTimeout(() => c.error(new TypeError("Failed to fetch: connection reset")), 20)) }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
};
const say = (text: string, finish: string | null = "stop") => frames([chunk({ role: "assistant", content: text }), ...(finish ? [chunk({}, finish)] : [])]);
const think = (text: string, finish = "stop") => frames([chunk({ role: "assistant", reasoning_content: text }), chunk({}, finish)]);
const errors = (out: Chunk[]) => out.filter((c) => c.type === "error").map((c) => c.errorText);

/** 54.0: one outcome each for the ways a reply goes wrong. */
describe("a reply that goes wrong", () => {
  it("only thinking is not an answer: it is asked for once, thinking less when that is what filled the room", async () => {
    const sent: Body[] = [];
    const answer = (body: Body, n: number) => (sent.push(body), n === 1 ? think("weighing ".repeat(50), "length") : say("The answer."));
    const out = await run(128_000, answer, { reasoningEfforts: ["low", "medium", "high"], maxOutputTokens: 64_000 });
    expect(words(out)).toBe("The answer.");
    expect(errors(out)).toEqual([]);
    expect(sent.map((b) => b.reasoning_effort)).toEqual(["high", "low"]);
    expect(sent[0]!.max_tokens).toBe(32_000);
    expect(sent[1]!.tools).toEqual(sent[0]!.tools);
  });

  it("an empty reply is asked for once, and no more", async () => {
    let asked = 0;
    const out = await run(128_000, () => ((asked += 1), say("")));
    expect(asked).toBe(2);
    expect(errors(out)).toEqual([]);
  });

  it("a silent step after words and a place shown ends the run: they were the answer", async () => {
    let asked = 0;
    const show = { index: 0, id: "s1", type: "function", function: { name: "show", arguments: '{"page":3}' } };
    await run(128_000, (_b, n) => ((asked = n), n === 1 ? frames([chunk({ role: "assistant", content: "Here it is." }), chunk({ tool_calls: [show] }), chunk({}, "tool_calls")]) : say("")));
    expect(asked).toBe(2);
  });

  it("a connection lost before a word was shown is made again, once", async () => {
    let asked = 0;
    const lost = () => dropped([chunk({ role: "assistant", reasoning_content: "hm" })]);
    const out = await run(128_000, () => ((asked += 1), asked === 1 ? lost() : say("The answer.")));
    expect(words(out)).toBe("The answer.");
    expect(errors(out)).toEqual([]);
    asked = 0;
    await expect(run(128_000, () => ((asked += 1), lost())).then((o) => errors(o).join())).resolves.toContain("Failed to process");
    expect(asked).toBe(2);
  });

  it("one lost after words is not: the answer would stand there twice", async () => {
    let asked = 0;
    const out = await run(128_000, () => ((asked += 1), dropped([chunk({ role: "assistant", content: "The first half of" })])));
    expect(asked).toBe(1);
    expect(words(out)).toBe("The first half of");
    expect(errors(out)).toHaveLength(1);
    asked = 0;
    const cut = await run(128_000, () => ((asked += 1), say("The whole answer.", null)));
    expect(asked).toBe(1);
    expect(words(cut)).toBe("The whole answer.");
    expect(errors(cut)).toHaveLength(1);
  });

  it("a rate limit longer than a minute is told, not tried three times in seven seconds", async () => {
    let asked = 0;
    const limited = () => new Response('{"error":{"message":"Rate limit reached"}}', { status: 429, headers: { "content-type": "application/json", "retry-after": "120" } });
    await run(128_000, () => ((asked += 1), limited())).catch(() => []);
    expect(asked).toBe(1);
  });

  it("thinking between tags and a call written as JSON are what they are, not the answer", async () => {
    const out = await run(128_000, (_b, n) =>
      n === 1 ? say('<think>\nPage 3 has it.\n</think>\n\n{"name": "read", "arguments": {"pages": "3"}}') : say("<think>Now I know.</think>The answer."),
    );
    expect(words(out)).toBe("The answer.");
    expect(out.some((c) => c.type === "tool-output-available")).toBe(true);
    expect(out.filter((c) => c.type === "reasoning-delta").map((c) => c.delta).join("")).toContain("Page 3 has it.");
  });
});

it("says which page is in view when it changed before the reader spoke again (60.0)", async () => {
  const ask = async (page: number) => {
    const sent: Body[] = [];
    let said = false;
    const out = await run(32_768, (body, n) => {
      sent.push(body);
      return n === 1 ? read(n) : frames([chunk({ role: "assistant", content: "It sets the price." }), chunk({}, "stop")]);
    }, {}, (c) => {
      if (said || c.type !== "tool-input-start") return;
      said = true;
      void import("./agent-steering").then(({ steerRun }) => steerRun("And this page?", page));
    });
    // What is kept and shown is what they wrote.
    expect(JSON.stringify(out.filter((c) => c.type === "steering-message"))).not.toContain("in view");
    return JSON.stringify(sent.slice(1).at(-1)!.messages);
  };
  expect(await ask(7)).toContain("And this page?\\n\\n(Now with page 7 in view.)");
  // Asked on page 1, and still there.
  expect(await ask(1)).not.toContain("(Now with page");
});

it("keeps the page of each time the same words were said, and leaves the question with those words alone (60.0)", async () => {
  const sent: Body[] = [];
  const pages = [2, 3];
  await run(32_768, (body, n) => {
    sent.push(body);
    return n <= 2 ? read(n) : frames([chunk({ role: "assistant", content: "It sets the price." }), chunk({}, "stop")]);
  }, {}, (c) => {
    const page = c.type === "tool-input-start" ? pages.shift() : undefined;
    if (page) void import("./agent-steering").then(({ steerRun }) => steerRun("And this page?", page));
  }, "And this page?");
  const last = JSON.stringify(sent.at(-1)!.messages);
  expect([...last.matchAll(/And this page\?(?:\\n\\n\(Now with page (\d+) in view)?/g)].map((m) => m[1])).toEqual([undefined, "2", "3"]);
});

it("sends the pages that match a question in a long document on the reader's message, and leaves the prompt before it as it was (60.0)", async () => {
  const ask = async (question: string) => {
    const sent: Body[] = [];
    await run(64_000, (body) => (sent.push(body), say("Done.")), {}, undefined, question);
    return sent[0]!.messages as Array<{ role: string; content: unknown }>;
  };
  const [named, other, followUp] = [await ask("Page 31 clause?"), await ask("Summarise the contract"), await ask("And why?")];
  const last = (messages: typeof named) => JSON.stringify(messages.at(-1)!.content);
  expect(last(named)).toContain("[p31]");
  expect(last(followUp)).toContain("[p1]");
  expect(last(followUp).match(/\[p\d+\]/g)).toHaveLength(1);
  for (const messages of [other, followUp]) expect(messages.slice(0, -1)).toEqual(named.slice(0, -1));
});
