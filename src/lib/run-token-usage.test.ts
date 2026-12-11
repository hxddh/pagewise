import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendRunWarning,
  createUsageMetadataTracker,
  lastStepInputTokens,
  noteRunWarnings,
  runInputTokens,
} from "./message-metadata";
import { keepTokensFor } from "./agent";

/**
 * Real token counts (AI SDK 7.1.3's `tokenUsage()`) and local step-error notes (42.x).
 */

describe("the run's provider-reported usage", () => {
  it("records each step's real input tokens, and forgets them with the next run", () => {
    const tracker = createUsageMetadataTracker("m");
    tracker.reset();
    expect(lastStepInputTokens()).toBeUndefined();
    tracker.onStepEnd({ stepNumber: 0, usage: { inputTokens: 4_000, outputTokens: 50 } });
    tracker.onStepEnd({ stepNumber: 1, usage: { inputTokens: 9_500, outputTokens: 80, inputTokenDetails: { cacheReadTokens: 3_900 } } });
    expect(lastStepInputTokens()).toBe(9_500);
    expect(runInputTokens().map((r) => [r.stepNumber, r.inputTokens])).toEqual([[0, 4_000], [1, 9_500]]);
    // A provider that reports nothing leaves no record: the estimate stands.
    tracker.onStepEnd({ stepNumber: 2, usage: {} });
    expect(runInputTokens()).toHaveLength(2);
    createUsageMetadataTracker("m").reset();
    expect(lastStepInputTokens()).toBeUndefined();
  });

  it("halves the compaction window once the provider says the context is filling", () => {
    expect(keepTokensFor(40_000, undefined, 100_000)).toBe(40_000);
    expect(keepTokensFor(40_000, 60_000, 100_000)).toBe(40_000);
    expect(keepTokensFor(40_000, 80_000, 100_000)).toBe(20_000);
  });
});

describe("step errors are noted locally (42.x)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("./settings");
    vi.resetModules();
  });

  it("appendRunWarning adds to the run's notes without repeating one", () => {
    const tracker = createUsageMetadataTracker("m");
    tracker.reset();
    noteRunWarnings(["ollama window"]);
    appendRunWarning("step 1 failed — boom");
    appendRunWarning("step 1 failed — boom");
    const finish = tracker.messageMetadata({ part: { type: "finish", totalUsage: {} } });
    expect(finish?.warnings).toEqual(["ollama window", "step 1 failed — boom"]);
  });

  it("the agent's onStepError routes a failed step to those notes, not to the network", async () => {
    vi.resetModules();
    const store = await import("../model/store");
    store.__resetModelStoreForTests({
        version: 1,
        connections: [{ id: "c_custom01", kind: "openai-compatible", label: "Custom", baseURL: "https://llm.example.test/v1", declared: { vision: false, tools: true, contextTokens: 32768, reasoningEfforts: [] } }],
        roles: { assistant: { connection: "c_custom01", model: "m", reasoning: "auto", verbosity: "auto" }, vision: null, quick: null },
    });
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ error: { message: "model overloaded" } }), { status: 400, headers: { "content-type": "application/json" } });
    }));
    const meta = await import("./message-metadata");
    const tracker = meta.createUsageMetadataTracker("m");
    tracker.reset();
    const { createDocAgent } = await import("./agent");
    const res = await createDocAgent().stream({ prompt: [{ role: "user", content: "q" }] } as never).catch(() => null);
    if (res) for await (const _ of res.fullStream) void _;
    const finish = tracker.messageMetadata({ part: { type: "finish", totalUsage: {} } });
    expect(finish?.warnings?.some((w) => /^step 0 failed — .*model overloaded/.test(w))).toBe(true);
    // Only the model's own endpoint was called.
    expect(urls.every((u) => u.startsWith("https://llm.example.test/"))).toBe(true);
  });
});
