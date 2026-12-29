import { describe, expect, it } from "vitest";
import { searchForAgent } from "../document/search";
import { rankPages } from "./ranked-search";

const filler = (n: number) => `${"甲乙丙丁戊己庚"[n % 7]}部分 其他约定。双方应当友好协商，协商不成的提交仲裁。Nothing of note is set out here.`;
const withPage = (text: string) => [
  { page: 1, text: filler(1) },
  { page: 2, text: filler(2) },
  { page: 3, text },
  { page: 4, text: filler(4) },
];
const pagesFor = (query: string, text: string) => rankPages(withPage(text), query);

describe("a figure is found however the page writes it (57.0)", () => {
  const PAIRS: Array<[string, string, string]> = [
    ["30天", "甲方应在收到发票后三十日内付款。", "三十日"],
    ["30天", "甲方应在收到发票后三十天内付款。", "三十天"],
    ["三十日", "甲方应在收到发票后 30 天内付款。", "30 天"],
    ["30%", "预付款为合同总价的百分之三十。", "百分之三十"],
    ["百分之三十", "预付款为合同总价的30%。", "30%"],
    ["1200000", "合同总价为人民币壹佰贰拾万元整。", "壹佰贰拾万元"],
    ["1200000", "合同总价为120万元。", "120万元"],
    ["1,200,000元", "合同总价为120万元。", "120万元"],
    ["120万", "The total price is RMB 1,200,000.", "rmb 1,200,000"],
    ["$500,000", "The cap is five hundred thousand dollars in total.", "five hundred thousand dollars"],
    ["five hundred thousand dollars", "The cap is $500,000 in total.", "$500,000"],
    ["120 days", "Notice of one hundred and twenty days is required.", "one hundred and twenty days"],
    ["2025年4月17日", "This Agreement is dated April 17, 2025.", "april 17, 2025"],
  ];
  it.each(PAIRS)("%s on: %s", (query, text, words) => {
    const [hit, ...others] = pagesFor(query, text);
    expect(hit).toMatchObject({ page: 3, figure: true });
    // The page's own words, so that they are lit and the page opens at them.
    expect(hit!.terms[0]).toBe(words);
    expect(hit!.snippet.toLowerCase()).toContain(words);
    expect(others).toEqual([]);
  });

  it("puts the page with the very words first", () => {
    const pages = [
      { page: 1, text: "验收后三十日内付款。" },
      { page: 2, text: "验收后30天内付款。" },
      { page: 3, text: filler(3) },
    ];
    expect(rankPages(pages, "30天").map((h) => h.page)).toEqual([2, 1]);
    expect(searchForAgent(pages, "30天").map((h) => [h.page, h.match])).toEqual([[2, undefined], [1, "terms"]]);
  });

  it("keeps such a page when many have the words as asked", () => {
    const pages = [...Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: `验收后30天内付款，30天，30天。${filler(i)}` })), { page: 7, text: `保修三十日。${"其他约定条款内容。".repeat(80)}` }];
    expect(searchForAgent(pages, "30天").map((h) => h.page)).toContain(7);
  });

  it("does not take one figure for another", () => {
    expect(pagesFor("30天", "预付款为三十元，占百分之三十。")).toEqual([]);
    expect(pagesFor("$500,000", "The cap is five hundred dollars.").some((h) => h.figure)).toBe(false);
    expect(pagesFor("30%", "The term is thirty days.").some((h) => h.figure)).toBe(false);
  });

  it("does not look for a small bare number by value", () => {
    expect(pagesFor("clause 3", "The three parties agreed.").some((h) => h.figure)).toBe(false);
    expect(pagesFor("3", "The deposit is three dollars.")).toEqual([]);
  });

  it("still finds the words around the figure", () => {
    const pages = [
      { page: 1, text: "乙方应在三十日内交货。" },
      { page: 2, text: "甲方应在验收后三十日内付款。" },
      { page: 3, text: filler(3) },
    ];
    expect(rankPages(pages, "30天内付款")[0]!.page).toBe(2);
  });
});
