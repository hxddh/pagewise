import { tool, ToolLoopAgent } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { asSchema } from "ai";
import { tellUnknownArguments } from "./unknown-args";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const read = () =>
  tool({
    description: "read",
    inputSchema: z.object({ pages: z.union([z.number(), z.string()]).optional(), label: z.string().optional() }),
    execute: async (input) => {
      if (input.pages === undefined && !input.label) throw new Error("Say what to read.");
      return { got: input };
    },
    toModelOutput: ({ output }) => ({ type: "text", value: `read ${JSON.stringify((output as { got: unknown }).got)}` }),
  });
const look = () => tool({ description: "look", inputSchema: z.object({ page: z.number() }), execute: async function* ({ page }) { yield { page, done: false }; yield { page, done: true }; } });

/** What the model is sent for one call, through the SDK's own loop. */
async function sent(toolName: string, input: object): Promise<string> {
  const model = new MockLanguageModelV4({
    doGenerate: [
      { content: [{ type: "tool-call", toolCallId: "c", toolName, input: JSON.stringify(input) }], finishReason: { unified: "tool-calls", raw: "" }, usage, warnings: [] },
      { content: [{ type: "text", text: "ok" }], finishReason: { unified: "stop", raw: "" }, usage, warnings: [] },
    ] as never,
  });
  await new ToolLoopAgent({ model, tools: tellUnknownArguments({ read: read(), look: look() }) }).generate({ prompt: "q" });
  return JSON.stringify(model.doGenerateCalls[1]!.prompt.at(-1));
}

/** 56.0: a key the schema does not have was dropped without a word to the model. */
describe("an argument the tool does not take", () => {
  it("reads `page` as `pages`, unless pages are given too", async () => {
    expect(await sent("read", { page: 2 })).toContain('read {\\"pages\\":2}');
    expect(await sent("read", { page: 2 })).not.toContain("Ignored");
    expect(await sent("read", { page: 2, pages: 5 })).toContain("Ignored: page (read takes pages, label)");
  });

  it("is named after the result, or in the error", async () => {
    const said = await sent("read", { pages: 1, chapter: "Two" });
    expect(said).toContain('read {\\"pages\\":1}\\nIgnored: chapter (read takes pages, label)');
    expect(await sent("read", { page_number: 3 })).toContain("Say what to read. Ignored: page_number (read takes pages, label).");
    expect(await sent("look", { page: 1, zoom: 2 })).toContain('"done":true,"ignoredArguments":"zoom (look takes page)"');
  });

  it("says nothing of a call that has none, and leaves the definition as it was", async () => {
    expect(await sent("look", { page: 1 })).not.toContain("gnored");
    const wrapped = tellUnknownArguments({ read: read() });
    expect(await asSchema(wrapped.read.inputSchema).jsonSchema).toEqual(await asSchema(read().inputSchema).jsonSchema);
    expect((await asSchema(wrapped.read.inputSchema).validate!({ pages: [] as never })).success).toBe(false);
  });
});
