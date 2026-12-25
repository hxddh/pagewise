import { afterEach, describe, expect, it } from "vitest";
import { isStepCount, readUIMessageStream, simulateReadableStream, ToolLoopAgent, tool, type UIMessage, type UIMessageChunk } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";
import { PagewiseChatTransport } from "./pagewise-chat-transport";
import { __resetRunSteeringForTests, steerRun, subscribeReclaimedSteer } from "./agent-steering";
import { sanitizeMessagesForChat, stripStaleScreenshotParts, stripUserFileParts } from "./messages-utils";
import { pruneToolOutputsForHistory, sanitizeDanglingToolParts } from "./prune-chat-history";

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
} as never;
const finish = (unified: string) => ({ type: "finish", finishReason: { unified, raw: undefined }, logprobs: undefined, usage });
const toolStep = [
  { type: "tool-input-start", id: "c1", toolName: "echo" },
  { type: "tool-input-delta", id: "c1", delta: '{"n":3}' },
  { type: "tool-input-end", id: "c1" },
  { type: "tool-call", toolCallId: "c1", toolName: "echo", input: '{"n":3}' },
  finish("tool-calls"),
];
const answer = (text: string) => [
  { type: "text-start", id: "t1" },
  { type: "text-delta", id: "t1", delta: text },
  { type: "text-end", id: "t1" },
  finish("stop"),
];

/** A run whose model is scripted step by step; every prompt it was sent is kept. */
function scripted(steps: unknown[][], stopAfter = 5) {
  const prompts: unknown[] = [];
  let i = 0;
  const agent = new ToolLoopAgent({
    model: new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        prompts.push(prompt);
        const chunks = steps[Math.min(i++, steps.length - 1)]!;
        return { stream: simulateReadableStream({ chunks: chunks as never, chunkDelayInMs: 5 }) };
      },
    }),
    instructions: "test",
    stopWhen: isStepCount(stopAfter),
    tools: { echo: tool({ description: "echo", inputSchema: z.object({ n: z.number() }), execute: async ({ n }) => ({ got: n }) }) },
  });
  const transport = new PagewiseChatTransport({ agent, resolveModelLabel: async () => "m", resolveImagesAllowed: async () => true });
  return { transport, prompts };
}

const FIRST: UIMessage[] = [{ id: "u1", role: "user", parts: [{ type: "text", text: "What is n?" }] }];

async function run(
  transport: { sendMessages: PagewiseChatTransport["sendMessages"] },
  onChunk: (c: UIMessageChunk) => void,
  messages: UIMessage[] = FIRST,
) {
  const stream = await transport.sendMessages({
    chatId: "c",
    trigger: "submit-message",
    messageId: undefined,
    messages,
    abortSignal: new AbortController().signal,
  } as never);
  const chunks: UIMessageChunk[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    onChunk(value);
  }
  return chunks;
}

afterEach(() => __resetRunSteeringForTests());

describe("talking to a run while it works (v33, the SDK's steering)", () => {
  it("carries the reader's words into the next step, and records them where they landed", async () => {
    const { transport, prompts } = scripted([toolStep, answer("n is 3.")]);
    let sent = false;
    const chunks = await run(transport, (c) => {
      if (!sent && c.type === "tool-input-start") sent = steerRun("Use page 40 instead.");
    });
    expect(sent).toBe(true);
    expect(chunks.some((c) => c.type === "steering-message")).toBe(true);
    // The model is told in the reader's own words, as the reader's turn — no app wrapper.
    expect(JSON.stringify(prompts[1])).toContain('"role":"user","content":[{"type":"text","text":"Use page 40 instead."}]');
  });

  it("goes on past a finished answer to take a note that arrived during it", async () => {
    const { transport, prompts } = scripted([answer("n is 3."), answer("Page 40: n is 4.")]);
    let sent = false;
    await run(transport, (c) => {
      if (!sent && c.type === "text-delta") sent = steerRun("Check page 40.");
    });
    expect(prompts).toHaveLength(2);
  });

  it("asks again at once when the answer has not begun, instead of waiting for it (52.0)", async () => {
    const { transport, prompts } = scripted([answer("n is 3."), answer("Page 40: n is 4.")]);
    let sent = false;
    const chunks = await run(transport, (c) => {
      if (!sent && c.type === "start-step") sent = steerRun("Check page 40.");
    });
    expect(prompts).toHaveLength(2);
    // The first request's answer was never written: the words went in with the request made in its place.
    expect(chunks.flatMap((c) => (c.type === "text-delta" ? [c.delta] : [])).join("")).toBe("Page 40: n is 4.");
  });

  it("hands a note the run did not take back to the reader", async () => {
    const back: string[] = [];
    subscribeReclaimedSteer((t) => back.push(t));
    const { transport } = scripted([answer("n is 3.")], 1);
    let sent = false;
    await run(transport, (c) => {
      if (!sent && c.type === "text-delta") sent = steerRun("Too late?");
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(back).toEqual(["Too late?"]);
  });

  it("keeps the note in the conversation the next question is sent with", async () => {
    const { transport, prompts } = scripted([toolStep, answer("n is 3."), answer("Yes.")]);
    let sent = false;
    const chunks = await run(transport, (c) => {
      if (!sent && c.type === "tool-input-start") sent = steerRun("Use page 40 instead.");
    });
    let answered: UIMessage | undefined;
    for await (const m of readUIMessageStream({ stream: new ReadableStream({ start(c) { chunks.forEach((x) => c.enqueue(x)); c.close(); } }) })) answered = m;
    // The same clean-up a send does before the next question (useDocAgent).
    const history = sanitizeMessagesForChat(
      stripStaleScreenshotParts(stripUserFileParts(sanitizeDanglingToolParts(pruneToolOutputsForHistory([...FIRST, answered!])), true), false),
    );
    expect(history[1]!.parts.some((p) => p.type === "steering-message")).toBe(true);
    await run(transport, () => {}, [...history, { id: "u2", role: "user", parts: [{ type: "text", text: "Sure?" }] }]);
    expect(JSON.stringify(prompts[2])).toContain('"text":"Use page 40 instead."');
  });

  it("takes nothing when no run is open", () => {
    expect(steerRun("hello")).toBe(false);
  });
});

describe("room to act on a correction (Codex on #210)", () => {
  it("is given for every step that receives one, consecutive steps included", async () => {
    const { stepCeilingAfterSteering } = await import("./agent");
    // The SDK reports each step's own steering messages: one, then one again.
    let ceiling = 20;
    ceiling = stepCeilingAfterSteering(ceiling, 19, 1);
    expect(ceiling).toBe(22);
    ceiling = stepCeilingAfterSteering(ceiling, 21, 1);
    expect(ceiling).toBe(24);
    expect(stepCeilingAfterSteering(ceiling, 22, 0)).toBe(24);
  });
});
