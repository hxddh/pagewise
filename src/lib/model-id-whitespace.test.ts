import { describe, expect, it, vi, afterEach } from "vitest";
import { streamText } from "ai";
import { resolveModel } from "./llm";
import type { LlmSettings } from "./types";

/**
 * A model id typed into the custom-model box with a stray space/newline is
 * stored verbatim (normalizeProfile does not trim `model`; only `visionModel`)
 * and sent to the provider verbatim by resolveModel — while the UI label
 * (resolveModelLabel) and every capability check trim it. Provider answers 404
 * "model not found" for a model the settings show as configured correctly.
 */
afterEach(() => vi.unstubAllGlobals());

async function bodyFor(settings: LlmSettings): Promise<Record<string, unknown>> {
  let body: Record<string, unknown> = {};
  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    return new Response(
      JSON.stringify({
        id: "x",
        object: "chat.completion",
        created: 0,
        model: "m",
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  const { generateText } = await import("ai");
  await generateText({ model: resolveModel(settings), prompt: "hi" });
  void streamText;
  return body;
}

describe("model id whitespace", () => {
  it("sends a trimmed model id to the provider", async () => {
    const body = await bodyFor({
      provider: "openai",
      model: "gpt-4o-mini ",
      apiKey: "sk-test",
      baseURL: "",
      thinkingEnabled: false,
    } as unknown as LlmSettings);
    expect(body.model).toBe("gpt-4o-mini");
  });

  it("custom provider: pasted model id with trailing newline is trimmed", async () => {
    const body = await bodyFor({
      provider: "custom",
      model: "my-model\n",
      apiKey: "sk-test",
      baseURL: "https://example.test/v1",
      thinkingEnabled: false,
    } as unknown as LlmSettings);
    expect(body.model).toBe("my-model");
  });
});

import { __resetSettingsStoreForTests, saveProviderProfile, loadSettings, setActiveProvider } from "./settings";

describe("model id whitespace survives save", () => {
  afterEach(() => __resetSettingsStoreForTests());
  it("stores the custom model id trimmed (visionModel is, model is not)", async () => {
    const keys = new Map<string, string>();
    __resetSettingsStoreForTests({
      keychain: {
        get: async (p: string) => keys.get(p) ?? "",
        set: async (p: string, k: string) => void keys.set(p, k),
      },
    } as never);
    await saveProviderProfile("openrouter", { model: "anthropic/claude-sonnet-4 ", visionModel: " google/gemini-2.5-flash-lite " }, "sk-or");
    await setActiveProvider("openrouter");
    const s = await loadSettings();
    expect(s.model).toBe("anthropic/claude-sonnet-4");
  });
});
