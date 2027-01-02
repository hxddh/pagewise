import { describe, expect, it, vi } from "vitest";
import type { TextItemRect } from "./types";

const runs = (text: string): TextItemRect[] => [{ text, rect: { x: 72, y: 700, width: 400, height: 12 } }];
const pages: Record<number, TextItemRect[]> = {
  3: runs("The setup fee is $350 per site, payable on signing."),
  2: runs("Payment terms: 30% upfront on signing."),
  5: runs("The balance, 70% on delivery, within ten days."),
  1: runs("Payment terms: 30% upfront."),
  4: runs("Payment terms: 70% on delivery."),
};
vi.mock("./pdf", () => ({ pageTextItems: async (_p: string, page: number) => pages[page] ?? [] }));
vi.mock("./ocr/ocr-service", () => ({ ocrEnabled: () => false, ocrPage: async () => null }));
vi.mock("./doc-cache", () => ({ docCache: { get: () => ({ kind: "pdf", totalPages: 5 }), getPages: () => [] } }));

import { citationCheckMessage, citationProblems, fixCitations, withoutFixLines } from "./run-citation-check";

const PATH = "/docs/contract.pdf";

describe("citations checked in the run that wrote them (v33)", () => {
  it("finds nothing wrong with quotes that are on their pages", async () => {
    expect(await citationProblems(PATH, 5, 'The fee is $350.〔p3 "setup fee is $350 per site"〕')).toEqual([]);
  });

  it("names a quote that is not on its page, and one past the end", async () => {
    const problems = await citationProblems(
      PATH,
      5,
      'Notice is 90 days.〔p3 "ninety days written notice"〕 It renews.〔p9 "renews yearly"〕',
    );
    expect(problems.map((p) => p.why)).toEqual(["not on the page", "page out of range"]);
  });

  it("reads a claim's figures across all its citations, however cold the cache (Codex on #212)", async () => {
    const { clearCitationChecks } = await import("./citation-check");
    clearCitationChecks();
    expect(await citationProblems(PATH, 5, '30% upfront and 70% on delivery 〔p2 "30% upfront"〕 〔p5 "70% on delivery"〕')).toEqual([]);
  });

  it("counts the same words cited on two pages, each with its own figures (Codex on #212)", async () => {
    expect(await citationProblems(PATH, 5, '30% upfront and 70% on delivery 〔p1 "Payment terms"〕 〔p4 "Payment terms"〕')).toEqual([]);
  });

  it("names a figure the quoted passage does not state", async () => {
    const [p] = await citationProblems(PATH, 5, 'The fee is $500.〔p3 "setup fee is $350 per site"〕');
    expect(p).toMatchObject({ why: "disagrees with the passage", unstated: ["$500"] });
    expect(citationCheckMessage([p!])).toContain('check "$500" in your sentence; the passage reads "');
  });
});

import { isGeneralAnswer, applyCitationFixes, replaceSentence } from "./run-citation-check";

describe("corrections in place (38.0)", () => {
  const check = { type: "steering-message", id: "citation-check:1", text: undefined };

  it("replaces the sentence that carried the citation, and drops the correction lines", () => {
    const parts = [
      { type: "text", text: "The term is two years 〔p3 \"two years\"〕. The fee is 5% 〔p4 \"five percent\"〕. Done." },
      check,
      { type: "text", text: "Corrected:\n- 〔p4 \"five percent\"〕 → The fee is 7% 〔p4 \"seven percent\"〕." },
    ];
    const out = applyCitationFixes(parts);
    expect(out).toHaveLength(2);
    expect(out[0]!.text).toBe("The term is two years 〔p3 \"two years\"〕. The fee is 7% 〔p4 \"seven percent\"〕. Done.");
  });

  it("counts what it placed, and drops a stopped run's half-written last line", () => {
    const parts = [
      { type: "text", text: 'A is 1 〔p1 "one"〕. B is 2 〔p2 "two"〕. C is 3.' },
      check,
      { type: "text", text: '〔p1 "one"〕 → A is 4 〔p1 "four"〕.\n〔p2 "two"〕 → B is' },
    ];
    const stopped = fixCitations(parts, { finished: false });
    expect(stopped.applied).toBe(1);
    expect(stopped.parts).toHaveLength(2);
    expect(stopped.parts[0]!.text).toBe('A is 4 〔p1 "four"〕. B is 2 〔p2 "two"〕. C is 3.');
    // Finished, the same line is a whole correction and is placed.
    expect(fixCitations(parts).applied).toBe(2);
  });

  it("keeps the sentences rather than removing most of the answer", () => {
    const parts = [
      { type: "text", text: 'The fee is 5% 〔p4 "five"〕. It renews yearly 〔p5 "yearly"〕. Ok.' },
      check,
      { type: "text", text: '〔p4 "five"〕 →\n〔p5 "yearly"〕 →' },
    ];
    const out = fixCitations(parts);
    expect(out.applied).toBe(0);
    expect(out.parts).toHaveLength(2);
    expect(out.parts[0]!.text).toBe(parts[0]!.text);
    // One unsupported sentence out of several is still removed.
    const one = [
      { type: "text", text: 'A holds 〔p1 "a"〕. B holds 〔p2 "b"〕. C holds 〔p3 "c"〕. D holds.' },
      check,
      { type: "text", text: '〔p2 "b"〕 →' },
    ];
    expect(fixCitations(one).parts[0]!.text).toBe('A holds 〔p1 "a"〕. C holds 〔p3 "c"〕. D holds.');
  });

  it("places a second correction after a removal earlier in the same answer", () => {
    const parts = [
      { type: "text", text: 'A holds 〔p1 "a"〕. B holds 〔p2 "b"〕. C holds 〔p3 "c"〕. D holds. E holds. F holds.' },
      check,
      { type: "text", text: '〔p1 "a"〕 →\n〔p3 "c"〕 → C holds 〔p3 "cc"〕.' },
    ];
    const out = fixCitations(parts);
    expect(out.applied).toBe(2);
    expect(out.parts[0]!.text).toBe('B holds 〔p2 "b"〕. C holds 〔p3 "cc"〕. D holds. E holds. F holds.');
  });

  it("hides correction lines, whole or still arriving, from a live answer", () => {
    expect(withoutFixLines('Intro.\n〔p4 "x"〕 → The fee is 7%.\n〔p5 "y')).toBe("Intro.");
  });

  it("works on CJK sentences and table cells", () => {
    expect(replaceSentence("合同总价为五百万元〔p2 \"五百万\"〕。其他条款不变。", "〔p2 \"五百万\"〕", "合同总价为四百三十六万八千元〔p2 \"肆佰叁拾陆万捌仟元\"〕。"))
      .toBe("合同总价为四百三十六万八千元〔p2 \"肆佰叁拾陆万捌仟元\"〕。其他条款不变。");
    expect(replaceSentence("| Fee | 5% 〔p4 \"5%\"〕 |\n", "〔p4 \"5%\"〕", "7% 〔p4 \"7%\"〕"))
      .toBe("| Fee | 7% 〔p4 \"7%\"〕 |\n");
  });

  it("removes a statement that cannot be supported", () => {
    expect(replaceSentence("A holds 〔p1 \"a\"〕. B holds 〔p9 \"b\"〕. C holds.", "〔p9 \"b\"〕", "")).toBe("A holds 〔p1 \"a\"〕. C holds.");
  });

  it("does not end a sentence at an abbreviation's period", () => {
    const raw = "〔p3 \"fee\"〕";
    expect(replaceSentence(`Intro. The fee is $500 under Art. 5 ${raw}. Next.`, raw, "")).toBe("Intro. Next.");
    expect(replaceSentence(`Intro. The fee is $500 under Art. 5 ${raw}. Next.`, raw, `The fee is $400 ${raw}.`)).toBe(
      `Intro. The fee is $400 ${raw}. Next.`,
    );
    expect(replaceSentence(`Intro. The fee ${raw} applies, e.g. to filings. Next.`, raw, "")).toBe("Intro. Next.");
  });

  it("takes in the sentence before a citation placed after its stop", () => {
    expect(replaceSentence("前言。费用为500元。〔p3 \"费用\"〕其他不变。", "〔p3 \"费用\"〕", "费用为350元〔p3 \"350元\"〕。"))
      .toBe("前言。费用为350元〔p3 \"350元\"〕。其他不变。");
    expect(replaceSentence("Intro. The fee is $500. 〔p3 \"fee\"〕 Next.", "〔p3 \"fee\"〕", "")).toBe("Intro. Next.");
  });

  it("replaces the whole sentence when the citation sits inside it", () => {
    expect(replaceSentence('Intro. The fee is $500 〔p3 "fee"〕 per year. Next.', '〔p3 "fee"〕', 'The fee is $350 per year 〔p3 "350"〕.'))
      .toBe('Intro. The fee is $350 per year 〔p3 "350"〕. Next.');
    expect(replaceSentence('Intro. The fee is $500 〔p3 "fee"〕 per year. Next.', '〔p3 "fee"〕', "")).toBe("Intro. Next.");
    expect(replaceSentence("| Fee | 5% 〔p4 \"5%\"〕 a year |\n", "〔p4 \"5%\"〕", "7% a year 〔p4 \"7%\"〕"))
      .toBe("| Fee | 7% a year 〔p4 \"7%\"〕 |\n");
  });

  it("does not take a stop inside another citation's quote for the sentence's end", () => {
    const text = 'The fee is $500 〔p3 "fee"〕 〔p4 "Annual fee. Tax included."〕. Next.';
    expect(replaceSentence(text, '〔p3 "fee"〕', 'The fee is $350 〔p3 "350"〕.')).toBe('The fee is $350 〔p3 "350"〕. Next.');
    expect(replaceSentence(text, '〔p4 "Annual fee. Tax included."〕', "")).toBe("Next.");
  });

  it("gives each correction line its own occurrence of a shared citation", () => {
    const parts = [
      { type: "text", text: 'The fee is $500 〔p3 "fee"〕. The renewal fee is $500 〔p3 "fee"〕.' },
      check,
      { type: "text", text: '〔p3 "fee"〕 → The fee is $350 〔p3 "fee"〕.\n〔p3 "fee"〕 → The renewal fee is $350 〔p3 "fee"〕.' },
    ];
    expect(applyCitationFixes(parts)[0]!.text).toBe('The fee is $350 〔p3 "fee"〕. The renewal fee is $350 〔p3 "fee"〕.');
  });

  it("corrects the occurrence the check named, not an earlier twin that holds", () => {
    const parts = [
      { type: "text", text: 'The setup fee is $350 〔p3 "fee is $350"〕. The renewal fee is $500 〔p3 "fee is $350"〕.' },
      check,
      { type: "text", text: '〔p3 "fee is $350"〕 (occurrence 2) → The renewal fee is $350 〔p3 "fee is $350"〕.' },
    ];
    expect(applyCitationFixes(parts)[0]!.text).toBe('The setup fee is $350 〔p3 "fee is $350"〕. The renewal fee is $350 〔p3 "fee is $350"〕.');
  });

  it("counts occurrences in the step the check read, wherever the next step starts", () => {
    const fix = { type: "text", text: '〔p3 "a"〕 (occurrence 1) → B 〔p3 "b"〕.' };
    const earlier = { type: "text", text: 'Earlier step 〔p3 "a"〕.' };
    const answer = { type: "text", text: 'A 〔p3 "a"〕.' };
    const s: { type: string; text?: string } = { type: "step-start" };
    for (const parts of [[s, earlier, s, answer, check, s, fix], [s, earlier, s, answer, s, check, fix]]) {
      const out = applyCitationFixes(parts);
      expect(out[1]!.text).toBe('Earlier step 〔p3 "a"〕.');
      expect(out[3]!.text).toBe('B 〔p3 "b"〕.');
    }
  });

  it("names the occurrence in the check's note when a citation has twins", () => {
    const note = citationCheckMessage([{ raw: '〔p3 "x"〕', occurrence: 2, why: "not on the page" }, { raw: '〔p4 "y"〕', why: "not on the page" }]);
    expect(note).toContain('- 〔p3 "x"〕 (occurrence 2): not on the page');
    expect(note).toContain('- 〔p4 "y"〕: not on the page');
  });

  it("takes in the sentence before a group of citations after its stop", () => {
    expect(replaceSentence('The fee is $500.〔p3 "fee"〕 〔p4 "bad"〕 Next.', '〔p4 "bad"〕', 'The fee is $350.〔p4 "350"〕'))
      .toBe('The fee is $350.〔p4 "350"〕 Next.');
    expect(replaceSentence('A holds 〔p1 "a"〕 〔p2 "b"〕. Next.', '〔p2 "b"〕', "")).toBe("Next.");
  });

  it("reads a correction whose quote holds a document number in brackets", () => {
    const parts = [
      { type: "text", text: '依据财税文件免税〔p3 "财税〔2024〕3号"〕。其他不变。' },
      check,
      { type: "text", text: '〔p3 "财税〔2024〕3号"〕 → 依据财税〔2024〕3号减半征收〔p3 "减半征收"〕。' },
    ];
    const out = applyCitationFixes(parts);
    expect(out).toHaveLength(2);
    expect(out[0]!.text).toBe('依据财税〔2024〕3号减半征收〔p3 "减半征收"〕。其他不变。');
  });

  it("sees a stop behind closing Markdown", () => {
    expect(replaceSentence('**The fee is $500.**〔p3 "fee"〕 Next.', '〔p3 "fee"〕', "Fixed.")).toBe("Fixed. Next.");
    expect(replaceSentence('Intro.** The fee is $500 〔p3 "fee"〕 a year.** Next.', '〔p3 "fee"〕', "Fixed.")).toBe("Intro.** Fixed. Next.");
  });

  it("keeps a sentence whose stop comes right before its citation", () => {
    expect(replaceSentence('The term is two years.〔p2 "two years"〕 The fee is $500.〔p3 "fee"〕', '〔p3 "fee"〕', 'The fee is $350.〔p3 "350"〕'))
      .toBe('The term is two years.〔p2 "two years"〕 The fee is $350.〔p3 "350"〕');
  });

  it("drops a fix line it cannot place and keeps the prose around it (47.0)", () => {
    // Was 38.0 "leaves what it cannot place": the raw `〔…〕 → …` line then showed in
    // the finished answer although the live view had hidden it.
    const parts = [
      { type: "text", text: "X 〔p1 \"x\"〕." },
      check,
      { type: "text", text: "〔p7 \"nowhere\"〕 → Y 〔p7 \"y\"〕.\nAlso note the annex." },
    ];
    const out = applyCitationFixes(parts);
    expect(out[0]!.text).toBe("X 〔p1 \"x\"〕.");
    expect(out[2]!.text).toBe("Also note the annex.");
  });

  it("changes nothing without a citation check", () => {
    const parts = [{ type: "text", text: "〔p1 \"a\"〕 → b" }];
    expect(applyCitationFixes(parts)).toEqual(parts);
  });
});

// v47 review §3.2-2: a quote was cut to its first 600 characters and checked on
// those, so an invented tail between 600 and 700 characters passed.
describe("a quote longer than a citation can be (v47)", () => {
  const head = Array.from({ length: 40 }, (_, i) => `Clause ${i + 1} binds the Supplier.`).join(" ").slice(0, 610);
  pages[6] = runs(head);

  it("is kept whole, and is neither located nor checked on its first 600 characters", async () => {
    const { parseCitation, MAX_CITATION_QUOTE } = await import("./citations");
    const { checkCitation } = await import("./citation-check");
    const quote = `${head} and the Buyer waives every claim`;
    expect(quote.length).toBeGreaterThan(MAX_CITATION_QUOTE);
    expect(parseCitation(`p6 "${quote}"`)?.quote).toBe(quote);
    expect((await checkCitation(PATH, 6, { pages: [6], quote })).status).toBe("unchecked");
    const problems = await citationProblems(PATH, 6, `The Buyer waives every claim.〔p6 "${quote}"〕`);
    expect(problems.map((p) => p.why)).toEqual(["quote too long to check"]);
  });

  it("a quote up to the limit is still checked", async () => {
    const { checkCitation } = await import("./citation-check");
    expect((await checkCitation(PATH, 6, { pages: [6], quote: head.slice(0, 600) })).status).toBe("located");
  });
});

describe("answers that are not about the document (51.0)", () => {
  const pages = [{ text: "第七条 维护服务\n乙方应提供报修热线，响应时间不超过两小时。\n第十一条 不可抗力" }];
  const paris = "法国的首都是巴黎。巴黎位于塞纳河畔，人口约210万，每年接待超过3000万游客。";

  it("are a greeting, or have nothing of the document in question or answer", () => {
    expect(isGeneralAnswer("你好！", "你好！我可以帮你理解这份文档、查找条款、总结内容。", pages)).toBe(true);
    expect(isGeneralAnswer("法国首都是哪里", paris, pages)).toBe(true);
  });

  it("are never one the document may answer, or that cannot be told", () => {
    // The question's words are the document's.
    expect(isGeneralAnswer("维护服务的响应时间是多久？", "响应时间为三天，由乙方负责安排人员到场处理。", pages)).toBe(false);
    // Its figures or wording are.
    expect(isGeneralAnswer("多久会来人处理呢", "乙方应提供报修热线，响应时间不超过两小时。", pages)).toBe(false);
    // Another script than the document's, and a follow-up that names nothing.
    expect(isGeneralAnswer("How fast must they respond?", "Within two hours of the report.", pages)).toBe(false);
    expect(isGeneralAnswer("why?", "Because the parties agreed to it earlier on.", [{ text: "Fees are due." }])).toBe(false);
  });
});
