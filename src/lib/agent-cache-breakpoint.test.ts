import { createOpenAI } from "@ai-sdk/openai";
import { ToolLoopAgent } from "ai";
import { describe, expect, it } from "vitest";
import { systemMessageFor } from "./agent";
import type { Connection, ConnectionKind } from "../model/types";

const conn = (kind: ConnectionKind, baseURL: string): Connection => ({ id: "c_test", kind, label: kind, baseURL });
const OPENAI = conn("openai", "https://api.openai.com/v1");

function capturingFetch(bodies: string[]): typeof fetch {
  return (async (_url: string, init?: { body?: unknown }) => {
    bodies.push(String(init?.body ?? ""));
    return new Response(
      `data: ${JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        created: 0,
        model: "gpt-5.6",
        choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })}\n\ndata: [DONE]\n\n`,
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  }) as unknown as typeof fetch;
}

describe("prompt cache breakpoint", () => {
  // The breakpoint is a Chat Completions option. OpenAI itself is on the Responses API since
  // v36, where the prefix is cached without one; an OpenAI provider pointed at another base
  // URL (a proxy, a compatible service) still speaks Chat Completions and keeps it.
  const PROXY = "http://127.0.0.1:9/v1";

  it("leaves the system prompt plain on OpenAI's Responses API (v36)", () => {
    expect(typeof systemMessageFor({ connection: OPENAI, model: "gpt-5.6" })).toBe("string");
    expect(typeof systemMessageFor(null)).toBe("string");
  });

  it("marks explicit promptCacheBreakpoint where the catalog lists prompt-cache options, on Chat Completions", () => {
    const marked = systemMessageFor({ connection: conn("openai", PROXY), model: "gpt-5.6" });
    expect(marked).toMatchObject({
      role: "system",
      providerOptions: { openai: { promptCacheBreakpoint: { mode: "explicit" } } },
    });

    for (const model of ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4o", "gpt-5", "unknown-model"]) {
      expect(typeof systemMessageFor({ connection: conn("openai", PROXY), model }), model).toBe("string");
    }

    for (const kind of ["deepseek", "openrouter", "ollama", "openai-compatible"] as const) {
      expect(typeof systemMessageFor({ connection: conn(kind, PROXY), model: "gpt-5.6" }), kind).toBe("string");
    }
  });

  it("leaves OpenRouter's caching to the request-body rewrite (v35)", () => {
    // The chat-completions converter never read the `cacheControl` keys this used to set.
    expect(typeof systemMessageFor({ connection: conn("openrouter", "https://openrouter.ai/api/v1"), model: "anthropic/claude-sonnet-4" })).toBe("string");
  });

  it("reaches the request body for GPT-5.6+ and omits it for gpt-4o-mini", async () => {
    const bodies56: string[] = [];
    const agent56 = new ToolLoopAgent({
      model: createOpenAI({
        apiKey: "sk-test",
        baseURL: "http://127.0.0.1:9/v1",
        fetch: capturingFetch(bodies56),
      }).chat("gpt-5.6"),
      instructions: systemMessageFor({ connection: conn("openai", PROXY), model: "gpt-5.6" }),
      tools: {},
    });
    const res56 = await agent56.stream({ prompt: "hello" });
    for await (const _ of res56.textStream) void _;
    expect(bodies56[0]).toContain('"prompt_cache_breakpoint":{"mode":"explicit"}');

    const bodies4o: string[] = [];
    const agent4o = new ToolLoopAgent({
      model: createOpenAI({
        apiKey: "sk-test",
        baseURL: "http://127.0.0.1:9/v1",
        fetch: capturingFetch(bodies4o),
      }).chat("gpt-4o-mini"),
      instructions: systemMessageFor({ connection: conn("openai", PROXY), model: "gpt-4o-mini" }),
      tools: {},
    });
    const res4o = await agent4o.stream({ prompt: "hello" });
    for await (const _ of res4o.textStream) void _;
    expect(bodies4o[0]).not.toContain("prompt_cache_breakpoint");
  });
});
