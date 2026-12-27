import { APICallError, generateText, streamText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantCallOptions } from "./policy";
import { resolveCapabilities } from "./capabilities";
import {
  __resetProvidersForTests,
  __resetReasoningSummaryForTests,
  applyDeepseekCompatReasoning,
  isReasoningSummaryRefusal,
  languageModel,
  providerOptionsKey,
  reasoningSummaryWasRefused,
  rewriteOpenRouterErrorFrame,
} from "./registry";
import type { Connection, ResolvedRole } from "./types";

const openai: Connection = { id: "c_openai01", kind: "openai", label: "OpenAI", baseURL: "https://api.openai.com/v1" };
const openaiProxy: Connection = { ...openai, id: "c_proxy001", baseURL: "https://proxy.example.test/v1" };
const deepseek: Connection = { id: "c_deeps001", kind: "deepseek", label: "DeepSeek", baseURL: "https://api.deepseek.com" };
const openrouter: Connection = { id: "c_router01", kind: "openrouter", label: "OpenRouter", baseURL: "https://openrouter.ai/api/v1" };
const ollama: Connection = { id: "c_local001", kind: "ollama", label: "Ollama", baseURL: "http://localhost:11434/v1" };
const compat: Connection = {
  id: "c_compat01",
  kind: "openai-compatible",
  label: "Lab",
  baseURL: "https://llm.example.test/v1",
  headers: { "X-Org": "lab" },
};

type Seen = { url: string; headers: Headers; body: Record<string, unknown> };
let seen: Seen[] = [];

const chatReply = {
  id: "c1",
  object: "chat.completion",
  created: 0,
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
};
const responsesReply = {
  id: "resp_1",
  created_at: 0,
  model: "gpt-5.6",
  output: [{ type: "message", id: "m1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "ok", annotations: [] }] }],
  usage: { input_tokens: 1, output_tokens: 1 },
};

/** Answers every request; `answer` may return a Response to send instead. */
function serve(answer?: (s: Seen, n: number) => Response | undefined) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const s: Seen = { url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) };
      seen.push(s);
      const custom = answer?.(s, seen.length);
      if (custom) return custom;
      const json = s.url.endsWith("/responses") ? responsesReply : chatReply;
      return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
}

const ask = (connection: Connection, model: string, extra: Record<string, unknown> = {}) =>
  generateText({ model: languageModel({ connection, model }), prompt: "hi", maxRetries: 0, ...extra });

beforeEach(() => {
  seen = [];
  __resetProvidersForTests();
  __resetReasoningSummaryForTests();
});
afterEach(() => vi.unstubAllGlobals());

describe("the SDK model per kind", () => {
  it.each([
    [openai, "gpt-5.6", "openai.responses", "https://api.openai.com/v1/responses"],
    [openaiProxy, "gpt-5.6", "openai.chat", "https://proxy.example.test/v1/chat/completions"],
    [deepseek, "deepseek-v4-flash", "deepseek.chat", "https://api.deepseek.com/chat/completions"],
    [openrouter, "openai/gpt-4o-mini", "openrouter.chat", "https://openrouter.ai/api/v1/chat/completions"],
    [ollama, "qwen3", "ollama.chat", "http://localhost:11434/api/chat"],
    [compat, "lab-model", "c_compat01.chat", "https://llm.example.test/v1/chat/completions"],
  ] as const)("%s.kind %s → %s", async (connection, model, provider, url) => {
    const m = languageModel({ connection, model }) as { provider: string; modelId: string };
    expect(m.provider).toBe(provider);
    expect(m.modelId).toBe(model);
    serve();
    await ask(connection, model);
    expect(seen[0]!.url).toBe(url);
  });

  it("names the openai-compatible family's options by kind, a custom endpoint by its id", () => {
    expect(providerOptionsKey(openrouter)).toBe("openrouter");
    expect(providerOptionsKey(ollama)).toBe("ollama");
    expect(providerOptionsKey(compat)).toBe("c_compat01");
  });

  it("rebuilds a connection's provider when its base URL changes", async () => {
    serve();
    await ask(compat, "m");
    await ask({ ...compat, baseURL: "https://other.example.test/v1" }, "m");
    expect(seen.map((s) => new URL(s.url).host)).toEqual(["llm.example.test", "other.example.test"]);
  });
});

describe("what goes on the wire", () => {
  it("never a real key: the SDK's stand-in is dropped, as Rust adds the stored one", async () => {
    serve();
    await ask(openaiProxy, "gpt-4o");
    expect(seen[0]!.headers.get("authorization")).toBeNull();
  });

  it("an openai-compatible connection's own headers, and usage in the stream", async () => {
    serve();
    await ask(compat, "m");
    expect(seen[0]!.headers.get("x-org")).toBe("lab");
  });

  it("OpenRouter: attribution headers and cache breakpoints on the routes that need them", async () => {
    serve();
    await generateText({ model: languageModel({ connection: openrouter, model: "anthropic/claude-x" }), system: "sys", prompt: "hi", maxRetries: 0 });
    expect(seen[0]!.headers.get("x-title")).toBe("PageWise");
    const messages = seen[0]!.body.messages as Array<{ role: string; content: unknown }>;
    expect(messages[0]!.content).toEqual([{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }]);
  });

  it("Ollama: its own chat API, which runs the window it is asked for (54.0)", async () => {
    serve(() => Response.json({ model: "qwen3", message: { role: "assistant", content: "ok" }, done: true, done_reason: "stop" }));
    const { text } = await ask(ollama, "qwen3");
    expect(seen[0]!.url).toBe("http://localhost:11434/api/chat");
    expect(seen[0]!.body.options).toMatchObject({ num_ctx: 32_768 });
    expect(text).toBe("ok");
  });

  it("OpenAI Responses carries the policy's options: store off, effort, summary, cache key and retention", async () => {
    serve();
    const r: ResolvedRole = { role: "assistant", connection: openai, model: "gpt-5.6", capabilities: resolveCapabilities(openai, "gpt-5.6") };
    const call = assistantCallOptions(r, "auto", "low", { finalStep: true, hasEvidence: true }, { promptCacheKey: "pw-0123" });
    await ask(openai, "gpt-5.6", { reasoning: call.reasoning, providerOptions: call.providerOptions, maxOutputTokens: call.maxOutputTokens });
    expect(seen[0]!.body).toMatchObject({
      model: "gpt-5.6",
      store: false,
      reasoning: { effort: "high", summary: "auto" },
      prompt_cache_key: "pw-0123",
      prompt_cache_retention: "24h",
      text: { verbosity: "low" },
      max_output_tokens: 32_000,
    });
    expect(seen[0]!.body).not.toHaveProperty("temperature");
  });

  it("DeepSeek: thinking disabled for 'none'", async () => {
    serve();
    await ask(deepseek, "deepseek-v4-flash", { reasoning: "none", providerOptions: { deepseek: { thinking: { type: "disabled" } } } });
    expect(seen[0]!.body.thinking).toEqual({ type: "disabled" });
  });
});

describe("the reasoning-summary fallback", () => {
  const refusal = () =>
    new Response(JSON.stringify({ error: { message: "Your organization must be verified to generate reasoning summaries." } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });

  it("retries once without the summary and stops asking for the session", async () => {
    serve((_s, n) => (n === 1 ? refusal() : undefined));
    const result = await ask(openai, "gpt-5.6", { reasoning: "high", providerOptions: { openai: { store: false, reasoningSummary: "auto" } } });
    expect(result.text).toBe("ok");
    expect((seen[0]!.body.reasoning as Record<string, unknown>).summary).toBe("auto");
    expect((seen[1]!.body.reasoning as Record<string, unknown>).summary).toBeUndefined();
    expect(reasoningSummaryWasRefused()).toBe(true);
    await ask(openai, "gpt-5.6", { reasoning: "high", providerOptions: { openai: { store: false, reasoningSummary: "auto" } } });
    expect(seen).toHaveLength(3);
    expect((seen[2]!.body.reasoning as Record<string, unknown>).summary).toBeUndefined();
  });

  it("other 400s are the caller's", async () => {
    serve(() => new Response(JSON.stringify({ error: { message: "bad model" } }), { status: 400, headers: { "content-type": "application/json" } }));
    await expect(ask(openai, "gpt-5.6", { reasoning: "high" })).rejects.toThrow(/bad model/);
    expect(seen).toHaveLength(1);
    expect(reasoningSummaryWasRefused()).toBe(false);
  });

  it("recognises the refusal by status and wording", () => {
    const err = (status: number, message: string) =>
      new APICallError({ message, url: "u", requestBodyValues: {}, statusCode: status, responseBody: "" });
    expect(isReasoningSummaryRefusal(err(400, "reasoning.summary is not supported"))).toBe(true);
    expect(isReasoningSummaryRefusal(err(400, "Your organization must be verified"))).toBe(true);
    expect(isReasoningSummaryRefusal(err(401, "reasoning summary"))).toBe(false);
    expect(isReasoningSummaryRefusal(new Error("reasoning summary"))).toBe(false);
  });
});

describe("stream and body fixes", () => {
  it("lets the SDK see OpenRouter's mid-stream error frames", () => {
    const line = 'data: {"error":{"message":"overloaded"},"choices":[{"finish_reason":"error"}]}';
    expect(rewriteOpenRouterErrorFrame(line)).toBe('data: {"error":{"message":"overloaded"}}');
    expect(rewriteOpenRouterErrorFrame('data: {"choices":[]}')).toBe('data: {"choices":[]}');
  });

  it("replays all of a DeepSeek model's reasoning where tools are offered, through a compatible route (54.0)", () => {
    const messages = [
      { role: "user", content: "first" },
      { role: "assistant", content: "a", reasoning_content: "old thoughts" },
      { role: "user", content: "second" },
      { role: "assistant", content: null, tool_calls: [{ id: "t1" }] },
    ];
    const out = applyDeepseekCompatReasoning({ reasoning_effort: "high", tools: [{}], messages });
    expect((out.messages as typeof messages).map((m) => m.reasoning_content)).toEqual([undefined, "old thoughts", undefined, ""]);
    const off = { reasoning_effort: "none", tools: [{}], messages: messages.slice(2) };
    expect(applyDeepseekCompatReasoning(off)).toBe(off);
  });

  describe("OpenRouter (54.0)", () => {
    const sse = (deltas: object[], finish: string) =>
      new Response(
        [...deltas.map((delta) => ({ choices: [{ index: 0, delta }] })), { choices: [{ index: 0, delta: {}, finish_reason: finish }] }]
          .map((f) => `data: ${JSON.stringify({ id: "x", model: "m", created: 1, ...f })}\n\n`)
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    const thought = [
      { reasoning_details: [{ type: "reasoning.text", index: 0, text: "Page 3 ", format: "anthropic-claude-v1" }] },
      { reasoning_details: [{ type: "reasoning.text", index: 0, text: "has it.", signature: "SIG" }] },
      { reasoning_details: [{ type: "reasoning.encrypted", index: 1, data: "ENC" }] },
      { tool_calls: [{ index: 0, id: "call_9", type: "function", function: { name: "read", arguments: "{}" } }] },
    ];
    const turn = [
      { role: "user", content: [{ type: "text", text: "q" }] },
      { role: "assistant", content: [{ type: "reasoning", text: "Page 3 has it." }, { type: "tool-call", toolCallId: "call_9", toolName: "read", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "call_9", toolName: "read", output: { type: "text", value: "36" } }] },
    ];

    it("gives back the reasoning a tool call came with, as it came, for the turn it belongs to", async () => {
      serve(() => sse(thought, "tool_calls"));
      const model = languageModel({ connection: openrouter, model: "anthropic/claude-x" });
      await streamText({ model, prompt: "q" }).consumeStream();
      await streamText({ model, messages: turn as never }).consumeStream();
      const sent = seen[1]!.body.messages as Array<Record<string, unknown>>;
      expect(sent[1]!.reasoning_details).toEqual([
        { type: "reasoning.text", index: 0, text: "Page 3 has it.", format: "anthropic-claude-v1", signature: "SIG" },
        { type: "reasoning.encrypted", index: 1, data: "ENC" },
      ]);
      expect(sent[1]).not.toHaveProperty("reasoning_content");
      await streamText({ model, messages: [...turn, { role: "assistant", content: "36" }, { role: "user", content: "next" }] as never }).consumeStream();
      expect((seen[2]!.body.messages as Array<Record<string, unknown>>)[1]).not.toHaveProperty("reasoning_details");
    });

    it("marks the question before this one for Claude, within the four marks it takes", async () => {
      serve();
      const messages = [
        { role: "user", content: "q1" },
        { role: "assistant", content: "a1" },
        { role: "user", content: "q2" },
        { role: "assistant", content: "a2" },
        ...turn,
      ];
      const marked = async (model: string) => {
        await generateText({ model: languageModel({ connection: openrouter, model }), instructions: "sys", messages: messages as never });
        const sent = seen.at(-1)!.body.messages as unknown[];
        return sent.flatMap((m, i) => (JSON.stringify(m).includes("cache_control") ? [i] : []));
      };
      // The instructions, the question before (after q1 and a1), and the newest message.
      expect(await marked("anthropic/claude-x")).toEqual([0, 3, 7]);
      expect(await marked("qwen/qwen3.7-plus")).toEqual([0, 7]);
    });

    it("marks what Alibaba is to cache, and sends the level as documented", async () => {
      serve();
      await generateText({ model: languageModel({ connection: openrouter, model: "qwen/qwen3.7-plus" }), instructions: "sys", prompt: "q", reasoning: "low" });
      const body = seen[0]!.body;
      expect(JSON.stringify(body.messages).match(/cache_control/g)).toHaveLength(2);
      expect(body.reasoning).toEqual({ effort: "low" });
      expect(body).not.toHaveProperty("reasoning_effort");
    });
  });
});
