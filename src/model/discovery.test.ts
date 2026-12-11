import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearDiscovery,
  contextFromPs,
  fetchOllamaPs,
  fetchOllamaShow,
  listModels,
  ollamaApiRoot,
  openRouterModelInfo,
  parseOllamaTags,
  parseOpenAiModels,
  parseOpenRouterModels,
} from "./discovery";
import type { Connection } from "./types";

const openrouter: Connection = { id: "c_router01", kind: "openrouter", label: "OpenRouter", baseURL: "https://openrouter.ai/api/v1" };
const ollama: Connection = { id: "c_local001", kind: "ollama", label: "Ollama", baseURL: "http://localhost:11434/v1" };
const compat: Connection = { id: "c_compat01", kind: "openai-compatible", label: "Lab", baseURL: "https://llm.example.test/v1/" };

let requests: Array<{ url: string; method: string; body?: string }> = [];

function serve(routes: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
      const path = Object.keys(routes).find((p) => url.endsWith(p));
      if (!path) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(routes[path]), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
}

beforeEach(() => {
  requests = [];
  clearDiscovery();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parsing", () => {
  it("lists OpenAI's language models only, by the SDK catalog and the name", () => {
    const body = { data: [{ id: "gpt-5.6" }, { id: "text-embedding-3-small" }, { id: "dall-e-3" }, { id: "tts-1" }, { id: "my-finetune" }, { id: "" }] };
    expect(parseOpenAiModels(body, "openai").map((m) => m.id)).toEqual(["gpt-5.6", "my-finetune"]);
  });

  it("lists every other kind's /models except embedding names", () => {
    const body = { data: [{ id: "deepseek-v4-flash" }, { id: "nomic-embed-text" }, { id: "dall-e-3" }] };
    expect(parseOpenAiModels(body, "openai-compatible").map((m) => m.id)).toEqual(["deepseek-v4-flash", "dall-e-3"]);
    expect(parseOpenAiModels("nonsense", "deepseek")).toEqual([]);
  });

  it("keeps OpenRouter models that answer in text, with their metadata", () => {
    const { models, info } = parseOpenRouterModels({
      data: [
        { id: "openai/gpt-4o-mini", name: "GPT-4o mini", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } },
        { id: "openai/text-embedding-3", architecture: { output_modalities: ["embeddings"] } },
        { id: "black-forest/flux", architecture: { output_modalities: ["image"] } },
        { id: "plain/model" },
      ],
    });
    expect(models).toEqual([{ id: "openai/gpt-4o-mini", name: "GPT-4o mini" }, { id: "plain/model" }]);
    expect(info.get("openai/gpt-4o-mini")?.architecture?.input_modalities).toContain("image");
  });

  it("lists Ollama's installed models without embedding models", () => {
    expect(
      parseOllamaTags({
        models: [
          { name: "qwen3:8b", details: { families: ["qwen3"] } },
          { name: "nomic-embed-text:latest" },
          { name: "bge-m3:latest", details: { families: ["bert"] } },
          { model: "llava:7b" },
        ],
      }).map((m) => m.id),
    ).toEqual(["qwen3:8b", "llava:7b"]);
  });

  it("finds a loaded model's running window in /api/ps, with or without :latest", () => {
    const ps = [{ name: "qwen3:latest", model: "qwen3:latest", context_length: 8192 }, { name: "llava:7b", context_length: 4096 }];
    expect(contextFromPs(ps, "qwen3")).toBe(8192);
    expect(contextFromPs(ps, "LLAVA:7b")).toBe(4096);
    expect(contextFromPs(ps, "mistral")).toBeUndefined();
    expect(contextFromPs(null, "qwen3")).toBeUndefined();
  });

  it("finds Ollama's API root under its OpenAI-compatible base URL", () => {
    expect(ollamaApiRoot("http://localhost:11434/v1/")).toBe("http://localhost:11434");
  });
});

describe("fetching", () => {
  it("asks {baseURL}/models once a session, sorted, and again on refresh", async () => {
    serve({ "/v1/models": { data: [{ id: "zeta" }, { id: "alpha" }] } });
    expect((await listModels(compat)).map((m) => m.id)).toEqual(["alpha", "zeta"]);
    await listModels(compat);
    expect(requests.map((r) => r.url)).toEqual(["https://llm.example.test/v1/models"]);
    await listModels(compat, { refresh: true });
    expect(requests).toHaveLength(2);
  });

  it("keeps OpenRouter's metadata from its list", async () => {
    serve({ "/models": { data: [{ id: "google/gemini-2.5-flash-lite", context_length: 1_048_576, supported_parameters: ["tools"] }] } });
    await listModels(openrouter);
    expect(openRouterModelInfo("c_router01", "google/gemini-2.5-flash-lite")?.context_length).toBe(1_048_576);
  });

  it("asks Ollama's own API for tags, show and ps", async () => {
    serve({
      "/api/tags": { models: [{ name: "qwen3:8b" }] },
      "/api/show": { capabilities: ["completion", "tools"] },
      "/api/ps": { models: [{ name: "qwen3:8b", context_length: 4096 }] },
    });
    expect((await listModels(ollama)).map((m) => m.id)).toEqual(["qwen3:8b"]);
    expect(await fetchOllamaShow(ollama, "qwen3:8b")).toEqual({ capabilities: ["completion", "tools"] });
    expect(await fetchOllamaPs(ollama)).toEqual([{ name: "qwen3:8b", context_length: 4096 }]);
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET http://localhost:11434/api/tags",
      "POST http://localhost:11434/api/show",
      "GET http://localhost:11434/api/ps",
    ]);
    expect(JSON.parse(requests[1]!.body!)).toEqual({ model: "qwen3:8b" });
  });

  it("throws a list request's HTTP error for the caller to word", async () => {
    serve({});
    await expect(listModels(compat)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("an Ollama that does not answer show or ps reads as null, never throws", async () => {
    serve({});
    expect(await fetchOllamaShow(ollama, "qwen3")).toBeNull();
    expect(await fetchOllamaPs(ollama)).toBeNull();
  });
});
