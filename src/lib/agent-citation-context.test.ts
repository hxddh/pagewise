import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextItemRect } from "./types";

let pages: Record<number, TextItemRect[]> = {};
vi.mock("./pdf", () => ({
  pageTextItems: async (_path: string, page: number) => pages[page] ?? [],
}));

import { clearFindingAnchors } from "./finding-anchors";
import { checkAnswer, clearCitationChecks } from "./citation-check";
import { buildCitationFeedback, previousAnswerText, MAX_FAILED_CITATIONS } from "./agent-citation-context";
import { __resetClaimReviewsForTests, reviewAll } from "./claim-review";
import { docCache } from "./doc-cache";

const PATH = "/docs/a.pdf";
const run = (text: string): TextItemRect => ({ text, rect: { x: 72, y: 700, width: 400, height: 12 } });

const ANSWER =
  'Fees accrue daily〔p2 "at three ten-thousandths per day"〕 and the cap is five percent〔p2 "not exceed five percent"〕. ' +
  'Delivery is in 45 days〔p9 "forty-five days"〕.';

function conversation(answer: string) {
  return [
    { role: "user", content: "What are the late fees?" },
    { role: "assistant", content: [{ type: "text", text: answer }] },
    { role: "user", content: [{ type: "text", text: "And the cap?" }] },
  ];
}

beforeEach(() => {
  pages = {};
  clearFindingAnchors();
  clearCitationChecks();
  __resetClaimReviewsForTests();
});

describe("buildCitationFeedback", () => {
  it("names the previous answer's citations that were not on their pages", async () => {
    pages[2] = [run("interest at three ten-thousandths per day, capped at five percent in total")];
    await checkAnswer(PATH, 3, ANSWER);
    const note = buildCitationFeedback(PATH, conversation(ANSWER));
    expect(note).toContain("p2 'not exceed five percent' — these words are not on that page");
    expect(note).toContain("p9 'forty-five days' — that page does not exist");
    // The one that checked out is not mentioned.
    expect(note).not.toContain("ten-thousandths");
  });

  it("says nothing about a citation whose check has not come back", () => {
    expect(buildCitationFeedback(PATH, conversation(ANSWER))).toBe("");
  });

  it("says nothing when every citation was found", async () => {
    const answer = 'Fees accrue daily〔p2 "three ten-thousandths per day"〕.';
    pages[2] = [run("interest at three ten-thousandths per day")];
    await checkAnswer(PATH, 3, answer);
    expect(buildCitationFeedback(PATH, conversation(answer))).toBe("");
  });

  it("is bounded", async () => {
    pages[1] = [run("nothing relevant is written on this page at all")];
    const answer = Array.from({ length: 9 }, (_, i) => `Claim ${i}〔p1 "missing words number ${i}"〕.`).join(" ");
    await checkAnswer(PATH, 3, answer);
    const lines = buildCitationFeedback(PATH, conversation(answer)).split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toHaveLength(MAX_FAILED_CITATIONS);
  });

  it("does not ask the model to retract a loss stated against an accounting negative (v31 R-03)", async () => {
    const answer = 'Operating loss was $1.2 million〔p2 "Operating loss"〕.';
    pages[2] = [run("Operating loss ($1,200,000) for the year")];
    await checkAnswer(PATH, 3, answer);
    expect(buildCitationFeedback(PATH, conversation(answer))).toBe("");
  });

  it("reads the model's review of the passage the sentence was matched to, not the first one (v31 R-19)", async () => {
    const at = (text: string, y: number): TextItemRect => ({ text, rect: { x: 72, y, width: 400, height: 12 } });
    pages[2] = [at("Tier A: the monthly fee is $100 per seat.", 700), at("Tier B: the monthly fee is $200 per seat.", 500)];
    const answer = 'The Tier B fee is $200 per seat〔p2 "the monthly fee is"〕.';
    await checkAnswer(PATH, 3, answer);
    const claim = "The Tier B fee is $200 per seat";
    const outcome = await reviewAll(
      PATH,
      [{ claim, quote: "the monthly fee is", page: 2, passage: "Tier B: the monthly fee is $200 per seat." }],
      new AbortController().signal,
      async (items) => items.map(() => ({ verdict: "contradicts" as const, reason: "seats are billed yearly" })),
    );
    expect(outcome.counts.contradicts).toBe(1);
    expect(buildCitationFeedback(PATH, conversation(answer))).toContain("the passage contradicts your sentence");
  });

  it("says a struck-out quote is struck out, not that the sentence's words are missing (v31 R-02)", async () => {
    docCache.set({
      path: PATH,
      name: "a.pdf",
      kind: "pdf",
      totalPages: 3,
      pages: [{ page: 2, text: "Setup fee: <s>$500</s> $350 per site.", source: "native" }],
    });
    pages[2] = [run("Setup fee: $500 $350 per site.")];
    const answer = 'The setup fee is $500 per site〔p2 "Setup fee: $500"〕.';
    await checkAnswer(PATH, 3, answer);
    const note = buildCitationFeedback(PATH, conversation(answer));
    expect(note).toContain("~~$500~~ is struck out on that page");
    expect(note).not.toContain("~~$500~~ in your sentence is not in that passage");
    docCache.clear();
  });

  it("is empty with no document", () => {
    expect(buildCitationFeedback(null, conversation(ANSWER))).toBe("");
  });
});

describe("previousAnswerText", () => {
  it("is the assistant turn between the last two user messages", () => {
    expect(previousAnswerText(conversation("the answer"))).toBe("the answer");
    expect(previousAnswerText([{ role: "user", content: "first question" }])).toBe("");
  });
});
