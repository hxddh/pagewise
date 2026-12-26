import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONTEXT_TOKENS, ensureCapabilities, resolveCapabilities, usesResponsesApi } from "./capabilities";
import { clearDiscovery } from "./discovery";
import type { Connection } from "./types";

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
  declared: { vision: true, tools: false, contextTokens: 65_536, maxOutputTokens: 4096, reasoningEfforts: ["low", "high"] },
};

/** Fake endpoints by URL suffix; counts each request. */
let hits: string[] = [];
function serve(routes: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = String(input);
      hits.push(url);
      const path = Object.keys(routes).find((p) => url.endsWith(p));
      return path
        ? new Response(JSON.stringify(routes[path]), { status: 200, headers: { "content-type": "application/json" } })
        : new Response("no", { status: 404 });
    }),
  );
}

beforeEach(() => {
  hits = [];
  clearDiscovery();
});
afterEach(() => vi.unstubAllGlobals());

describe("OpenAI: the SDK catalog, then the table", () => {
  it("reads vision, tools and efforts from the catalog, context from the table", () => {
    const caps = resolveCapabilities(openai, "gpt-5.6");
    expect(caps).toMatchObject({ vision: true, tools: true, contextTokens: 1_050_000, maxOutputTokens: 128_000, verbosity: true });
    expect(caps.reasoningEfforts).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
    expect(caps.sources).toEqual({ vision: "catalog", tools: "catalog", reasoning: "catalog", context: "table" });
  });

  it("a model with no reasoning has no efforts; a dated snapshot reads its base id's limits", () => {
    const caps = resolveCapabilities(openai, "gpt-4o-2024-08-06");
    expect(caps.reasoningEfforts).toEqual([]);
    expect(caps.contextTokens).toBe(128_000);
    expect(caps.sources.context).toBe("table");
  });

  it("text verbosity is a Responses option: none on another host", () => {
    expect(resolveCapabilities(openaiProxy, "gpt-5.6").verbosity).toBe(false);
  });

  it("a model no source knows takes the defaults", () => {
    const caps = resolveCapabilities(openai, "ft:my-own-model");
    expect(caps).toMatchObject({ vision: false, tools: true, reasoningEfforts: [], contextTokens: DEFAULT_CONTEXT_TOKENS, maxOutputTokens: null });
    expect(caps.sources).toEqual({ vision: "default", tools: "default", reasoning: "default", context: "default" });
  });

  it("calls the Responses API only on api.openai.com", () => {
    expect(usesResponsesApi(openai, "gpt-5.6")).toBe(true);
    expect(usesResponsesApi(openaiProxy, "gpt-5.6")).toBe(false);
    expect(usesResponsesApi(deepseek, "deepseek-v4-flash")).toBe(false);
  });
});

describe("DeepSeek: the catalog, then the table", () => {
  it("adds 'none' to a model whose thinking can be turned off, and says it thinks by default", () => {
    const caps = resolveCapabilities(deepseek, "deepseek-v4-flash");
    expect(caps.reasoningEfforts).toEqual(["none", "low", "high", "max"]);
    expect(caps.reasoningDefaultOn).toBe(true);
    expect(caps.vision).toBe(false);
    expect(caps.contextTokens).toBe(1_000_000);
    expect(caps.sources).toMatchObject({ reasoning: "catalog", context: "table" });
  });
});

describe("OpenRouter: its /models metadata", () => {
  it("reads modalities, parameters and limits once the list is fetched", async () => {
    serve({
      "/models": {
        data: [
          {
            id: "google/gemini-2.5-flash-lite",
            context_length: 1_048_576,
            architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
            supported_parameters: ["tools", "reasoning"],
            top_provider: { max_completion_tokens: 65_536 },
          },
          { id: "deepseek/deepseek-v4", supported_parameters: ["reasoning"], reasoning: { supported_efforts: ["max", "high", "low", "none"] } },
          { id: "some/text-model", architecture: { input_modalities: ["text"] }, supported_parameters: ["verbosity"] },
        ],
      },
    });
    expect(resolveCapabilities(openrouter, "google/gemini-2.5-flash-lite").sources.vision).toBe("default");
    const caps = await ensureCapabilities(openrouter, "google/gemini-2.5-flash-lite");
    expect(caps).toMatchObject({ vision: true, tools: true, reasoningEfforts: ["low", "medium", "high"], contextTokens: 1_048_576, maxOutputTokens: 65_536 });
    expect(caps.sources).toEqual({ vision: "openrouter", tools: "openrouter", reasoning: "openrouter", context: "openrouter" });
    // The levels the model takes, where it lists them (54.0).
    expect((await ensureCapabilities(openrouter, "deepseek/deepseek-v4")).reasoningEfforts).toEqual(["none", "low", "high", "max"]);
    const other = await ensureCapabilities(openrouter, "some/text-model");
    expect(other).toMatchObject({ vision: false, tools: false, reasoningEfforts: [], verbosity: true });
    expect(hits).toHaveLength(1);
  });
});

describe("Ollama: /api/show and /api/ps", () => {
  it("reads capabilities from show, and a larger window it is loaded in from ps", async () => {
    serve({
      "/api/show": { capabilities: ["completion", "vision", "tools", "thinking"], model_info: { "qwen3.context_length": 262_144 } },
      "/api/ps": { models: [{ name: "qwen3:latest", context_length: 65_536 }] },
    });
    const caps = await ensureCapabilities(ollama, "qwen3");
    expect(caps).toMatchObject({ vision: true, tools: true, reasoningEfforts: ["none", "low", "medium", "high"], contextTokens: 65_536 });
    expect(caps.sources).toEqual({ vision: "ollama", tools: "ollama", reasoning: "ollama", context: "ollama" });
  });

  it("a window Ollama loaded the model in smaller than PageWise asks for is not the one it will run in (54.0)", async () => {
    serve({
      "/api/show": { capabilities: ["tools"], model_info: { "qwen3.context_length": 262_144 } },
      "/api/ps": { models: [{ name: "qwen3:latest", context_length: 4096 }] },
    });
    expect((await ensureCapabilities(ollama, "qwen3")).contextTokens).toBe(32_768);
  });

  it("a model not loaded runs in the Modelfile's num_ctx, else what PageWise asks for, capped by the model's own", async () => {
    serve({
      "/api/show": { capabilities: ["completion"], model_info: { "llama.context_length": 8192 } },
      "/api/ps": { models: [] },
    });
    expect((await ensureCapabilities(ollama, "small")).contextTokens).toBe(8192);
    clearDiscovery();
    serve({ "/api/show": { capabilities: ["completion"], parameters: "stop <eos>\nnum_ctx 12288\n" }, "/api/ps": { models: [] } });
    const caps = await ensureCapabilities(ollama, "tuned");
    expect(caps.contextTokens).toBe(12_288);
    expect(caps.tools).toBe(false);
  });

  it("asks ps once, and again only when asked for fresh", async () => {
    serve({ "/api/show": { capabilities: ["tools"] }, "/api/ps": { models: [] } });
    await ensureCapabilities(ollama, "qwen3");
    await ensureCapabilities(ollama, "qwen3");
    expect(hits.filter((h) => h.endsWith("/api/ps"))).toHaveLength(1);
    await ensureCapabilities(ollama, "qwen3", undefined, { fresh: true });
    expect(hits.filter((h) => h.endsWith("/api/ps"))).toHaveLength(2);
    expect(hits.filter((h) => h.endsWith("/api/show"))).toHaveLength(1);
  });

  it("an Ollama that does not answer leaves the defaults", async () => {
    serve({});
    const caps = await ensureCapabilities(ollama, "qwen3");
    expect(caps.sources).toEqual({ vision: "default", tools: "default", reasoning: "default", context: "default" });
  });
});

describe("OpenAI-compatible: what the reader declared", () => {
  it("takes the declaration whole", () => {
    const caps = resolveCapabilities(compat, "anything");
    expect(caps).toMatchObject({ vision: true, tools: false, reasoningEfforts: ["low", "high"], contextTokens: 65_536, maxOutputTokens: 4096 });
    expect(caps.sources).toEqual({ vision: "declared", tools: "declared", reasoning: "declared", context: "declared" });
  });

  it("without one, the defaults; the openai table is never read for another kind", () => {
    const caps = resolveCapabilities({ ...compat, declared: undefined }, "gpt-5.6");
    expect(caps.contextTokens).toBe(DEFAULT_CONTEXT_TOKENS);
    expect(caps.sources.context).toBe("default");
  });
});
