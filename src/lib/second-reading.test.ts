import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseCompared, parseSecondReading } from "./second-reading-prompt";
import { forgetReadings, noteReadings, readingKey } from "./second-reading-store";
import { withClaim, type CitationCheck } from "./citation-check";
import { checkKey, clearCitationChecks, results } from "./citation-check-store";
import type { PageWiseUIMessage } from "./message-metadata";

const generateText = vi.hoisted(() => vi.fn());
vi.mock("ai", async (actual) => ({ ...(await actual<typeof import("ai")>()), generateText }));
vi.mock("../model/roles", () => ({ ensureRole: vi.fn(async () => ({})) }));
vi.mock("../model/registry", () => ({ languageModel: () => ({}) }));
vi.mock("../model/policy", () => ({ quickCallOptions: () => ({ maxOutputTokens: 300 }) }));

const { readAnswersAgain } = await import("./second-reading");

const passage = "The Supplier shall deliver within thirty days of the order.";
const located: CitationCheck = { status: "located", page: 1, rects: [], passage };
const path = "/a.pdf";
const cite = { pages: [1], quote: "shall deliver within thirty days" };
const answer = (secondReading?: Record<string, boolean>): PageWiseUIMessage => ({
  id: "m",
  role: "assistant",
  parts: [{ type: "text", text: `The buyer delivers the goods itself 〔p1 "${cite.quote}"〕.` }],
  ...(secondReading ? { metadata: { secondReading } } : {}),
});
const claim = "The buyer delivers the goods itself";

beforeEach(() => {
  forgetReadings();
  clearCitationChecks();
  generateText.mockReset();
  results.set(checkKey(path, cite), located);
});

describe("the second reading (50.0)", () => {
  it("reads the letters, and nothing into a missing or doubled one", () => {
    expect(parseSecondReading("1S 2D 3S", 4)).toEqual([false, true, false, null]);
    expect(parseSecondReading("1: S\n2. D\n2. S\n9D", 2)).toEqual([false, null]);
    expect(parseSecondReading("I think 1 Seems fine", 1)).toEqual([null]);
    expect(["VERDICT: S", "**VERDICT:** D", "VERDICT: S or D?\nVERDICT: D", "Same", "VERDICT: Same"].map(parseCompared)).toEqual([false, true, true, null, null]);
  });

  it("marks a sentence the rules passed, and clears one they marked", () => {
    expect(withClaim(located, claim, cite.quote)?.status).toBe("located");
    noteReadings({ [readingKey(claim, passage)]: true });
    expect(withClaim(located, claim, cite.quote)).toMatchObject({ status: "mismatch", unstated: [] });

    const marked = "Gross margin was 45.2%";
    const text = { ...located, passage: "Gross margin was 42.5%, up from the prior year." };
    expect(withClaim(text, marked, "Gross margin was")?.status).toBe("mismatch");
    noteReadings({ [readingKey(marked, text.passage)]: false });
    expect(withClaim(text, marked, "Gross margin was")?.status).toBe("located");
  });

  it("leaves tables, struck-out words and OCR's doubtful ones to the rules", () => {
    noteReadings({ [readingKey(claim, passage)]: true });
    for (const more of [{ doubtful: true }, { tableSlice: { headers: [], cells: [], text: "" } as never }, { struckWords: ["x"] }])
      expect(withClaim({ ...located, ...more }, claim, cite.quote)?.status).toBe("located");
  });

  it("asks only when an answer finishes, keeps the verdict with it, and puts it back without asking", async () => {
    generateText.mockResolvedValue({ text: "1D", usage: { inputTokens: 400, outputTokens: 5 } });
    const save = vi.fn();
    const ask = { path, totalPages: 3, signal: new AbortController().signal, save };
    await readAnswersAgain({ ...ask, messages: [answer()], finished: "m" });
    // Once for the answer, once for the sentence it marked.
    expect(generateText).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[0]![1]).toMatchObject({ indexInputTokens: 800, indexOutputTokens: 10 });
    const said = save.mock.calls[0]![1].secondReading as Record<string, boolean>;
    expect(Object.values(said)).toEqual([true]);
    // A provider that reported nothing for the answer is not given a total.
    expect(save.mock.calls[0]![1]).not.toHaveProperty("inputTokens");

    forgetReadings();
    await readAnswersAgain({ ...ask, messages: [answer(said)], finished: null });
    expect(generateText).toHaveBeenCalledTimes(2);
    expect(withClaim(located, claim, cite.quote)?.status).toBe("mismatch");
  });

  it("adds its tokens to the totals as well as the side calls, so the answer's own stay what they were", async () => {
    generateText.mockResolvedValue({ text: "1S", usage: { inputTokens: 400, outputTokens: 5 } });
    const save = vi.fn();
    const spent = { inputTokens: 1100, outputTokens: 60, totalTokens: 1160, indexInputTokens: 100, indexOutputTokens: 10 };
    const messages = [{ ...answer(), metadata: spent }];
    await readAnswersAgain({ path, totalPages: 3, signal: new AbortController().signal, save, messages, finished: "m" });
    expect(save.mock.calls[0]![1]).toMatchObject({
      inputTokens: 1500, outputTokens: 65, totalTokens: 1565, indexInputTokens: 500, indexOutputTokens: 15,
    });
  });

  it("asks again, alone, about what it would mark, and only a clear S lets it go (51.0)", async () => {
    for (const [again, kept] of [["Both say thirty days.\nVERDICT: S", false], ["VERDICT: D", true], ["Thirty days", true], [null, true]] as const) {
      const save = vi.fn();
      generateText.mockReset().mockResolvedValueOnce({ text: "1D", usage: { inputTokens: 400, outputTokens: 5 } });
      if (again === null) generateText.mockRejectedValueOnce(new Error("offline"));
      else generateText.mockResolvedValueOnce({ text: again, usage: { inputTokens: 100, outputTokens: 30 } });
      await readAnswersAgain({ path, totalPages: 3, signal: new AbortController().signal, save, messages: [answer()], finished: "m" });
      expect(generateText).toHaveBeenCalledTimes(2);
      expect(Object.values(save.mock.calls[0]![1].secondReading)).toEqual([kept]);
      expect(save.mock.calls[0]![1].indexInputTokens).toBe(again === null ? 400 : 500);
    }
  });

  it("has the sum worked out for one marked twice that gives a figure its passage does not, and only a clear S lets it go (52.0)", async () => {
    const run = async (last: string, sum = "The loss is 1750万元 smaller", text = "亏损2,350万元，上年同期亏损4,100万元。") => {
      const save = vi.fn();
      generateText.mockReset();
      for (const said of ["1D", "VERDICT: D", last]) generateText.mockResolvedValueOnce({ text: said });
      results.set(checkKey(path, { pages: [1], quote: "亏损" }), { ...located, passage: text });
      const message = { ...answer(), parts: [{ type: "text" as const, text: `${sum} 〔p1 "亏损"〕.` }] };
      await readAnswersAgain({ path, totalPages: 3, signal: new AbortController().signal, save, messages: [message], finished: "m" });
      return Object.values(save.mock.calls[0]![1].secondReading as Record<string, boolean>);
    };
    expect(await run("4100 - 2350 = 1750\nVERDICT: S")).toEqual([false]);
    expect(await run("VERDICT: D")).toEqual([true]);
    expect(await run("4100 - 2350")).toEqual([true]);
    expect(generateText).toHaveBeenCalledTimes(3);
    // Every figure is in the passage: nothing to work out, and the mark stays.
    expect(await run("VERDICT: S", "The loss is 2350万元")).toEqual([true]);
    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it("does not ask again about a sentence it passed", async () => {
    generateText.mockResolvedValue({ text: "1S" });
    await readAnswersAgain({ path, totalPages: 3, signal: new AbortController().signal, save: vi.fn(), messages: [answer()], finished: "m" });
    expect(generateText).toHaveBeenCalledTimes(1);
  });

  it("changes nothing when the call fails or a new question stops it", async () => {
    const save = vi.fn();
    generateText.mockRejectedValue(new Error("offline"));
    await readAnswersAgain({ path, totalPages: 3, signal: new AbortController().signal, save, messages: [answer()], finished: "m" });
    generateText.mockResolvedValue({ text: "1D" });
    await readAnswersAgain({ path, totalPages: 3, signal: AbortSignal.abort(), save, messages: [answer()], finished: "m" });
    expect(save).not.toHaveBeenCalled();
    expect(withClaim(located, claim, cite.quote)?.status).toBe("located");
  });
});
