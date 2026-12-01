import { afterEach, describe, expect, it, vi } from "vitest";
import { streamText } from "ai";
import en from "../i18n/locales/en.json";
import { formatAgentError, resolveBaseURL } from "./llm-errors";
import { resolveModel, testConnection } from "./llm";
import type { LlmSettings } from "./types";

/**
 * What a reader pastes into Settings, and what OpenRouter sends once a stream
 * has begun: a key with whitespace, a base URL with `/chat/completions`, a bare
 * Ollama host, and an error frame that also carries `choices`.
 */

function tOf(catalog: Record<string, unknown>) {
  return (key: string) => {
    let cur: unknown = catalog;
    for (const p of key.split(".")) cur = (cur as Record<string, unknown>)?.[p];
    return typeof cur === "string" ? cur : key;
  };
}

const custom = {
  provider: "custom",
  model: "my-model",
  apiKey: "sk-abc",
  baseURL: "",
  thinkingEnabled: false,
  connectionVerified: false,
} as LlmSettings;

const openrouter = {
  provider: "openrouter",
  model: "openai/gpt-4o-mini",
  apiKey: "sk",
  baseURL: "",
  thinkingEnabled: false,
  connectionVerified: true,
} as LlmSettings;

function stubSse(sse: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })),
  );
}

const FIRST_CHUNK =
  'data: {"id":"1","object":"chat.completion.chunk","created":0,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"},"finish_reason":null}]}\n\n';

afterEach(() => vi.unstubAllGlobals());

describe("base URL normalisation", () => {
  it("reduces a custom base URL pasted with /chat/completions to the API root", () => {
    expect(resolveBaseURL({ ...custom, baseURL: "https://api.example.com/v1/chat/completions" })).toBe(
      "https://api.example.com/v1",
    );
    expect(resolveBaseURL({ ...custom, baseURL: "https://api.example.com/v1/chat/completions/" })).toBe(
      "https://api.example.com/v1",
    );
    expect(resolveBaseURL({ ...custom, baseURL: "https://api.example.com/v1//" })).toBe("https://api.example.com/v1");
  });

  it("gives a bare Ollama host the /v1 its OpenAI-compatible API lives under", () => {
    expect(resolveBaseURL({ ...custom, baseURL: "http://localhost:11434" })).toBe("http://localhost:11434/v1");
    expect(resolveBaseURL({ ...custom, baseURL: "http://127.0.0.1:11434/" })).toBe("http://127.0.0.1:11434/v1");
    expect(resolveBaseURL({ ...custom, baseURL: "http://localhost:11434/v1" })).toBe("http://localhost:11434/v1");
  });
});

describe("the API key is sent trimmed", () => {
  it("Test connection's Authorization header carries the key without pasted whitespace", async () => {
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get("authorization") ?? "");
        return new Response(
          JSON.stringify({
            id: "x",
            object: "chat.completion",
            created: 0,
            model: "m",
            choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    await testConnection(
      { ...custom, provider: "openai", model: "gpt-4o-mini", apiKey: "  sk-abc  " } as LlmSettings,
      (k) => k,
    ).catch(() => undefined);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBe("Bearer sk-abc");
  });
});

describe("OpenRouter errors after the stream began", () => {
  it("an error frame carrying choices[].finish_reason='error' surfaces an error, not a silently cut answer", async () => {
    stubSse(
      FIRST_CHUNK +
        'data: {"id":"1","object":"chat.completion.chunk","created":0,"model":"m","provider":"openai","error":{"code":"server_error","message":"Provider disconnected unexpectedly"},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}\n\n' +
        "data: [DONE]\n\n",
    );
    const r = streamText({ model: resolveModel(openrouter), prompt: "hi", onError: () => {} });
    const types: string[] = [];
    for await (const p of r.fullStream) types.push((p as { type: string }).type);
    expect(types).toContain("error");
  });

  it("an in-stream {error:{code:429}} frame is reported as rate-limited, not as a generic rejection", async () => {
    stubSse(
      FIRST_CHUNK +
        'data: {"id":"1","object":"chat.completion.chunk","created":0,"model":"m","error":{"code":429,"message":"Provider returned error"}}\n\n' +
        "data: [DONE]\n\n",
    );
    let caught: unknown;
    const r = streamText({
      model: resolveModel(openrouter),
      prompt: "hi",
      onError: ({ error }) => {
        caught = error;
      },
    });
    const parts: Array<{ type: string; error?: unknown }> = [];
    for await (const p of r.fullStream) parts.push(p as { type: string; error?: unknown });
    caught ??= parts.find((p) => p.type === "error")?.error;
    expect(caught).toBeDefined();
    expect(formatAgentError(caught, tOf(en))).toBe(en.llm.rateLimited);
  });
});
