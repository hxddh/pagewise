import { describe, expect, it } from "vitest";
import { createAnswerUsageCollector, tokensOf, unsupportedLines } from "./usage";

describe("tokensOf", () => {
  it("reads input, output, cache reads and reasoning tokens from the SDK's totalUsage", () => {
    expect(
      tokensOf({
        inputTokens: 1200,
        outputTokens: 300,
        totalTokens: 1500,
        inputTokenDetails: { cacheReadTokens: 1024 },
        outputTokenDetails: { reasoningTokens: 120 },
      }),
    ).toEqual({ inputTokens: 1200, outputTokens: 300, cacheReadTokens: 1024, reasoningTokens: 120 });
  });

  it("leaves out what was not reported, and zero cache or reasoning", () => {
    expect(tokensOf(undefined)).toEqual({});
    expect(tokensOf({ inputTokens: 10, inputTokenDetails: { cacheReadTokens: 0 }, outputTokenDetails: { reasoningTokens: 0 } })).toEqual({
      inputTokens: 10,
    });
    expect(tokensOf({ inputTokens: Number.NaN, outputTokens: -1 })).toEqual({});
  });
});

describe("unsupportedLines", () => {
  it("one line per unsupported setting, with what the provider said, once each", () => {
    expect(
      unsupportedLines([
        { type: "unsupported", feature: "reasoning", details: "this model does not reason" },
        { type: "unsupported", feature: "reasoning", details: "this model does not reason" },
        { type: "other", message: "ignored" },
        { type: "unsupported", feature: "temperature" },
      ]),
    ).toEqual(["reasoning — this model does not reason", "temperature"]);
  });
});

describe("createAnswerUsageCollector", () => {
  it("keeps the last step's model, every step's warnings, and the run's totals", () => {
    const c = createAnswerUsageCollector();
    c.step({ response: { modelId: "gpt-5.6-2026-10-01" }, warnings: [{ type: "unsupported", feature: "textVerbosity" }] });
    c.step({ response: { modelId: "gpt-5.6-2026-11-01" }, warnings: [] });
    const done = c.finish({ totalUsage: { inputTokens: 5, outputTokens: 7 }, finishReason: "length" });
    expect(done).toEqual({
      modelId: "gpt-5.6-2026-11-01",
      inputTokens: 5,
      outputTokens: 7,
      finishReason: "length",
      unsupported: ["textVerbosity"],
    });
    expect(c.snapshot()).toEqual(done);
    c.reset();
    expect(c.snapshot()).toEqual({});
  });
});
