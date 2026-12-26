import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateText, streamText, tool } from "ai";
import { z } from "zod";
import { formatLlmError } from "../lib/llm-errors";
import { toOllamaChat } from "./ollama-chat";
import { __resetProvidersForTests, languageModel } from "./registry";
import type { Connection } from "./types";

const ollama: Connection = { id: "c_local001", kind: "ollama", label: "Ollama", baseURL: "http://localhost:11434/v1" };
const model = () => languageModel({ connection: ollama, model: "qwen3" });

/** `/api/chat` as it streams: a line per word, cut into network chunks that split lines. */
function ndjson(lines: unknown[], cut = 37): Response {
  const bytes = new TextEncoder().encode(lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += cut) chunks.push(bytes.slice(i, i + cut));
  return new Response(new ReadableStream({ start: (c) => (chunks.forEach((x) => c.enqueue(x)), c.close()) }), {
    headers: { "content-type": "application/x-ndjson" },
  });
}
const said = (message: object, rest: object = {}) => ({ model: "qwen3", created_at: "2026-12-26T00:00:00Z", message: { role: "assistant", content: "", ...message }, done: false, ...rest });
const done = (rest: object = {}) => said({}, { done: true, done_reason: "stop", prompt_eval_count: 9_000, eval_count: 12, ...rest });

beforeEach(() => __resetProvidersForTests());
afterEach(() => vi.unstubAllGlobals());

describe("a request, as /api/chat takes it", () => {
  it("carries the conversation: tool calls and their results, thinking, images", () => {
    const body = toOllamaChat(
      {
        model: "qwen3",
        stream: true,
        max_tokens: 8192,
        reasoning_effort: "high",
        tools: [{ type: "function", function: { name: "read", parameters: {} } }],
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: [{ type: "text", text: "what is this" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
          { role: "assistant", content: null, reasoning_content: "page 3", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: '{"pages":"3"}' } }] },
          { role: "tool", tool_call_id: "c1", content: "--- Page 3 ---" },
        ],
      },
      32_768,
    );
    expect(body.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "what is this", images: ["AAAA"] },
      { role: "assistant", content: "", thinking: "page 3", tool_calls: [{ function: { name: "read", arguments: { pages: "3" } } }] },
      { role: "tool", content: "--- Page 3 ---", tool_name: "read" },
    ]);
    expect(body).toMatchObject({ stream: true, think: "high", options: { num_ctx: 32_768, num_predict: 8192 } });
    expect(body.tools).toHaveLength(1);
    expect(toOllamaChat({ model: "m", messages: [], reasoning_effort: "none" }, 1).think).toBe(false);
    expect(toOllamaChat({ model: "m", messages: [] }, 1)).not.toHaveProperty("think");
  });
});

describe("its answer, as the SDK reads it", () => {
  it("streams thinking, words, usage and why it stopped", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ndjson([said({ thinking: "let me " }), said({ thinking: "see" }), said({ content: "三十六" }), said({ content: "个月" }), done({ done_reason: "length" })])));
    const r = streamText({ model: model(), prompt: "q" });
    await r.consumeStream();
    expect(await r.text).toBe("三十六个月");
    expect(await r.reasoningText).toBe("let me see");
    expect(await r.finishReason).toBe("length");
    expect(await r.usage).toMatchObject({ inputTokens: 9_000, outputTokens: 12 });
  });

  it("streams several tool calls apart", async () => {
    const call = (pages: string) => said({ tool_calls: [{ function: { name: "read", arguments: { pages } } }] });
    vi.stubGlobal("fetch", vi.fn(async () => ndjson([call("3"), call("4"), done()])));
    const r = streamText({ model: model(), prompt: "q", tools: { read: tool({ inputSchema: z.object({ pages: z.string() }) }) } });
    await r.consumeStream();
    expect((await r.toolCalls).map((c) => c.input)).toEqual([{ pages: "3" }, { pages: "4" }]);
    expect(await r.finishReason).toBe("tool-calls");
  });

  it("an error, before the stream or in it, keeps Ollama's words", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "qwen3 does not support tools" }, { status: 400 })));
    const err = await generateText({ model: model(), prompt: "q", maxRetries: 0 }).catch((e: unknown) => e);
    expect(formatLlmError(err)).toContain("can’t use tools");
    vi.stubGlobal("fetch", vi.fn(async () => ndjson([said({ content: "a" }), { error: "llama runner process has terminated" }])));
    const errors: unknown[] = [];
    await streamText({ model: model(), prompt: "q", maxRetries: 0, onError: ({ error }) => void errors.push(error) }).consumeStream();
    expect(errors.map((e) => formatLlmError(e)).join()).toContain("llama runner process has terminated");
  });
});
