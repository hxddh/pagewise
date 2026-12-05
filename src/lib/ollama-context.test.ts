import { afterEach, describe, expect, it, vi } from "vitest";
import { contextFromPs, ollamaApiRoot, ollamaContextWarning, probeOllamaContext } from "./ollama-context";
import { runTokenBudget } from "./model-capabilities";
import { DEFAULT_SETTINGS, type LlmSettings } from "./types";

const ps = { models: [{ name: "qwen2.5:3b", model: "qwen2.5:3b", context_length: 4096 }] };

describe("Ollama's real context window", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("finds the API root under an OpenAI-compatible base URL", () => {
    expect(ollamaApiRoot("http://localhost:11434/v1/")).toBe("http://localhost:11434");
    expect(ollamaApiRoot("http://box:11434")).toBe("http://box:11434");
  });

  it("reads the running window, with or without :latest", () => {
    expect(contextFromPs(ps, "qwen2.5:3b")).toBe(4096);
    expect(contextFromPs({ models: [{ name: "llama3:latest", context_length: 8192 }] }, "llama3")).toBe(8192);
    expect(contextFromPs({ models: [] }, "qwen2.5:3b")).toBeUndefined();
    expect(contextFromPs(null, "qwen2.5:3b")).toBeUndefined();
  });

  it("sizes the reading budget to it and says when it is too small", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(ps), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const settings = { ...DEFAULT_SETTINGS, provider: "ollama", model: "qwen2.5:3b", baseURL: "http://localhost:11434/v1" } as LlmSettings;
    expect(await probeOllamaContext(settings)).toBe(4096);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("http://localhost:11434/api/ps");
    expect(runTokenBudget("ollama", "qwen2.5:3b")).toBe(Math.floor(4096 * 0.55));
    expect(ollamaContextWarning("qwen2.5:3b", 4096)).toMatch(/4096-token window.*OLLAMA_CONTEXT_LENGTH/);
    expect(ollamaContextWarning("qwen2.5:3b", 32768)).toBeNull();
    expect(ollamaContextWarning("qwen2.5:3b", undefined)).toBeNull();
  });

  it("never throws when Ollama does not answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const settings = { ...DEFAULT_SETTINGS, provider: "ollama", model: "other:7b" } as LlmSettings;
    await expect(probeOllamaContext(settings)).resolves.toBeUndefined();
  });
});
