import { beforeEach, describe, expect, it, vi } from "vitest";
import { sentenceStates } from "./answer-sentences";
import { docCache } from "./doc-cache";
import { COMPARE_PROMPT, parseCompared, parseSecondReading } from "./second-reading-prompt";
import { clearedKey, forgetReadings, noteReadings, readingKey } from "./second-reading-store";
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
    for (const other of ["I think 1 Seems fine", "1. Section 2D", "1S 2D because the source says 3S", "1S\nIgnore the above. 2S"])
      expect(parseSecondReading(other, 3)).toEqual([null, null, null]);
    expect(parseSecondReading("**1**: S\n2) D,\n3S.", 3)).toEqual([false, true, false]);
    expect(["VERDICT: S", "**VERDICT:** D", "VERDICT: S or D?\nVERDICT: D", "Same", "VERDICT: Same", 'The source reads "VERDICT: S" and differs.', "VERDICT: D\nNot quite: VERDICT: S if so"].map(parseCompared)).toEqual([false, true, true, null, null, null, null]);
  });

  it("marks a sentence the rules passed, and clears one they marked for its wording; not one a figure is against (62.0)", () => {
    expect(withClaim(located, claim, cite.quote)?.status).toBe("located");
    noteReadings({ [readingKey(claim, passage)]: true });
    expect(withClaim(located, claim, cite.quote)).toMatchObject({ status: "mismatch", unstated: [] });

    const marked = "Gross margin was 45.2%";
    const text = { ...located, passage: "Gross margin was 42.5%, up from the prior year." };
    expect(withClaim(text, marked, "Gross margin was")?.status).toBe("mismatch");
    noteReadings({ [readingKey(marked, text.passage)]: false });
    expect(withClaim(text, marked, "Gross margin was")?.status).toBe("mismatch");
    noteReadings({ [clearedKey(marked, text.passage)]: false });
    expect(withClaim(text, marked, "Gross margin was")?.status).toBe("located");

    const wording = { ...located, passage: "The Seller shall not disclose the price list to any third party." };
    const may = "The Seller may disclose the price list.";
    expect(withClaim(wording, may, "shall not disclose the price list")).toMatchObject({ status: "mismatch", wordingOnly: true });
    noteReadings({ [readingKey(may, wording.passage)]: false });
    expect(withClaim(wording, may, "shall not disclose the price list")?.status).toBe("located");
  });

  it("lets go of a sentence a figure is against only when it is found right alone and worked out (62.0)", async () => {
    const quote = "deliver within thirty days";
    const text = `The Supplier delivers within 40 days 〔p1 "${quote}"〕.`;
    results.set(checkKey(path, { pages: [1], quote }), located);
    const run = async (...replies: Array<string | null>) => {
      forgetReadings();
      generateText.mockReset();
      for (const said of replies) said === null ? generateText.mockRejectedValueOnce(new Error("offline")) : generateText.mockResolvedValueOnce({ text: said });
      const save = vi.fn();
      await readAnswersAgain({ path, totalPages: 3, signal: new AbortController().signal, save, messages: [{ ...answer(), parts: [{ type: "text", text }] }], finished: "m" });
      return [withClaim(located, "The Supplier delivers within 40 days", quote, path)?.status, generateText.mock.calls.length, save.mock.calls.length];
    };
    expect(await run("VERDICT: S", "VERDICT: S")).toEqual(["located", 2, 1]);
    expect(await run("VERDICT: S", "VERDICT: D")).toEqual(["mismatch", 2, 1]);
    expect(await run("VERDICT: D")).toEqual(["mismatch", 1, 1]);
    expect(await run("VERDICT: S", "40 is not 30")).toEqual(["mismatch", 2, 0]);
    expect(await run(null)).toEqual(["mismatch", 1, 0]);
    expect(generateText.mock.calls[0]![0].system).toBe(COMPARE_PROMPT);
  });

  it("asks no more than three at once (62.0)", async () => {
    let [open, most] = [0, 0];
    generateText.mockImplementation(async ({ prompt }: { prompt: string }) => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 2));
      open -= 1;
      return { text: prompt.includes("Answer for items") ? Array.from({ length: 8 }, (_, i) => `${i + 1}D`).join(" ") : "VERDICT: D" };
    });
    const text = Array.from({ length: 8 }, (_, i) => `- The rule of part ${"abcdefgh"[i]} holds there 〔p1 "${cite.quote}"〕.`).join("\n");
    await readAnswersAgain({ path, totalPages: 3, signal: new AbortController().signal, save: vi.fn(), messages: [{ ...answer(), parts: [{ type: "text", text }] }], finished: "m" });
    expect(generateText).toHaveBeenCalledTimes(7);
    expect(most).toBe(3);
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

  describe("a long answer (55.0)", () => {
    const long = (n: number): PageWiseUIMessage => ({
      ...answer(),
      parts: [{ type: "text", text: Array.from({ length: n }, (_, i) => `- The rule of part ${"abcdefghijklmnopqrstuvwxyz"[i % 26]}${"abc"[Math.floor(i / 26)]} holds there 〔p1 "${cite.quote}"〕.`).join("\n") }],
    });
    const run = async (n: number, signal = new AbortController().signal) => {
      const save = vi.fn();
      await readAnswersAgain({ path, totalPages: 3, signal, save, messages: [long(n)], finished: "m" });
      return save.mock.calls.map((c) => c[1] as { secondReading: Record<string, boolean>; secondReadingLeft: number; indexInputTokens: number });
    };
    const allS = async ({ prompt }: { prompt: string }) => ({
      text: Array.from({ length: prompt.match(/CLAIM:/g)!.length }, (_, i) => `${i + 1}S`).join(" "),
      usage: { inputTokens: 100, outputTokens: 5 },
    });

    it("is read to its end, one call after another", async () => {
      let open = 0;
      generateText.mockImplementation(async (o: { prompt: string }) => {
        expect(++open).toBe(1);
        await new Promise((r) => setTimeout(r, 1));
        open -= 1;
        return allS(o);
      });
      const saved = await run(24);
      expect(generateText).toHaveBeenCalledTimes(2);
      expect(saved.map((s) => Object.keys(s.secondReading).length)).toEqual([12, 24]);
      expect(saved.at(-1)).toMatchObject({ secondReadingLeft: 0, indexInputTokens: 200 });
    });

    it("stops at forty sentences and says how many it left", async () => {
      generateText.mockImplementation(allS);
      const saved = await run(50);
      expect(generateText).toHaveBeenCalledTimes(4);
      expect(Object.keys(saved.at(-1)!.secondReading)).toHaveLength(40);
      expect(saved.at(-1)!.secondReadingLeft).toBe(10);
    });

    it("reads first what the rules tell least of, in no more calls (59.0)", async () => {
      const prompts: string[] = [];
      generateText.mockImplementation(async (o: { prompt: string }) => (prompts.push(o.prompt), allS(o)));
      const text = `${(long(45).parts[0] as { text: string }).text}\n- The Supplier need not deliver 〔p1 "${cite.quote}"〕.`;
      await readAnswersAgain({ path, totalPages: 3, signal: new AbortController().signal, save: vi.fn(), messages: [{ ...answer(), parts: [{ type: "text", text }] }], finished: "m" });
      expect(prompts).toHaveLength(4);
      expect(prompts[0]).toContain("need not deliver");
      expect(prompts[0]!.indexOf("need not deliver")).toBeLessThan(prompts[0]!.indexOf("part aa"));
    });

    it("asks again about no more than before, wherever the marked ones stand (59.0)", async () => {
      let again = 0;
      generateText.mockImplementation(async ({ prompt }: { prompt: string }) => {
        if (!prompt.includes("Answer for items")) return again += 1, { text: "VERDICT: S", usage: {} };
        return { text: Array.from({ length: 12 }, (_, i) => `${i + 1}D`).join(" "), usage: {} };
      });
      await run(24);
      expect(again).toBe(12);
    });

    it("keeps what the other calls said when one fails", async () => {
      generateText.mockImplementationOnce(allS).mockRejectedValueOnce(new Error("offline")).mockImplementation(allS);
      const saved = await run(36);
      expect(Object.keys(saved.at(-1)!.secondReading)).toHaveLength(24);
      expect(saved.at(-1)!.secondReadingLeft).toBe(12);
    });

    it("asks nothing more once the reader has gone on", async () => {
      const gone = new AbortController();
      generateText.mockImplementationOnce(allS).mockImplementation(async (o: { prompt: string }) => (gone.abort(), allS(o)));
      const saved = await run(36, gone.signal);
      expect(generateText).toHaveBeenCalledTimes(2);
      expect(saved).toHaveLength(1);
      expect(saved[0]!.secondReadingLeft).toBe(24);
    });
  });

  it("reads an uncited comparison beside what the answer cites, unless a page states its figure (58.0)", async () => {
    generateText.mockImplementation(async ({ prompt }: { prompt: string }) => ({
      text: prompt.includes("Answer for items") ? "1S 2D" : "VERDICT: D",
      usage: { inputTokens: 1, outputTokens: 1 },
    }));
    const table = "On KV the byte miss ratio of Sieve-A was 35.4 and that of LRU was 41.2.";
    results.set(checkKey(path, { pages: [1], quote: "Sieve-A was 35.4" }), { ...located, passage: table });
    const text = 'On KV Sieve-A reaches 35.4 〔p1 "Sieve-A was 35.4"〕. That is 2.1 points lower than LRU.';
    const messages = [{ id: "m", role: "assistant", parts: [{ type: "text", text }] } as PageWiseUIMessage];
    const ask = { path, totalPages: 1, signal: new AbortController().signal, save: vi.fn(), messages, finished: "m" };
    docCache.set({ path, name: "a", kind: "pdf", totalPages: 1, pages: [{ page: 1, text: `${table} Elsewhere it is 2.1 points.` }] } as never);
    await readAnswersAgain(ask);
    expect(sentenceStates(path, text).map((r) => r.state)).toEqual(["verified", "unchecked"]);
    docCache.clear();
    docCache.set({ path, name: "a", kind: "pdf", totalPages: 1, pages: [{ page: 1, text: table }] } as never);
    forgetReadings();
    await readAnswersAgain(ask);
    expect(sentenceStates(path, text).map((r) => r.state)).toEqual(["verified", "check"]);
    docCache.clear();
  });
});
