import { afterEach, describe, expect, it, vi } from "vitest";
import { stepCountIs, streamText, tool } from "ai";
import { z } from "zod";
import { resolveModel } from "./llm";
import type { LlmSettings } from "./types";

/**
 * Native reasoning for every provider (42.x). DeepSeek goes through
 * `@ai-sdk/deepseek`; OpenRouter, Ollama and custom endpoints through
 * `@ai-sdk/openai-compatible`. Until then all four used the OpenAI chat model,
 * whose chunk schema drops `reasoning_content`, so none of them ever showed
 * the reader a reasoning part. These tests stub the network with an SSE stream.
 */

afterEach(() => vi.unstubAllGlobals());

const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

const REASONING_ANSWER =
  chunk({ role: "assistant", reasoning_content: "Let me think" }) +
  chunk({ reasoning_content: " about it." }) +
  chunk({ content: "Answer." }) +
  chunk({}, "stop") +
  "data: [DONE]\n\n";

function stubFetch(...replies: string[]) {
  const bodies: Array<Record<string, unknown>> = [];
  const urls: string[] = [];
  let n = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      urls.push(String(url));
      bodies.push(JSON.parse(String(init?.body)));
      const sse = replies[Math.min(n, replies.length - 1)]!;
      n += 1;
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    }),
  );
  return { bodies, urls };
}

const settingsFor = (provider: LlmSettings["provider"], model: string, baseURL = ""): LlmSettings =>
  ({ provider, model, apiKey: "sk-test", baseURL, thinkingEnabled: true, connectionVerified: true }) as LlmSettings;

const PATHS: Array<[string, LlmSettings, RegExp]> = [
  ["deepseek", settingsFor("deepseek", "deepseek-v4-flash"), /api\.deepseek\.com\/chat\/completions$/],
  ["openrouter", settingsFor("openrouter", "deepseek/deepseek-v4-pro"), /openrouter\.ai\/api\/v1\/chat\/completions$/],
  ["ollama", settingsFor("ollama", "qwen3:8b"), /localhost:11434\/v1\/chat\/completions$/],
  ["custom", settingsFor("custom", "my-reasoner", "https://llm.example.test/v1"), /llm\.example\.test\/v1\/chat\/completions$/],
];

describe("reasoning_content streams as reasoning on every non-OpenAI provider", () => {
  for (const [name, settings, url] of PATHS) {
    it(`${name}: yields reasoning parts and the answer`, async () => {
      const { urls } = stubFetch(REASONING_ANSWER);
      const r = streamText({ model: resolveModel(settings), prompt: "q" });
      const types: string[] = [];
      let reasoning = "";
      for await (const p of r.fullStream) {
        types.push(p.type);
        if (p.type === "reasoning-delta") reasoning += p.text;
      }
      expect(urls[0]).toMatch(url);
      expect(types).toContain("reasoning-start");
      expect(reasoning).toBe("Let me think about it.");
      expect(await r.text).toBe("Answer.");
    });
  }

  it("openrouter: reads the `reasoning` delta field OpenRouter also uses", async () => {
    stubFetch(chunk({ role: "assistant", reasoning: "routed thought" }) + chunk({ content: "ok" }) + chunk({}, "stop") + "data: [DONE]\n\n");
    const r = streamText({ model: resolveModel(settingsFor("openrouter", "anthropic/claude-sonnet-4")), prompt: "q" });
    expect(await r.reasoningText).toBe("routed thought");
  });
});

const TOOL_CALL_STEP =
  chunk({ role: "assistant", reasoning_content: "I should read page 2." }) +
  chunk({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: '{"page":2}' } }] }) +
  chunk({}, "tool_calls") +
  "data: [DONE]\n\n";

const tools = { read: tool({ description: "read", inputSchema: z.object({ page: z.number() }), execute: async () => "page text" }) };

describe("reasoning is replayed within a tool-calling turn, as DeepSeek's API requires", () => {
  for (const [name, settings] of [
    ["deepseek provider", settingsFor("deepseek", "deepseek-v4-pro")],
    ["custom DeepSeek", settingsFor("custom", "deepseek-v4-pro", "https://llm.example.test/v1")],
    ["OpenRouter DeepSeek", settingsFor("openrouter", "deepseek/deepseek-v4-pro")],
  ] as const) {
    it(`${name}: the step after a tool call carries the step's reasoning_content`, async () => {
      const { bodies } = stubFetch(TOOL_CALL_STEP, REASONING_ANSWER);
      const r = streamText({ model: resolveModel(settings), prompt: "q", tools, stopWhen: stepCountIs(3) });
      await r.consumeStream();
      expect(bodies).toHaveLength(2);
      const assistant = (bodies[1]!.messages as Array<Record<string, unknown>>).find((m) => m.role === "assistant")!;
      expect(assistant.tool_calls).toBeDefined();
      expect(assistant.reasoning_content).toBe("I should read page 2.");
    });
  }

  it("deepseek provider: an earlier turn's reasoning is not replayed (history drops it before the request)", async () => {
    const { bodies } = stubFetch(REASONING_ANSWER);
    // What `prepareHistoryForModel` leaves of an earlier turn: no reasoning part.
    const r = streamText({
      model: resolveModel(settingsFor("deepseek", "deepseek-v4-pro")),
      messages: [
        { role: "user", content: "earlier" },
        { role: "assistant", content: [{ type: "text", text: "earlier answer" }] },
        { role: "user", content: "now" },
      ],
    });
    await r.consumeStream();
    const earlier = (bodies[0]!.messages as Array<Record<string, unknown>>)[1]!;
    // DeepSeek V4 wants the field on every assistant turn; empty costs nothing.
    expect(earlier.reasoning_content ?? "").toBe("");
  });
});
