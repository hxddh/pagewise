import { describe, expect, it, vi } from "vitest";
import { applyCitationMoves } from "./answer-markdown";
import { citationMoves } from "./citation-moves";
import type { TextItemRect } from "./types";

vi.mock("./pdf", () => ({}));

const PAGES = [
  "The seller warrants the equipment for thirty-six months.",
  "Payment is due within sixty days of the invoice date.",
  "Payment is due within sixty days of the invoice date. 甲方逾期付款的，每逾期一日支付千分之一。",
];
const pages = PAGES.map((text, i) => ({ page: i + 1, text }));
const read = async (_p: string, page: number) => ({
  items: [{ text: PAGES[page - 1] ?? "", rect: { x: 10, y: 700, width: 400, height: 12 } }] as TextItemRect[],
  reason: "ok" as const,
  source: "text" as const,
});
const moved = async (answer: string) => {
  const moves = await citationMoves("/d.pdf", 3, answer, pages, read);
  return applyCitationMoves(answer, moves);
};

describe("a right quote under a wrong page number (48.0)", () => {
  it("is given the page that has it, past the last page too", async () => {
    expect(await moved('Three years〔p2 "warrants the equipment for thirty-six months"〕.')).toBe(
      'Three years〔p1 "warrants the equipment for thirty-six months"〕.',
    );
    expect(await moved('Three years〔p12-13 "warrants the equipment for thirty-six months"〕.')).toBe(
      'Three years〔p1 "warrants the equipment for thirty-six months"〕.',
    );
    expect(await moved('违约金〔p1 "甲方逾期付款的，每逾期一日支付千分之一"〕。')).toBe(
      '违约金〔p3 "甲方逾期付款的，每逾期一日支付千分之一"〕。',
    );
  });

  it.each([
    ["right already", 'x〔p1 "warrants the equipment for thirty-six months"〕'],
    ["on two pages: nothing says which was meant", 'x〔p1 "Payment is due within sixty days"〕'],
    ["on no page", 'x〔p1 "warrants the equipment for forty-eight months"〕'],
    ["too short to tell", 'x〔p2 "the seller"〕'],
    ["no quote", "x〔p9〕"],
  ])("is left alone when it is %s", async (_why, answer) => {
    expect(await moved(answer)).toBe(answer);
  });
});

describe("a page number with no quote (58.0)", () => {
  it("is put right with the page's own words, where the sentence is one other page's", async () => {
    const answer = "甲方逾期付款的，每逾期一日支付千分之一〔p1〕。The seller warrants the equipment for thirty-six months in all〔p2〕.";
    expect(await moved(answer)).toBe(
      '甲方逾期付款的，每逾期一日支付千分之一〔p3 "甲方逾期付款的，每逾期一日支付千分之一"〕。' +
        'The seller warrants the equipment for thirty-six months in all〔p1 "The seller warrants the equipment for thirty-six months"〕.',
    );
  });

  it("moves the one that is wrong, not its twin that is right", async () => {
    const answer = "甲方逾期付款的，每逾期一日支付千分之一〔p1〕。\n\nThe seller warrants the equipment for thirty-six months〔p1〕.";
    expect(await moved(answer)).toBe(
      '甲方逾期付款的，每逾期一日支付千分之一〔p3 "甲方逾期付款的，每逾期一日支付千分之一"〕。\n\nThe seller warrants the equipment for thirty-six months〔p1〕.',
    );
  });

  it.each([
    ["right already", "The seller warrants the equipment for thirty-six months〔p1〕."],
    ["on two pages alike", "Payment is due within sixty days of the invoice date〔p1〕."],
    ["in words of its own", "The warranty lasts three years from the day of handover〔p2〕."],
    ["with the right page beside it", "The seller warrants the equipment for thirty-six months〔p2〕〔p1〕."],
  ])("is left alone when it is %s", async (_why, answer) => {
    expect(await moved(answer)).toBe(answer);
  });
});
