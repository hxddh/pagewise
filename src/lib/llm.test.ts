import { afterEach, describe, expect, it } from "vitest";
import { APICallError, RetryError, StreamProviderError } from "ai";
import {
  __clearDeepseekReasoningCacheForTests,
  formatLlmError,
  isImageInputError,
  providerFetch,
  validateModel,
} from "./llm";

describe("formatLlmError", () => {
  it("does not read a status code inside another number (v31 R-18)", () => {
    // No status: the message alone. 140153 contains 401; 14290 contains 429.
    expect(formatLlmError(new Error("This model's maximum context length is 128000 tokens, but you requested 140153 tokens"))).toMatch(/too long/i);
    expect(formatLlmError(new Error("Request 14290 failed: unexpected token"))).not.toMatch(/rate limited/i);
    expect(formatLlmError(new Error("upstream said 140153"))).not.toMatch(/API key/i);
    // A code of its own still counts.
    expect(formatLlmError(new Error("HTTP 401 Unauthorized"))).toMatch(/API key/i);
    expect(formatLlmError(new Error("error 429: slow down"))).toMatch(/rate limited/i);
  });

  it("reads an error the provider sent after the stream began", () => {
    // OpenRouter reports an upstream failure mid-run as an error frame; the
    // raw provider message is in the same place an HTTP error body keeps it.
    const err = new StreamProviderError({
      message: "Provider returned error",
      statusCode: 502,
      isRetryable: true,
      data: { error: { message: "Provider returned error", metadata: { raw: "upstream overloaded, retry later" } } },
    });
    expect(formatLlmError(err)).toBe("upstream overloaded, retry later");
  });

  it("takes the status of a mid-stream error from the error itself", () => {
    const err = new StreamProviderError({ message: "slow down", statusCode: 429, isRetryable: true });
    expect(formatLlmError(err)).toMatch(/rate limited/i);
  });

  it("never shows a plain error object as [object Object]", () => {
    expect(formatLlmError({ error: { message: "context length exceeded" } })).toBe("context length exceeded");
  });

  it("maps OpenRouter tool-use 404 before generic notFound", () => {
    const err = new APICallError({
      message: 'No endpoints found that support tool use',
      url: "https://openrouter.ai/api/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 404,
      responseHeaders: {},
      responseBody: "",
      isRetryable: false,
    });
    const msg = formatLlmError(err);
    expect(msg).toContain("tool");
    expect(msg).not.toContain("verify base URL");
  });

  it("maps generic Provider returned error to actionable guidance", () => {
    const msg = formatLlmError(new Error("Provider returned error"));
    expect(msg).toContain("gpt-4o-mini");
  });

  it("unwraps OpenRouter metadata.raw before generic provider message", () => {
    const err = new APICallError({
      message: "Bad Request",
      url: "https://openrouter.ai/api/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 400,
      responseHeaders: {},
      responseBody: JSON.stringify({
        error: {
          message: "Provider returned error",
          metadata: { raw: "image input is not supported for this model" },
        },
      }),
      isRetryable: false,
    });
    expect(isImageInputError(err)).toBe(true);
    const agentMsg = formatLlmError(err, undefined, "agent");
    expect(agentMsg.toLowerCase()).toMatch(/image of the page|页面图片/);
    const scanMsg = formatLlmError(err, undefined, "scan");
    expect(scanMsg.toLowerCase()).toContain("scan");
  });

  // (24.0) Classified by the body's code / type / message, not the status alone.
  const apiError = (url: string, statusCode: number, body: unknown) =>
    new APICallError({
      message: "error",
      url,
      requestBodyValues: {},
      statusCode,
      responseHeaders: {},
      responseBody: JSON.stringify(body),
      isRetryable: statusCode >= 429,
    });

  it("says an OpenAI insufficient_quota 429 needs a top-up, not a retry", () => {
    const err = apiError("https://api.openai.com/v1/chat/completions", 429, {
      error: {
        message: "You exceeded your current quota, please check your plan and billing details.",
        type: "insufficient_quota",
        code: "insufficient_quota",
      },
    });
    const msg = formatLlmError(err);
    expect(msg).toContain("top up your balance at OpenAI");
    expect(msg).not.toMatch(/rate limited/i);
  });

  it("still says retry later for a genuine rate-limit 429", () => {
    const err = apiError("https://api.openai.com/v1/chat/completions", 429, {
      error: { message: "Rate limit reached for requests", type: "requests", code: "rate_limit_exceeded" },
    });
    expect(formatLlmError(err)).toMatch(/rate limited — try again/i);
  });

  it("says DeepSeek's 402 Insufficient Balance needs a top-up at DeepSeek", () => {
    const err = apiError("https://api.deepseek.com/chat/completions", 402, {
      error: { message: "Insufficient Balance", type: "unknown_error", param: null, code: "invalid_request_error" },
    });
    expect(formatLlmError(err)).toContain("top up your balance at DeepSeek");
  });

  it("says a 503 means the provider is overloaded, retry in a minute", () => {
    const err = apiError("https://api.deepseek.com/chat/completions", 503, {
      error: { message: "Server Overloaded", type: "unknown_error" },
    });
    expect(formatLlmError(err)).toMatch(/overloaded.*try again in a minute/i);
  });

  it("says an Ollama model without tool support needs another model", () => {
    const err = apiError("http://localhost:11434/v1/chat/completions", 400, {
      error: {
        message: "registry.ollama.ai/library/gemma2:2b does not support tools",
        type: "api_error",
        param: null,
        code: null,
      },
    });
    const msg = formatLlmError(err, undefined, "agent");
    expect(msg).toMatch(/can’t use tools/);
    expect(msg).toMatch(/choose a model that supports tools/);
  });

  it("recognises WebKit's 'Load failed' as a network error", () => {
    expect(formatLlmError(new TypeError("Load failed"))).toMatch(/network error — check your connection/i);
  });

  it("recognises Firefox's NetworkError as a network error", () => {
    const msg = formatLlmError(new TypeError("NetworkError when attempting to fetch resource."));
    expect(msg).toMatch(/network error/i);
  });

  it("asks whether Ollama is running when the local server is unreachable", () => {
    const err = new APICallError({
      message: "Cannot connect to API: connect ECONNREFUSED 127.0.0.1:11434",
      url: "http://localhost:11434/v1/chat/completions",
      requestBodyValues: {},
      cause: new Error("connect ECONNREFUSED 127.0.0.1:11434"),
      isRetryable: true,
    });
    expect(formatLlmError(err)).toMatch(/is Ollama running/);
  });

  it("gives a next step when the conversation exceeds the context window", () => {
    const err = apiError("https://api.openai.com/v1/chat/completions", 400, {
      error: {
        message: "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.",
        type: "invalid_request_error",
        code: "context_length_exceeded",
      },
    });
    expect(formatLlmError(err)).toMatch(/start a new chat/);
  });

  it("keeps the body's code when the error arrives as a plain object", () => {
    const msg = formatLlmError({ error: { message: "quota", code: "insufficient_quota" } });
    expect(msg).toMatch(/top up your balance/);
  });

  it("translates the new classes", () => {
    const t = (key: string, vars?: Record<string, string | number>) =>
      `${key}${vars ? JSON.stringify(vars) : ""}`;
    const err = apiError("https://api.deepseek.com/chat/completions", 402, {
      error: { message: "Insufficient Balance" },
    });
    expect(formatLlmError(err, t)).toBe('llm.insufficientBalance{"provider":"DeepSeek"}');
  });

  it("treats OpenRouter failed image download as image input error", () => {
    const err = new Error(
      'Failed to download image from iVBORw0KGgoAAAANSUhEUgAABMgAAAYwCAYAAACHkHNS',
    );
    expect(isImageInputError(err)).toBe(true);
  });
});

describe("validateModel", () => {
  it("allows custom model ids on OpenRouter", () => {
    expect(
      validateModel({
        provider: "openrouter",
        apiKey: "sk-test",
        model: "anthropic/claude-3.5-sonnet",
      }),
    ).toBeNull();
  });
});

describe("RetryError unwrapping & providerFetch protocol fixes (v25)", () => {
  afterEach(() => {
    __clearDeepseekReasoningCacheForTests();
  });

  it("preserves statusCode and url when AI SDK wraps APICallError in RetryError", () => {
    const inner = new APICallError({
      message: "Too Many Requests",
      url: "https://api.openai.com/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 429,
      responseHeaders: {},
      responseBody: JSON.stringify({
        error: { message: "Quota exceeded", code: "insufficient_quota" },
      }),
      isRetryable: true,
    });
    const retry = new RetryError({
      message: "Failed after 3 attempts",
      reason: "maxRetriesExceeded",
      errors: [inner],
    });
    expect(formatLlmError(retry)).toContain("top up your balance at OpenAI");
  });

  it("classifies 502 Bad Gateway HTML/connection-refused as provider overloaded, never local network down", () => {
    const err = new APICallError({
      message: "Bad Gateway",
      url: "https://openrouter.ai/api/v1/chat/completions",
      requestBodyValues: {},
      statusCode: 502,
      responseHeaders: {},
      responseBody: "<html><body>502 Bad Gateway: upstream connection refused</body></html>",
      isRetryable: true,
    });
    const msg = formatLlmError(err);
    expect(msg).toMatch(/overloaded/i);
    expect(msg).not.toMatch(/check your connection/i);
  });

  it("injects num_ctx: 32768 for Ollama and preserves DeepSeek reasoning_content across tool steps", async () => {
    const originalFetch = globalThis.fetch;
    const seenBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_input, init) => {
      if (typeof init?.body === "string") seenBodies.push(JSON.parse(init.body));
      const sse = [
        'data: {"choices":[{"delta":{"reasoning_content":"step-1 chain","tool_calls":[{"id":"call_42"}]}}]}\n\n',
        "data: [DONE]\n\n",
      ].join("");
      return new Response(sse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    try {
      const ollamaFetch = providerFetch({
        provider: "ollama",
        apiKey: "",
        model: "qwen3:8b",
      })!;
      await ollamaFetch("http://localhost:11434/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "qwen3:8b", messages: [] }),
      });
      expect(seenBodies[0]?.options).toEqual({ num_ctx: 32_768 });

      const dsFetch = providerFetch({
        provider: "deepseek",
        apiKey: "sk-ds",
        model: "deepseek-v4-pro",
        thinkingEnabled: true,
      })!;
      const res1 = await dsFetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "deepseek-v4-pro", messages: [] }),
      });
      await res1.text(); // drain SSE tap

      await dsFetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "deepseek-v4-pro",
          messages: [
            { role: "assistant", content: "", tool_calls: [{ id: "call_42", type: "function" }] },
          ],
        }),
      });
      const sentMessages = seenBodies[2]?.messages as Array<Record<string, unknown>>;
      expect(sentMessages[0]?.reasoning_content).toBe("step-1 chain");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("DeepSeek's reasoning replay keeps the turn through a mid-run note (v35)", () => {
  it("keeps reasoning_content on the turn's tool-call step after a steer or a citation-check note", async () => {
    const { openRunSteering, steerRun, noteRunNote, __resetRunSteeringForTests } = await import("./agent-steering");
    __resetRunSteeringForTests();
    openRunSteering({ steer: async () => ({ type: "delivered" }) } as never);
    const originalFetch = globalThis.fetch;
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_i, init) => {
      if (typeof init?.body === "string") bodies.push(JSON.parse(init.body));
      const sse = 'data: {"choices":[{"delta":{"reasoning_content":"chain-1","tool_calls":[{"id":"call_v35"}]}}]}\n\ndata: [DONE]\n\n';
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;
    try {
      const f = providerFetch({ provider: "deepseek", apiKey: "k", model: "deepseek-v4-pro", thinkingEnabled: true } as never)!;
      await (await f("https://api.deepseek.com/chat/completions", { method: "POST", body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "Q" }] }) })).text();
      steerRun("also check page 5");
      noteRunNote("Citation check — these quotes do not hold");
      const msgs = [
        { role: "user", content: "Q" },
        { role: "assistant", content: "", tool_calls: [{ id: "call_v35", type: "function" }] },
        { role: "tool", tool_call_id: "call_v35", content: "{}" },
        { role: "user", content: "also check page 5" },
        { role: "user", content: [{ type: "text", text: "Citation check — these quotes do not hold" }] },
      ];
      await f("https://api.deepseek.com/chat/completions", { method: "POST", body: JSON.stringify({ model: "m", messages: msgs }) });
      const sent = bodies[bodies.length - 1]!.messages as Array<Record<string, unknown>>;
      expect(sent[1]!.reasoning_content).toBe("chain-1");
    } finally {
      globalThis.fetch = originalFetch;
      __resetRunSteeringForTests();
    }
  });
});

describe("OpenRouter's Anthropic route is cached by the body rewrite (v35)", () => {
  it("marks the system prompt and the newest message ephemeral", async () => {
    const originalFetch = globalThis.fetch;
    let body: Record<string, unknown> | null = null;
    globalThis.fetch = (async (_i, init) => {
      if (typeof init?.body === "string") body = JSON.parse(init.body);
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    try {
      const f = providerFetch({ provider: "openrouter", apiKey: "k", model: "anthropic/claude-sonnet-4" } as never)!;
      await f("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "anthropic/claude-sonnet-4", messages: [{ role: "system", content: "S" }, { role: "user", content: "Q" }] }),
      });
      const msgs = (body as unknown as { messages: Array<{ content: Array<{ cache_control?: unknown }> }> }).messages;
      expect(msgs[0]!.content[0]!.cache_control).toEqual({ type: "ephemeral" });
      expect(msgs[1]!.content[0]!.cache_control).toEqual({ type: "ephemeral" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
