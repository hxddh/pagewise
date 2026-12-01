import { describe, expect, it, vi } from "vitest";
import { isStepCount, simulateReadableStream, ToolLoopAgent } from "ai";
import { MockLanguageModelV4 } from "ai/test";

const verdict = vi.hoisted(() => ({ problems: [] as unknown[], calls: 0 }));
vi.mock("./run-citation-check", async (orig) => ({
  ...(await orig<object>()),
  citationProblems: async () => (verdict.calls++, verdict.problems),
}));
vi.mock("./doc-cache", async (orig) => {
  const actual = await orig<typeof import("./doc-cache")>();
  return { docCache: Object.assign(Object.create(actual.docCache), { get: () => ({ kind: "pdf", totalPages: 5, path: "/d.pdf" }) }) };
});

import { PagewiseChatTransport } from "./pagewise-chat-transport";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } } as never;
const answer = (text: string) => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
  { type: "finish", finishReason: { unified: "stop", raw: undefined }, logprobs: undefined, usage },
];

async function runOnce(steps: unknown[][], stopWhen: unknown = isStepCount(5)) {
  const prompts: unknown[] = [];
  let i = 0;
  const agent = new ToolLoopAgent({
    model: new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        prompts.push(prompt);
        return { stream: simulateReadableStream({ chunks: steps[Math.min(i++, steps.length - 1)] as never }) };
      },
    }),
    instructions: "test",
    stopWhen: stopWhen as never,
  });
  const transport = new PagewiseChatTransport({ agent: agent as never, resolveModelLabel: async () => "m", resolveProvider: async () => "openai" });
  const { beginAgentMessage } = await import("./agent-view-context");
  beginAgentMessage({ path: "/d.pdf", docName: "d.pdf", viewingPage: 1, totalPages: 5, userText: "q", includeViewingPage: false, selection: null });
  const stream = await transport.sendMessages({
    chatId: "c", trigger: "submit-message", messageId: undefined, abortSignal: new AbortController().signal,
    messages: [{ id: "u", role: "user", parts: [{ type: "text", text: "q" }] }],
  } as never);
  const chunks: Array<{ type: string; id?: string }> = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value as never);
  }
  return { prompts, chunks };
}

describe("an answer whose quotes do not hold (v33)", () => {
  it("gets one step, in the same run, to correct them — and is checked once", async () => {
    verdict.calls = 0;
    verdict.problems = [{ raw: '〔p3 "x"〕', why: "not on the page" }];
    const { prompts, chunks } = await runOnce([answer('Fee is $500.〔p3 "x"〕'), answer('Corrected: $350.〔p3 "y"〕')]);
    expect(verdict.calls, "check ran").toBe(1);
    expect(prompts).toHaveLength(2);
    expect(JSON.stringify(prompts[1])).toContain("Citation check");
    expect(chunks.some((c) => c.type === "steering-message" && String(c.id).startsWith("citation-check"))).toBe(true);
    expect(verdict.calls).toBe(1);
  });

  it("is taken even when the answer used the run's last step (Codex on #212)", async () => {
    verdict.calls = 0;
    verdict.problems = [{ raw: '〔p3 "x"〕', why: "not on the page" }];
    const { stopWhenFor } = await import("./agent");
    const { correctionStepsGranted } = await import("./agent-steering");
    const { prompts } = await runOnce(
      [answer('Fee is $500.〔p3 "x"〕'), answer("Corrected.")],
      stopWhenFor(() => 1 + correctionStepsGranted()),
    );
    expect(prompts).toHaveLength(2);
  });

  it("ends as written when every quote holds", async () => {
    verdict.calls = 0;
    verdict.problems = [];
    const { prompts } = await runOnce([answer('Fee is $350.〔p3 "y"〕')]);
    expect(prompts).toHaveLength(1);
  });
});
