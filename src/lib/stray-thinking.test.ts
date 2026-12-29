import { readUIMessageStream, streamText, toUIMessageStream, wrapLanguageModel } from "ai";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { expect, it } from "vitest";
import { textRecovery } from "../model/text-recovery";
import { answerOfStep, transcriptOf } from "./stray-thinking";
import { resolveStreamingTransform } from "./stream-transform";

it("reaches the transcript and the citation check as thinking, through the SDK (57.0)", async () => {
  const reply = ["The term is on page 3.", "\n</thi", "nk>\n\nIt is 36", " months."];
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "stream-start" as const, warnings: [] },
          { type: "text-start" as const, id: "0" },
          ...reply.map((delta) => ({ type: "text-delta" as const, id: "0", delta })),
          { type: "text-end" as const, id: "0" },
          { type: "finish" as const, finishReason: { unified: "stop" as const, raw: "stop" }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } },
        ],
      }),
    }),
  });
  let step = "";
  const result = streamText({
    model: wrapLanguageModel({ model, middleware: textRecovery }),
    prompt: "How long is the term?",
    experimental_transform: resolveStreamingTransform(),
    onStepEnd: (s) => void (step = answerOfStep(s)),
  });
  let last: { parts: Array<{ type: string; text?: string }> } = { parts: [] };
  for await (const m of readUIMessageStream({ stream: toUIMessageStream({ stream: result.stream }) })) last = structuredClone(m);
  const read = transcriptOf([last])[0]!;
  const of = (type: string) => read.parts.flatMap((p) => (p.type === type ? [p.text] : []));
  expect(of("text")).toEqual(["It is 36 months."]);
  expect(of("reasoning")).toEqual(["The term is on page 3.\n"]);
  expect(step).toBe("It is 36 months.");
  // One object for one message: a transcript that did not change draws nothing again.
  expect(transcriptOf([last])[0]).toBe(read);
  const plain = [{ parts: [{ type: "text", text: "a" }] }];
  expect(transcriptOf(plain)).toBe(plain);
});
