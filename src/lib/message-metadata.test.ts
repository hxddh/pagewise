import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import { formatDuration, stampMissingFinishedAt } from "./message-metadata";
import { createUsageMetadataTracker } from "./run-metadata";

describe("message-metadata", () => {
  it("formats durations", () => {
    expect(formatDuration(undefined)).toBe("—");
    expect(formatDuration(420)).toBe("420ms");
    expect(formatDuration(1300)).toBe("1.3s");
  });

  it("emits live step totals on finish-step", () => {
    const tracker = createUsageMetadataTracker("gpt-test");
    const mid = tracker.messageMetadata({
      part: {
        type: "finish-step",
        usage: { inputTokens: 120, outputTokens: 15 },
      },
    });
    expect(mid?.inputTokens).toBe(120);
    expect(mid?.outputTokens).toBe(15);
    expect(mid?.stepUsage).toHaveLength(1);

    tracker.onStepEnd({
      stepNumber: 0,
      toolCalls: [{ toolName: "read_pdf_page" }],
    });

    const finish = tracker.messageMetadata({
      part: {
        type: "finish",
        totalUsage: { inputTokens: 120, outputTokens: 15, totalTokens: 135 },
      },
    });
    expect(finish?.stepUsage?.[0]?.toolNames).toEqual(["read_pdf_page"]);
  });

  it("does not double-count steps in production chunk order", () => {
    // Production order: onStepEnd fires BEFORE the matching finish-step chunk.
    const tracker = createUsageMetadataTracker("gpt-test");

    // --- Step 0 ---
    tracker.onStepEnd({
      stepNumber: 0,
      usage: { inputTokens: 100, outputTokens: 20 },
      toolCalls: [{ toolName: "search_in_document" }],
    });
    const afterStep0 = tracker.messageMetadata({
      part: { type: "finish-step", usage: { inputTokens: 100, outputTokens: 20 } },
    });
    expect(afterStep0?.stepUsage).toHaveLength(1);
    expect(afterStep0?.inputTokens).toBe(100);
    expect(afterStep0?.outputTokens).toBe(20);

    // --- Step 1 ---
    tracker.onStepEnd({
      stepNumber: 1,
      usage: { inputTokens: 250, outputTokens: 90 },
      toolCalls: [{ toolName: "read_pdf_page" }],
    });
    const afterStep1 = tracker.messageMetadata({
      part: { type: "finish-step", usage: { inputTokens: 250, outputTokens: 90 } },
    });
    expect(afterStep1?.stepUsage).toHaveLength(2);

    const finish = tracker.messageMetadata({
      part: {
        type: "finish",
        totalUsage: { inputTokens: 350, outputTokens: 110, totalTokens: 460 },
      },
    });

    // Exactly one entry per real step — no doubling.
    expect(finish?.stepUsage).toHaveLength(2);
    expect(finish?.stepUsage?.[0]?.step).toBe(0);
    expect(finish?.stepUsage?.[0]?.inputTokens).toBe(100);
    expect(finish?.stepUsage?.[0]?.outputTokens).toBe(20);
    expect(finish?.stepUsage?.[0]?.toolNames).toEqual(["search_in_document"]);
    expect(finish?.stepUsage?.[1]?.step).toBe(1);
    expect(finish?.stepUsage?.[1]?.inputTokens).toBe(250);
    expect(finish?.stepUsage?.[1]?.toolNames).toEqual(["read_pdf_page"]);

    // Summed per-step tokens agree with the provider total (no ~2x inflation).
    const steps = finish?.stepUsage ?? [];
    expect(steps).toHaveLength(2);
    expect(steps.reduce((n, s) => n + (s.inputTokens ?? 0), 0)).toBe(350);
    expect(steps.reduce((n, s) => n + (s.outputTokens ?? 0), 0)).toBe(110);
  });

  it("collects per-step usage via onStepEnd", () => {
    const tracker = createUsageMetadataTracker("gpt-test");
    tracker.onStepEnd({
      stepNumber: 0,
      usage: { inputTokens: 100, outputTokens: 20 },
      toolCalls: [{ toolName: "search_in_document" }],
    });
    tracker.onStepEnd({
      stepNumber: 1,
      usage: { inputTokens: 200, outputTokens: 80 },
    });

    const finish = tracker.messageMetadata({
      part: {
        type: "finish",
        totalUsage: { inputTokens: 300, outputTokens: 100, totalTokens: 400 },
      },
    });

    expect(finish?.stepUsage).toHaveLength(2);
    expect(finish?.stepUsage?.[0]?.toolNames).toEqual(["search_in_document"]);
    expect(finish?.stepUsage?.[1]?.inputTokens).toBe(200);
  });
  it("reads cache hits where AI SDK 7 reports them", () => {
    // v7 reports cache reads under inputTokenDetails; `cachedInputTokens`
    // does not exist there, and reading it left the cached row empty forever.
    const tracker = createUsageMetadataTracker("gpt-test");
    tracker.onStepEnd({
      stepNumber: 0,
      usage: { inputTokens: 1_800, outputTokens: 20, inputTokenDetails: { cacheReadTokens: 1_472 } },
    });
    tracker.onStepEnd({ stepNumber: 1, usage: { inputTokens: 2_000, outputTokens: 30, cachedInputTokens: 900 } });
    tracker.messageMetadata({ part: { type: "finish-step", usage: { inputTokens: 1_800, outputTokens: 20 } } });
    const step = tracker.messageMetadata({
      part: { type: "finish-step", usage: { inputTokens: 2_000, outputTokens: 30 } },
    });
    expect(step?.stepUsage?.[0]?.cachedInputTokens).toBe(1_472);
    expect(step?.stepUsage?.[1]?.cachedInputTokens).toBe(900);
    expect(step?.cachedInputTokens).toBe(2_372);
  });
});

describe("stampMissingFinishedAt", () => {
  const assistant = (meta: Record<string, unknown> | undefined): UIMessage =>
    ({ id: "a1", role: "assistant", parts: [{ type: "text", text: "hi" }], ...(meta ? { metadata: meta } : {}) }) as UIMessage;

  it("stamps a started-but-unfinished assistant message", () => {
    const out = stampMissingFinishedAt([assistant({ startedAt: 1000 })], 5000);
    expect((out[0] as { metadata?: { finishedAt?: number } }).metadata?.finishedAt).toBe(5000);
  });

  it("leaves an already-finished message untouched (same reference)", () => {
    const input = [assistant({ startedAt: 1000, finishedAt: 2000 })];
    const out = stampMissingFinishedAt(input, 5000);
    expect(out).toBe(input);
    expect((out[0] as { metadata?: { finishedAt?: number } }).metadata?.finishedAt).toBe(2000);
  });

  it("ignores user messages and messages with no startedAt", () => {
    const user = { id: "u1", role: "user", parts: [{ type: "text", text: "q" }] } as UIMessage;
    const input = [user, assistant(undefined)];
    expect(stampMissingFinishedAt(input, 5000)).toBe(input);
  });
});

describe("why a run stopped (v35)", () => {
  it("records the finish part's finishReason and stoppedBy", async () => {
    const { createUsageMetadataTracker } = await import("./run-metadata");
    const tracker = createUsageMetadataTracker("m");
    tracker.reset();
    tracker.messageMetadata({ part: { type: "start" } });
    const meta = tracker.messageMetadata({
      part: { type: "finish", totalUsage: { inputTokens: 1, outputTokens: 2 }, finishReason: "length", stoppedBy: "model" },
    });
    expect(meta).toMatchObject({ finishReason: "length", stoppedBy: "model" });
  });
});

describe("what the SDK said it changed (v36)", () => {
  it("keeps each step's warnings with the answer, once each", async () => {
    const { createUsageMetadataTracker } = await import("./run-metadata");
    const tracker = createUsageMetadataTracker("m");
    tracker.reset();
    tracker.messageMetadata({ part: { type: "start" } });
    const forced = { type: "compatibility", feature: "reasoning", details: 'reasoning effort set to "none".' };
    tracker.onStepEnd({ stepNumber: 0, warnings: [forced] });
    tracker.onStepEnd({ stepNumber: 1, warnings: [forced, { type: "unsupported", feature: "topK" }] });
    const meta = tracker.messageMetadata({ part: { type: "finish", totalUsage: {} } });
    expect(meta?.warnings).toEqual(['compatibility reasoning — reasoning effort set to "none".', "unsupported topK"]);
  });
});
