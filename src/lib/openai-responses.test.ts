import { afterEach, describe, expect, it, vi } from "vitest";
import { generateText, tool } from "ai";
import { z } from "zod";

/**
 * OpenAI on the Responses API (v36). On Chat Completions, current OpenAI models
 * cannot combine function tools with reasoning: the SDK refused gpt-6.2-astra
 * outright and sent gpt-5.6 with reasoning "none" (docs/reviews/
 * 2026-12-04-pagewise-dependency-review.md §2.1). These tests stub the network
 * and read the request PageWise sends.
 */
afterEach(() => vi.unstubAllGlobals());

const reply = (url: string) =>
  url.endsWith("/responses")
    ? {
        id: "resp_x", object: "response", created_at: 0, model: "m",
        output: [{ type: "message", id: "msg_x", role: "assistant", status: "completed", content: [{ type: "output_text", text: "ok", annotations: [] }] }],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      }
    : { id: "x", object: "chat.completion", created: 0, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] };

function capture() {
  const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    seen.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(reply(String(url))), { status: 200, headers: { "content-type": "application/json" } });
  }));
  return seen;
}

const tools = { read: tool({ description: "read", inputSchema: z.object({ page: z.number() }), execute: async () => "x" }) };
const openai = (model: string, baseURL = "") => ({ provider: "openai", model, apiKey: "sk-test", baseURL, thinkingEnabled: true }) as never;

describe("OpenAI on the Responses API (v36)", () => {
  it("sends gpt-5.6 with tools and its reasoning intact, stored nowhere", async () => {
    const { resolveModel, providerOptionsFor } = await import("./llm");
    const seen = capture();
    const settings = openai("gpt-5.6");
    const r = await generateText({ model: resolveModel(settings), prompt: "q", tools, reasoning: "high", providerOptions: providerOptionsFor(settings) } as never);
    expect(seen[0]!.url).toMatch(/\/responses$/);
    expect(seen[0]!.body.store).toBe(false);
    expect((seen[0]!.body.reasoning as { effort?: string }).effort).toBe("high");
    expect(seen[0]!.body.include).toContain("reasoning.encrypted_content");
    expect((seen[0]!.body.tools as unknown[]).length).toBe(1);
    expect(r.warnings?.some((w) => (w as { feature?: string }).feature === "reasoning") ?? false).toBe(false);
  });

  it("runs gpt-6.2-astra with tools, which Chat Completions refused", async () => {
    const { resolveModel, providerOptionsFor } = await import("./llm");
    const seen = capture();
    const settings = openai("gpt-6.2-astra");
    await expect(
      generateText({ model: resolveModel(settings), prompt: "q", tools, reasoning: "high", providerOptions: providerOptionsFor(settings) } as never),
    ).resolves.toBeTruthy();
    expect(seen[0]!.url).toMatch(/\/responses$/);
  });

  it("keeps Chat Completions for every other provider, and for OpenAI behind another base URL", async () => {
    const { usesResponsesApi, providerOptionsFor } = await import("./llm");
    expect(usesResponsesApi({ provider: "openai", baseURL: "" })).toBe(true);
    expect(usesResponsesApi({ provider: "openai", baseURL: "https://proxy.example.com/v1" })).toBe(false);
    expect(usesResponsesApi({ provider: "openai", baseURL: "", model: "gpt-3.5-turbo" })).toBe(true);
    expect(usesResponsesApi({ provider: "openai", baseURL: "", model: "gpt-4" })).toBe(true);
    for (const provider of ["openrouter", "deepseek", "ollama", "custom"] as const) {
      expect(usesResponsesApi({ provider, baseURL: "" }), provider).toBe(false);
      expect(providerOptionsFor({ provider, baseURL: "" }), provider).toBeUndefined();
    }
  });
});

describe("OpenAI models served on Chat Completions only (v36)", () => {
  it("keeps gpt-3.5-turbo-16k and the audio and search previews on Chat Completions", async () => {
    const { resolveModel, providerOptionsFor, usesResponsesApi } = await import("./llm");
    for (const model of ["gpt-3.5-turbo-16k", "gpt-4o-search-preview", "gpt-4o-mini-audio-preview-2024-12-17"]) {
      expect(usesResponsesApi({ provider: "openai", baseURL: "", model }), model).toBe(false);
    }
    const seen = capture();
    const settings = openai("gpt-3.5-turbo-16k");
    await generateText({ model: resolveModel(settings), prompt: "q", tools, providerOptions: providerOptionsFor(settings) } as never);
    expect(seen[0]!.url).toMatch(/\/chat\/completions$/);
    expect(seen[0]!.body.store).toBeUndefined();
  });
});

describe("OpenAI capabilities from the SDK's catalog (v36)", () => {
  it("knows a current model sees, calls tools and reasons, with more than the 32k fallback", async () => {
    await import("./llm"); // registers the catalog
    const caps = await import("./model-capabilities");
    expect(caps.isAgentMultimodalModel("openai", "gpt-6.2-astra")).toBe(true);
    expect(caps.isThinkingCapableModel("openai", "gpt-6.2-astra")).toBe(true);
    expect(caps.isToolModel("openai", "gpt-6.2-astra")).toBe(true);
    expect(caps.modelContextTokens("openai", "gpt-6.2-astra")).toBe(200_000);
  });

  it("leaves other providers to the table", async () => {
    await import("./llm");
    const caps = await import("./model-capabilities");
    expect(caps.isAgentMultimodalModel("openrouter", "openai/gpt-4o")).toBe(true);
    expect(caps.isAgentMultimodalModel("deepseek", "deepseek-chat")).toBe(false);
    expect(caps.isThinkingCapableModel("deepseek", "deepseek-v4-pro")).toBe(true);
  });
});

describe("the agent's own call (v36)", () => {
  it("passes store:false through prepareCall on OpenAI", async () => {
    vi.resetModules();
    vi.doMock("./settings", async (orig) => ({ ...(await orig<object>()), loadSettings: async () => openai("gpt-5.6") }));
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      seen.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ error: { message: "stub", type: "invalid_request_error" } }), { status: 400, headers: { "content-type": "application/json" } });
    }));
    const { createDocAgent } = await import("./agent");
    const agent = createDocAgent();
    const res = await agent.stream({ prompt: [{ role: "user", content: "q" }] } as never).catch(() => null);
    if (res) for await (const _ of res.fullStream) void _;
    vi.doUnmock("./settings");
    expect(seen[0]?.url).toMatch(/\/responses$/);
    expect(seen[0]?.body.store).toBe(false);
    // Thinking on asks for `high`, which gpt-5.6 lists (37.0).
    expect((seen[0]?.body.reasoning as { effort?: string } | undefined)?.effort).toBe("high");
  });
});

describe("thinking longer (37.0)", () => {
  it("asks an OpenAI model for high where it lists it, and nothing when off", async () => {
    const { resolveReasoning } = await import("./llm");
    expect(resolveReasoning(openai("gpt-5.6"))).toBe("high");
    expect(resolveReasoning(openai("gpt-6.2-astra"))).toBe("high");
    expect(resolveReasoning({ ...(openai("gpt-5.6") as object), thinkingEnabled: false } as never)).toBeUndefined();
  });

  it("asks other providers for high too, whatever the model is called (v44)", async () => {
    const { resolveReasoning } = await import("./llm");
    const on = (provider: string, model: string) => ({ provider, model, apiKey: "k", thinkingEnabled: true }) as never;
    // No name sniffing: "pro" and "opus" earned `high`, everything else `medium`.
    expect(resolveReasoning(on("deepseek", "deepseek-v4-pro"))).toBe("high");
    expect(resolveReasoning(on("deepseek", "deepseek-v4-flash"))).toBe("high");
    expect(resolveReasoning(on("openrouter", "anthropic/claude-sonnet-4"))).toBe("high");
    expect(resolveReasoning(on("ollama", "qwen3:8b"))).toBe("high");
    expect(resolveReasoning({ ...(on("deepseek", "deepseek-v4-pro") as object), thinkingEnabled: false } as never)).toBeUndefined();
  });
});

describe("reasoning summaries on the Responses API (42.x)", () => {
  it("asks for an `auto` summary with Think longer on, and none with it off", async () => {
    const { resolveModel, providerOptionsFor, __resetReasoningSummaryForTests } = await import("./llm");
    __resetReasoningSummaryForTests();
    const seen = capture();
    const on = openai("gpt-5.6");
    await generateText({ model: resolveModel(on), prompt: "q", reasoning: "high", providerOptions: providerOptionsFor(on) } as never);
    expect((seen[0]!.body.reasoning as { summary?: string }).summary).toBe("auto");
    const off = { ...(on as object), thinkingEnabled: false } as never;
    expect(providerOptionsFor(off)?.openai.reasoningSummary).toBeUndefined();
  });

  it("retries once without the summary when the organization is not verified, and stops asking", async () => {
    const { resolveModel, providerOptionsFor, __resetReasoningSummaryForTests } = await import("./llm");
    __resetReasoningSummaryForTests();
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      if ((body.reasoning as { summary?: string } | undefined)?.summary) {
        return new Response(
          JSON.stringify({ error: { message: "Your organization must be verified to generate reasoning summaries.", type: "invalid_request_error", param: "reasoning.summary", code: "unsupported_value" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(reply(String(url))), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const settings = openai("gpt-5.6");
    const r = await generateText({ model: resolveModel(settings), prompt: "q", reasoning: "high", providerOptions: providerOptionsFor(settings) } as never);
    expect(r.text).toBe("ok");
    expect(bodies).toHaveLength(2);
    expect((bodies[1]!.reasoning as { effort?: string; summary?: string }).summary).toBeUndefined();
    expect((bodies[1]!.reasoning as { effort?: string }).effort).toBe("high");
    // Remembered for the session: the next call does not ask again — not even the
    // SDK's own default ("detailed" whenever an effort is set).
    expect(providerOptionsFor(settings)?.openai.reasoningSummary).toBeUndefined();
    await generateText({ model: resolveModel(settings), prompt: "q", reasoning: "high", providerOptions: { openai: { store: false } } } as never);
    expect(bodies).toHaveLength(3);
    expect((bodies[2]!.reasoning as { summary?: string }).summary).toBeUndefined();
    __resetReasoningSummaryForTests();
  });

  it("does not retry other 400s", async () => {
    const { isReasoningSummaryRefusal } = await import("./llm");
    const { APICallError } = await import("ai");
    const err = (body: string, statusCode = 400) =>
      new APICallError({ message: "Bad Request", url: "https://api.openai.com/v1/responses", requestBodyValues: {}, statusCode, responseBody: body, isRetryable: false });
    expect(isReasoningSummaryRefusal(err('{"error":{"message":"Unsupported value: reasoning.summary"}}'))).toBe(true);
    expect(isReasoningSummaryRefusal(err('{"error":{"message":"Your organization must be verified to use this model"}}'))).toBe(true);
    expect(isReasoningSummaryRefusal(err('{"error":{"message":"max_output_tokens too large"}}'))).toBe(false);
    expect(isReasoningSummaryRefusal(err('{"error":{"message":"reasoning summary"}}', 500))).toBe(false);
  });
});

describe("prompt caching keyed by the document (42.x)", () => {
  it("hashes the content fingerprint locally — never the path or the name", async () => {
    const { promptCacheKeyFor } = await import("./llm");
    const a = promptCacheKeyFor("sha256:abc123|1048576");
    expect(a).toMatch(/^pw-[0-9a-f]{16}$/);
    expect(promptCacheKeyFor("sha256:abc123|1048576")).toBe(a);
    expect(promptCacheKeyFor("sha256:abc124|1048576")).not.toBe(a);
    expect(a).not.toContain("abc123");
    expect(promptCacheKeyFor("")).toBeUndefined();
    expect(promptCacheKeyFor(undefined)).toBeUndefined();
  });

  it("sends the key, with 24h retention only where the model's catalog entry allows it", async () => {
    const { resolveModel, providerOptionsFor } = await import("./llm");
    const seen = capture();
    const key = "pw-0123456789abcdef";
    const luna = openai("gpt-5.6-luna");
    await generateText({ model: resolveModel(luna), prompt: "q", providerOptions: providerOptionsFor(luna, { promptCacheKey: key }) } as never);
    expect(seen[0]!.body.prompt_cache_key).toBe(key);
    expect(seen[0]!.body.prompt_cache_retention).toBe("24h");
    // GPT-6 models reject `promptCacheRetention` (their catalog says so): the key alone.
    expect(providerOptionsFor(openai("gpt-6.2-astra"), { promptCacheKey: key })?.openai).toMatchObject({ promptCacheKey: key });
    expect(providerOptionsFor(openai("gpt-6.2-astra"), { promptCacheKey: key })?.openai.promptCacheRetention).toBeUndefined();
    // Never on another provider, nor without a key.
    expect(providerOptionsFor({ provider: "openrouter", baseURL: "" }, { promptCacheKey: key })).toBeUndefined();
    expect(providerOptionsFor(openai("gpt-5.6-luna"))?.openai.promptCacheKey).toBeUndefined();
  });
});
