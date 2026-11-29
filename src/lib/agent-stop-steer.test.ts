import { describe, expect, it } from "vitest";
import { ToolLoopAgent, tool, type StopCondition } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";
import { stopWhenFor } from "./agent";

/**
 * A steer typed in the last steps of a run raises `runMaxSteps` (+3, 30.0) so
 * the model may check what the reader asked about. The stop condition was a
 * `stepCountIs(n)` fixed in `prepareCall`, so the raise never reached it: the
 * `toolChoice: "none"` guard moved past the stop, the model called a tool on
 * the last step, and the run ended on that call with no answer (v31 R-05).
 *
 * Driven through the SDK's own loop with a model that calls a tool whenever it
 * may and writes only when it may not — the shape of a run cut off at its cap.
 */
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function eagerModel() {
  return new MockLanguageModelV4({
    doGenerate: async (options) =>
      options.toolChoice?.type === "none"
        ? { content: [{ type: "text", text: "The answer." }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] }
        : {
            content: [{ type: "tool-call", toolCallId: crypto.randomUUID(), toolName: "read", input: "{}" }],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage,
            warnings: [],
          },
  });
}

async function runWithLateSteer(stopWhen: (max: () => number) => StopCondition<any, any>[]) {
  let maxSteps = 20;
  const agent = new ToolLoopAgent({
    model: eagerModel(),
    tools: { read: tool({ inputSchema: z.object({}), execute: async () => "page text" }) },
    stopWhen: stopWhen(() => maxSteps),
    prepareStep: ({ stepNumber }) => {
      if (stepNumber === 18) maxSteps = Math.max(maxSteps, stepNumber + 3); // the steer lands
      return stepNumber >= maxSteps - 1 ? { toolChoice: "none" } : {};
    },
  });
  return agent.generate({ prompt: "Summarise the document." });
}

describe("a steer in the last steps of a run (v31 R-05)", () => {
  it("still ends the run with an answer", async () => {
    const result = await runWithLateSteer(stopWhenFor);
    expect(result.steps).toHaveLength(21);
    expect(result.text).toBe("The answer.");
  });

  it("ended answerless with a step count fixed at prepareCall (the old rule)", async () => {
    const { stepCountIs } = await import("ai");
    const result = await runWithLateSteer((max) => [stepCountIs(max())]);
    expect(result.text).toBe("");
  });
});
