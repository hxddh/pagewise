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

  it("lets a refusal stand when the run read the page that fits best", async () => {
    const queue = vi.fn();
    const hook = checkCitationsOnce({ queue }, "/d.pdf", undefined, QUESTION);
    await hook({ toolCalls: [{}], toolResults: [{ toolName: "read", output: { pages: [{ page: 3 }] } }] });
    await hook({ text: REFUSAL });
    expect(queue).not.toHaveBeenCalled();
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
