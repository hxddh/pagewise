import { beforeEach, describe, expect, it, vi } from "vitest";

const PAGES = vi.hoisted(() => [
  "Preamble. The General Public License is a free license for software and other works.",
  "Definitions. To convey a work means any kind of propagation.",
  "Conveying Non-Source Forms. You may convey a covered work in object code form with a written offer.",
]);
vi.mock("./doc-cache", async (orig) => {
  const actual = await orig<typeof import("./doc-cache")>();
  const doc = { kind: "pdf", totalPages: 3, path: "/d.pdf", pages: PAGES.map((text, i) => ({ page: i + 1, text })) };
  return { docCache: Object.assign(Object.create(actual.docCache), { get: () => doc }) };
});

import { checkCitationsOnce } from "./pagewise-chat-transport";
import { fixCitations } from "./citation-fixes";
import { noteOpeningPages } from "./run-metadata";
import { __resetRunSteeringForTests } from "./agent-steering";
import { runActions, runHistory } from "./run-actions";
import { stopsShort, unreadPagesFor } from "./unread-pages";

const QUESTION = "How may object code be conveyed?";
const REFUSAL = "The document does not contain a description of how object code may be conveyed.";

beforeEach(() => {
  __resetRunSteeringForTests();
  noteOpeningPages([1]);
});

describe("an answer that stops short (48.0)", () => {
  it.each([
    [REFUSAL, true],
    ["文档中未提及违约金。〔—〕", true],
    ["Page 1 covers the preamble. Let's read pages 2 to 9 to see more.", true],
    ["我将阅读第 2 到 9 页的内容。", true],
    ['The licence does not mention fees〔p1 "a free license"〕.', false],
    ['A free license〔p1 "a free license"〕. The document does not mention how object code is conveyed. 〔—〕', true],
    ["The buyer will review the goods within ten days of delivery.", false],
    ["Object code may be conveyed with a written offer.", false],
  ])("%s", (answer, short) => {
    expect(stopsShort(answer)).toBe(short);
  });

  it("names the pages the question points at, and none once the best one was read", () => {
    expect(unreadPagesFor("/d.pdf", QUESTION, new Set([1]))[0]).toBe(3);
    expect(unreadPagesFor("/d.pdf", QUESTION, new Set([1, 3]))).toEqual([]);
  });

  it("sends the run to those pages, once", async () => {
    const queue = vi.fn();
    const hook = checkCitationsOnce({ queue }, "/d.pdf", undefined, QUESTION);
    await hook({ text: REFUSAL });
    expect(queue).toHaveBeenCalledTimes(1);
    expect(queue.mock.calls[0]?.[0]).toMatch(/3 pages you have read only p1\. .* pages 3/);
    await hook({ text: `${REFUSAL} Really.` });
    expect(queue).toHaveBeenCalledTimes(1);
  });

  it("asks an answer that quoted something else too (61.0)", async () => {
    const queue = vi.fn();
    await checkCitationsOnce({ queue }, "/d.pdf", undefined, QUESTION)({ text: 'It is a free license〔p1 "a free license"〕. The document does not say how object code is conveyed. 〔—〕' });
    expect(queue.mock.calls[0]?.[0]).toMatch(/pages 3/);
  });

  it("looks for a short follow-up with the question it leans on (61.0)", () => {
    const user = (text: string) => ({ id: "m", role: "user", parts: [{ type: "text", text }] }) as never;
    const topic = (...said: string[]) => runActions(null, runHistory(said.map(user))).topic();
    expect(topic("甲方迟延要付多少违约金？", "那乙方呢？")).toBe("甲方迟延要付多少违约金？ 那乙方呢？");
    expect(topic("How may object code be conveyed?", "And source code?", "What about works?")).toBe("How may object code be conveyed? What about works?");
    expect(topic("How may object code be conveyed?", "Who wrote the preamble?")).toBe("Who wrote the preamble?");
    expect(topic("那个条款在哪？", "那个附件在第几页？")).toBe("那个附件在第几页？");
    expect(unreadPagesFor("/d.pdf", topic(QUESTION, "And for works?"), new Set([1]))[0]).toBe(3);
  });

  it("lets a refusal stand when the run read the page that fits best", async () => {
    const queue = vi.fn();
    const hook = checkCitationsOnce({ queue }, "/d.pdf", undefined, QUESTION);
    await hook({ toolCalls: [{}], toolResults: [{ toolName: "read", output: { pages: [{ page: 3 }] } }] });
    await hook({ text: REFUSAL });
    expect(queue).not.toHaveBeenCalled();
  });

  const note = { type: "steering-message", id: "citation-check:missing:unread:1" };
  const text = (said: string) => ({ type: "text", text: said });
  const shown = (...parts: Array<{ type: string; text?: string; id?: string }>) => fixCitations(parts).parts.map((p) => p.text).filter(Boolean);

  it("keeps what was quoted before reading on, without the denial (61.0)", () => {
    const first = 'It is a free license〔p1 "a free license"〕. The document does not say how. 〔—〕';
    expect(shown(text(first), note, text('With a written offer〔p3 "a written offer"〕.'))).toEqual(['It is a free license〔p1 "a free license"〕.', 'With a written offer〔p3 "a written offer"〕.']);
    const whole = 'It is a free license〔p1 "a free license"〕, conveyed with an offer〔p3 "a written offer"〕.';
    expect(shown(text(first), note, text(whole))).toEqual([whole]);
  });

  it("leaves out what was said before looking, once there is an answer (61.0)", () => {
    const [start, read, mark] = [{ type: "step-start" }, { type: "tool-read" }, { type: "tool-show" }];
    const denial = "The document does not contain a description of it. However, it outlines other terms. ".repeat(3) + "To say more, I will read the document's terms section.";
    const answer = text("It may be conveyed with a written offer.");
    expect(shown(start, text(denial), read, start, text("Let me look."), { type: "tool-search" }, start, answer)).toEqual([answer.text]);
    // No answer came; a quote; a mark made; and words too long to be an aside.
    expect(shown(start, text(denial), read)).toEqual([denial]);
    expect(shown(start, text('A free license〔p1 "a free license"〕.'), read, start, answer)).toHaveLength(2);
    expect(shown(start, text("The offer is in writing."), mark, start, text("It is marked."))).toHaveLength(2);
    expect(shown(start, text("An offer is made in writing. ".repeat(9).trim()), read, start, answer)).toHaveLength(2);
    // Each question has an answer of its own.
    expect(shown(start, text("Let me look."), read, { type: "steering-message", id: "s1" }, start, answer)).toHaveLength(2);
  });

  it("shows what was written after reading in place of the refusal", () => {
    const parts = [
      { type: "text", text: REFUSAL },
      { type: "steering-message", id: "citation-check:missing:unread:1" },
      { type: "text", text: "It may be conveyed with a written offer, on page 3." },
    ];
    expect(fixCitations(parts).parts.map((p) => p.text).filter(Boolean)).toEqual(["It may be conveyed with a written offer, on page 3."]);
  });
});
