import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextItemRect } from "./types";

// 57.0: a mark on wording is a hint; only a figure, a limit or a missing quote corrects an answer by itself.
const runs = (text: string): TextItemRect[] => [{ text, rect: { x: 72, y: 700, width: 400, height: 12 } }];
const pages: Record<number, TextItemRect[]> = {
  1: runs("The Seller shall not disclose the price list to any third party."),
  2: runs("The setup fee is $350 per site, payable on signing."),
  3: runs("The deposit shall not exceed $5,000 in any year."),
};
const docPages = Object.entries(pages).map(([page, r]) => ({ page: Number(page), text: r[0]!.text }));
vi.mock("./pdf", () => ({ pageTextItems: async (_p: string, page: number) => pages[page] ?? [] }));
vi.mock("./ocr/ocr-service", () => ({ ocrEnabled: () => false, ocrPage: async () => null }));
vi.mock("./doc-cache", () => ({ docCache: { get: () => ({ kind: "pdf", totalPages: 3 }), getPages: () => docPages } }));
const generateText = vi.hoisted(() => vi.fn());
const ensureRole = vi.hoisted(() => vi.fn());
vi.mock("ai", async (actual) => ({ ...(await actual<typeof import("ai")>()), generateText }));
vi.mock("../model/roles", () => ({ ensureRole }));
vi.mock("../model/registry", () => ({ languageModel: () => ({}) }));
vi.mock("../model/policy", () => ({ quickCallOptions: () => ({ maxOutputTokens: 300 }) }));

import { citationCheckMessage, citationProblems, quotesThatHold } from "./run-citation-check";
import { checkTraceable } from "./agent-tools/finding-gate";
import { cachedCitationCheck, clearCitationChecks, withClaim } from "./citation-check";
import { forgetReadings } from "./second-reading-store";
import { COMPARE_PROMPT, SUPPORT_PROMPT } from "./second-reading-prompt";
import { getIndexUsageSnapshot, resetIndexUsageTracker } from "./usage-tracker";

const PATH = "/c.pdf";
const WORDING = 'The Seller may disclose the price list.〔p1 "shall not disclose the price list"〕';
const quick = (text: string) => generateText.mockResolvedValue({ text, usage: { inputTokens: 90, outputTokens: 9 } });

beforeEach(() => {
  generateText.mockReset();
  ensureRole.mockReset().mockResolvedValue({});
  clearCitationChecks();
  forgetReadings();
});

describe("a sentence marked for its wording", () => {
  it("is corrected once the quick model finds the same, in one call with the prompt there is", async () => {
    quick("The source forbids it.\nVERDICT: D");
    resetIndexUsageTracker();
    const problems = await citationProblems(PATH, 3, WORDING);
    expect(problems).toMatchObject([{ why: "disagrees with the passage" }]);
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(generateText.mock.calls[0]![0]).toMatchObject({ system: COMPARE_PROMPT, maxRetries: 0 });
    // Counted with the run's side calls.
    expect(getIndexUsageSnapshot()).toMatchObject({ inputTokens: 90, outputTokens: 9 });
  });

  it.each([
    ["the model says both can be true", () => void quick("VERDICT: S")],
    ["the model gives no verdict", () => void quick("Hard to say.")],
    ["the call fails", () => void generateText.mockRejectedValue(new Error("offline"))],
    ["there is no model", () => void ensureRole.mockResolvedValue(null)],
    ["the role cannot be had", () => void ensureRole.mockRejectedValue(new Error("no key"))],
  ])("is left as it is when %s", async (_, set) => {
    set();
    expect(await citationProblems(PATH, 3, WORDING)).toEqual([]);
  });

  it("is still shown to the reader when nobody confirms it", async () => {
    ensureRole.mockResolvedValue(null);
    await citationProblems(PATH, 3, WORDING);
    const cite = { pages: [1], quote: "shall not disclose the price list" };
    expect(withClaim(cachedCitationCheck(PATH, cite), "The Seller may disclose the price list.", cite.quote, PATH)).toMatchObject({ status: "mismatch", wordingOnly: true });
  });

  it("costs at most six calls, however many are marked", async () => {
    quick("VERDICT: D");
    const many = Array.from({ length: 9 }, (_, i) => `The Seller may disclose the price list ${"abcdefghi"[i]}.〔p1 "shall not disclose the price list"〕`).join(" ");
    expect(await citationProblems(PATH, 3, many)).toHaveLength(6);
    expect(generateText).toHaveBeenCalledTimes(6);
  });
});

describe("what the page settles by itself", () => {
  it("is corrected without asking any model", async () => {
    const answer = [
      'The setup fee is $500.〔p2 "setup fee is $350 per site"〕',
      'The deposit is at least $5,000.〔p3 "deposit shall not exceed $5,000"〕',
      'Notice is ninety days.〔p2 "ninety days written notice"〕',
      'It renews.〔p9 "renews yearly"〕',
    ].join(" ");
    expect((await citationProblems(PATH, 3, answer)).map((p) => p.why)).toEqual(["disagrees with the passage", "disagrees with the passage", "not on the page", "page out of range"]);
    expect(generateText).not.toHaveBeenCalled();
  });

  it("asks nothing when nothing is marked", async () => {
    expect(await citationProblems(PATH, 3, 'The setup fee is $350.〔p2 "setup fee is $350 per site"〕')).toEqual([]);
    expect(ensureRole).not.toHaveBeenCalled();
  });
});

describe("the note the model corrects by", () => {
  it("says what the passage reads, and nothing the passage does not bear out", async () => {
    quick("VERDICT: D");
    const note = citationCheckMessage(await citationProblems(PATH, 3, WORDING));
    expect(note).toContain('your sentence does not say what the passage does; the passage reads "The Seller shall not disclose the price list to any third party."');
    expect(note).not.toMatch(/does not state|shall not"?,|role swap/);
  });

  it("does not show the check's own shorthand", () => {
    const note = citationCheckMessage([
      { raw: '〔p1 "x"〕', why: "disagrees with the passage", unstated: ["role swap: 卖方 vs 买方"], passage: "运输费用由买方承担。" },
      { raw: '〔p2 "y"〕', why: "disagrees with the passage", unstated: ["$10 million (2024, not 2023)"], passage: "Revenue was $10 million in 2024." },
    ]);
    expect(note).not.toMatch(/role swap| vs |not 2023/);
    expect(note).toContain('the passage reads "运输费用由买方承担。"');
    expect(note).toContain('check "$10 million" in your sentence');
  });
});

describe("the record", () => {
  const draft = (claim: string, page: number, evidence: string) => ({ pages: [page], claim, evidence, stamp: "" });
  const wording = draft("The Seller may disclose the price list.", 1, "shall not disclose the price list");

  it("refuses a figure the page contradicts, and quotes the page", async () => {
    const refused = await checkTraceable(PATH, draft("The setup fee is $500.", 2, "setup fee is $350 per site"));
    expect(refused).toMatchObject({ mismatch: ["$500"] });
    expect(refused!.reason).toContain("The setup fee is $350 per site");
    expect(generateText).not.toHaveBeenCalled();
  });

  it("keeps a conclusion marked for its wording alone, unless the quick model finds the same", async () => {
    quick("VERDICT: S");
    expect(await checkTraceable(PATH, wording)).toBeNull();
    forgetReadings();
    ensureRole.mockResolvedValue(null);
    expect(await checkTraceable(PATH, wording)).toBeNull();
    ensureRole.mockResolvedValue({});
    quick("VERDICT: D");
    expect(await checkTraceable(PATH, wording)).toMatchObject({ mismatch: [] });
  });
});

describe("a quote that shares next to nothing with its sentence (62.0)", () => {
  const UNLIKE = 'Visitors must register at the gate.〔p2 "payable on signing"〕';

  it("is sent back once the quick model finds it is no evidence", async () => {
    quick("The passage is about a setup fee.\nVERDICT: D");
    const problems = await citationProblems(PATH, 3, UNLIKE);
    expect(problems).toMatchObject([{ why: "disagrees with the passage", raw: '〔p2 "payable on signing"〕' }]);
    expect(generateText.mock.calls.map(([o]) => o.system)).toEqual([SUPPORT_PROMPT]);
    expect(citationCheckMessage(problems)).toContain("your sentence does not say what the passage does; the passage reads");
  });

  it.each([
    ["the model finds it evidence", () => void quick("VERDICT: S")],
    ["the model gives no verdict", () => void quick("Hard to say.")],
    ["there is no model", () => void ensureRole.mockResolvedValue(null)],
  ])("stays when %s", async (_, set) => {
    set();
    expect(await citationProblems(PATH, 3, UNLIKE)).toEqual([]);
  });

  it("is asked about only where the words say nothing, and of three at most", async () => {
    quick("VERDICT: D");
    expect(await citationProblems(PATH, 3, 'The setup fee is paid on signing.〔p2 "payable on signing"〕 The main points are:〔p2 "payable on signing"〕')).toEqual([]);
    // Another of its quotes bears it out.
    expect(await citationProblems(PATH, 3, 'The setup fee is $350 per site 〔p2 "setup fee is $350 per site"〕〔p3 "in any year"〕.')).toEqual([]);
    // A figure worked out from it is not for the model to miss.
    expect(await citationProblems(PATH, 3, 'Two offices together cost 700 dollars.〔p2 "payable on signing"〕')).toEqual([]);
    expect(generateText).not.toHaveBeenCalled();
    const many = ["register at the gate", "park behind the hall", "wear a badge", "leave by noon", "keep to the path"].map((w) => `Visitors must ${w}.〔p2 "payable on signing"〕`).join(" ");
    expect(await citationProblems(PATH, 3, many)).toHaveLength(3);
  });
});

describe("a quote found for a sentence in another script (62.0)", () => {
  const found = async () => (await quotesThatHold(PATH, 3, ["卖方不得向任何第三方披露价格表。"], '1 → 〔p1 "shall not disclose the price list"〕'))!.map((m) => m.fixed);

  it("is put to it only when the quick model finds it says so", async () => {
    quick("VERDICT: S");
    expect(await found()).toEqual(['1 → 〔p1 "shall not disclose the price list"〕']);
    quick("VERDICT: D");
    expect(await found()).toEqual([""]);
    ensureRole.mockResolvedValue(null);
    expect(await found()).toEqual([""]);
  });
});
