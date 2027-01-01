import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const PAGES = vi.hoisted(() => [
  "Preamble. This agreement is between the licensor and the licensee.",
  "Patents, the second part. The licensor grants the licensee every patent needed to use the work.",
  "Court fees. The losing party pays the court fees and the costs of the appeal.",
]);
vi.mock("./doc-cache", async (orig) => {
  const actual = await orig<typeof import("./doc-cache")>();
  const pages = PAGES.map((text, i) => ({ page: i + 1, text, source: "text" }));
  return { docCache: Object.assign(Object.create(actual.docCache), { get: () => ({ kind: "pdf", totalPages: 3, path: "/d.pdf", pages }), getPages: () => pages }) };
});

import { __resetRunSteeringForTests, openRunSteering, steerRun } from "./agent-steering";
import { hasContentWords } from "./content-words";
import { checkCitationsOnce } from "./pagewise-chat-transport";
import { runHistory } from "./run-actions";
import { createUsageMetadataTracker, noteOpeningPages } from "./run-metadata";

const message = (role: "user" | "assistant", ...parts: Array<string | object>) =>
  ({ id: "m", role, parts: parts.map((p) => (typeof p === "string" ? { type: "text", text: p } : p)) }) as unknown as UIMessage;
const read = (page: number) => ({ type: "tool-read", toolCallId: "c", state: "output-available", input: {}, output: { pages: [{ page, text: "x" }] } });
const ABSENT = "The document does not say. 〔—〕";

/** The note sent for an answer that gives up, and the passage shown beside it. */
async function after(messages: UIMessage[], ...steers: string[]) {
  const queue = vi.fn();
  const step = checkCitationsOnce({ queue }, "/d.pdf", undefined, runHistory(messages));
  openRunSteering({ steer: async () => ({ type: "delivered" }) } as unknown as Parameters<typeof openRunSteering>[0]);
  for (const words of steers) steerRun(words);
  await Promise.resolve();
  await Promise.resolve();
  await step({ text: ABSENT });
  const said = createUsageMetadataTracker("m").messageMetadata({ part: { type: "finish", finishReason: "stop" } }) as { closest?: { page: number } };
  return { note: queue.mock.calls[0]?.[0] as string | undefined, closest: said.closest?.page };
}

beforeEach(() => {
  __resetRunSteeringForTests();
  noteOpeningPages([1]);
});

describe("notes go by what the reader said last (60.0)", () => {
  const patents = message("user", "Which patents does the licensor grant?");

  it("a correction made while the answer was written, not the question before it", async () => {
    expect(await after([patents])).toMatchObject({ note: expect.stringMatching(/words are on pages 2/), closest: 2 });
    expect(await after([patents], "No, I meant who pays the court fees")).toMatchObject({ note: expect.stringMatching(/words are on pages 3/), closest: 3 });
    // How it is to be put is no other question.
    expect((await after([patents], "In plain words, please")).note).toMatch(/words are on pages 2/);
  });

  it("a follow-up that names nothing sends it nowhere", async () => {
    for (const words of ["And the second one?", "那第二个呢？"]) expect(await after([patents, message("assistant", "Yes."), message("user", words)])).toEqual({ note: undefined, closest: undefined });
  });

  it("what was read for an earlier question is read", async () => {
    const earlier = [message("user", "Who pays?"), message("assistant", read(3), "The losing party.")];
    expect((await after([...earlier, message("user", "And who pays the court fees of an appeal?")])).note).toBeUndefined();
    expect((await after([...earlier, patents])).note).toMatch(/you have read only p1, ?3\./);
  });
});

describe("words that name something to look for", () => {
  it.each(["And the second one?", "Why?", "What about this page?", "Explain that in more detail", "No, shorter please", "Go on", "and page 6?", "那第二个呢？", "为什么？", "这一页呢？", "详细说明一下", "说得更简单一点", "继续", "用中文回答"])("none: %s", (words) => expect(hasContentWords(words)).toBe(false));
  it.each(["What is the fee?", "And clause 5?", "No, I meant court fees", "违约金呢？", "第五条呢？", "那保修期呢", "谁付运费？", "Who signs?"])("some: %s", (words) => expect(hasContentWords(words)).toBe(true));
});
