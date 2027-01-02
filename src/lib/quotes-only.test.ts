import { beforeEach, describe, expect, it, vi } from "vitest";

const PAGES = vi.hoisted(() => [
  "The service fee is 5% of the contract price. The fee is due on delivery.",
  "Notice of termination is thirty days and must be in writing.",
  "The Buyer is a company registered in Paris.",
  "## 3 Design of Sieve-A\n\nThe sampling rate starts at one in 64. If the observed hit ratio has fallen by more than one point, the rate is doubled.",
]);
vi.mock("./doc-cache", async (orig) => {
  const actual = await orig<typeof import("./doc-cache")>();
  const pages = PAGES.map((text, i) => ({ page: i + 1, text, source: "text" }));
  const doc = { kind: "pdf", totalPages: 4, path: "/d.pdf", pages };
  return { docCache: Object.assign(Object.create(actual.docCache), { get: () => doc, getPages: () => pages }) };
});
vi.mock("./citation-check", async (orig) => {
  const actual = await orig<typeof import("./citation-check")>();
  const check = async (_: string, total: number, c: { pages: number[]; quote: string | null }) => {
    const passage = PAGES[c.pages[0]! - 1];
    if (c.pages[0]! > total) return { status: "outOfRange" };
    return passage?.includes(c.quote!) ? { status: "located", page: c.pages[0], rects: [], passage } : { status: "unlocated" };
  };
  return { ...actual, checkCitation: check, resolveCitation: async (...a: Parameters<typeof check>) => ({ check: await check(...a) }) };
});

import { __resetRunSteeringForTests } from "./agent-steering";
import { CITATION_MISSING_ID, fixCitations, takeCitationMoves, withoutFixLines } from "./citation-fixes";
import type { PageWiseUIMessage } from "./message-metadata";
import { checkCitationsOnce } from "./pagewise-chat-transport";
import { settledAnswer } from "./settled-answer";

const ANSWER = "The service fee is 5% of the price. Notice of termination is thirty days, in writing.\n\n- The buyer pays the courier itself.";

/** The answer as it stands once the model has replied to the note. */
async function answered(answer: string, reply: string, whole = true) {
  const queue = vi.fn();
  const step = checkCitationsOnce({ queue }, "/d.pdf", undefined, "What are the main terms?");
  await step({ text: answer });
  const [note, { id }] = queue.mock.calls[0] as [string, { id: string }];
  await step({ text: reply });
  const text = (t: string) => ({ type: "text", text: t });
  const parts = [{ type: "step-start" }, text(answer), { type: "steering-message", id, parts: [text(note)] }, { type: "step-start" }, text(reply)];
  const settled = settledAnswer({ id: "m", role: "assistant", parts } as unknown as PageWiseUIMessage, { whole, broke: false, moves: takeCitationMoves() });
  return { note, asked: queue.mock.calls.length, texts: settled.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])), settled };
}

beforeEach(() => __resetRunSteeringForTests());

describe("quotes for an answer that has none (59.0)", () => {
  it("asks for the quotes alone, and puts each at its sentence with the answer as it was", async () => {
    const { note, asked, texts, settled } = await answered(ANSWER, '1 → 〔p1 "The service fee is 5%"〕\n2 → 〔p2 "Notice of termination is thirty days"〕\n3 →');
    expect(note).toMatch(/Do not write the answer again/);
    expect(note).toMatch(/^1\. The service fee is 5% of the price$/m);
    expect(note).toMatch(/^3\. - The buyer pays the courier itself$/m);
    expect(asked).toBe(1);
    expect(texts).toEqual([
      'The service fee is 5% of the price 〔p1 "The service fee is 5%"〕. Notice of termination is thirty days, in writing 〔p2 "Notice of termination is thirty days"〕.\n\n- The buyer pays the courier itself.',
    ]);
    // Settled again, as an old conversation is when it opens, it is the same.
    expect(fixCitations(settled.parts as never[]).parts).toEqual(settled.parts);
  });

  it("leaves a sentence without a quote rather than give it one that does not say it", async () => {
    const reply = [
      '1 → 〔p1 "The fee is due on delivery"〕', // the passage has the figure; about the fee: it stands
      '2 → 〔p3 "The Buyer is a company"〕', // about something else
      '3 → 〔p3 "The Buyer pays the courier"〕', // not on the page
    ].join("\n");
    const { texts } = await answered(ANSWER.replace("5%", "7%"), reply);
    // 7% against 5% as well: none is put in, and no line is left behind.
    expect(texts).toEqual([ANSWER.replace("5%", "7%")]);
  });

  it("takes no heading for what is said under it, and the sentence that says it (61.0)", async () => {
    const said = "If the observed hit ratio falls by more than one point, the Sieve-A design doubles the sampling rate. Section three gives the design of Sieve-A.";
    const heading = '〔p4 "3 Design of Sieve-A"〕';
    expect((await answered(said, `1 → ${heading}\n2 → ${heading}`)).texts).toEqual([said]);
    const quote = '〔p4 "If the observed hit ratio has fallen by more than one point, the rate is doubled"〕';
    expect((await answered(said, `1 → ${heading} ${quote}\n2 →`)).texts).toEqual([said.replace("rate.", `rate ${quote}.`)]);
    // What stands beside it says it, and the quoted words do not.
    expect((await answered(said, '1 → 〔p4 "The sampling rate starts at one in 64"〕\n2 →')).texts).toEqual([said]);
  });

  it("puts a right quote's page right first, and takes the sentence written before it", async () => {
    const { texts } = await answered(ANSWER, '1. The service fee is 5% of the price 〔p2 "The service fee is 5% of the contract price"〕\n2. 〔p2 "must be in writing"〕');
    expect(texts[0]).toContain('5% of the price 〔p1 "The service fee is 5% of the contract price"〕.');
  });

  it("puts a row's in its last cell, and Chinese before its stop", () => {
    const settle = (answer: string, note: string, reply: string) =>
      fixCitations([
        { type: "text", text: answer },
        { type: "steering-message", id: `${CITATION_MISSING_ID}:1`, text: note },
        { type: "text", text: reply },
      ]).parts[0]!.text;
    expect(settle("| Term | Value |\n|---|---|\n| Fee | five percent |", "1. | Fee | five percent |", '1 → 〔p1 "a"〕')).toBe('| Term | Value |\n|---|---|\n| Fee | five percent 〔p1 "a"〕 |');
    expect(settle("费用为百分之五。通知期三十天。", "1. 费用为百分之五\n2. 通知期三十天", '2 → 〔p2 "三十天"〕')).toBe('费用为百分之五。通知期三十天〔p2 "三十天"〕。');
  });

  it("puts them in a table and in the prose after it, though the rows are asked about last", async () => {
    const answer = "| Term | Value |\n|---|---|\n| The service fee | 5% of the price |\n| Notice of termination | thirty days |\n\nNotice of termination is thirty days, in writing.";
    const { note, texts } = await answered(answer, '1 → 〔p2 "must be in writing"〕\n2 → 〔p1 "The service fee is 5%"〕\n3 → 〔p2 "Notice of termination is thirty days"〕');
    expect(note).toMatch(/^1\. Notice of termination is thirty days, in writing$/m);
    expect(texts[0]).toContain('| The service fee | 5% of the price 〔p1 "The service fee is 5%"〕 |');
    expect(texts[0]).toContain('| Notice of termination | thirty days 〔p2 "Notice of termination is thirty days"〕 |');
  });

  it("still takes the answer written again with its quotes", async () => {
    const again = 'The fee is 5% of the price 〔p1 "The service fee is 5%"〕. Notice is thirty days 〔p2 "thirty days"〕.';
    expect((await answered(ANSWER, again)).texts).toEqual([again]);
  });

  // 60.0: both recorded with qwen2.5:7b (contract-zh/list-02, gpl-3.0/crossPage-01), where the lines stood for the answer.
  it.each([
    ["more lines than sentences", [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}. → 〔p3 "第${"一二三"[(n - 1) % 3]}期"〕`).join("\n")],
    ["a marker never closed", '1. →\n2. →\n3. → 〔p1 "This License" refers to version 3 of the GNU General Public License. 〔p1〕 |\n4. → 〔p1 "Copyright" also means copyright-like laws. 〔p1〕 |\n5. →\n6. →'],
    ["none filled in", "1 →\n2 →\n3 →"],
    ["each said not to be there", "1 → 〔—〕\n2 → 〔—〕\n3 → 〔—〕"],
    ["numbers in brackets", '(1) → 〔p3 "nowhere"〕\n(7) → 〔p3 "Paris"〕'],
    ["bold numbers", '**1.** → 〔p3 "nowhere"〕\n**9.** → 〔p3 "Paris"〕'],
    ["a colon, and no arrow", '7: 〔p3 "Paris"〕\n8: 〔p3 "Paris"〕'],
    ["named sentences", 'Sentence 8 → 〔p3 "Paris"〕\nSentence 9 → 〔p3 "Paris"〕'],
    ["a lead-in", 'Here are the quotes:\n8 → 〔p3 "Paris"〕\n9 -> 〔p3 "Paris"〕'],
    ["a sentence of its own", '1 The price is low → 〔p3 "Paris"〕\n2 It ends soon → 〔p3 "Paris"〕'],
    ["no numbers", '〔p3 "Paris"〕\n〔p3 "The Buyer"〕'],
    ["arrows alone", '→ 〔p3 "Paris"〕\n→ 〔p3 "The Buyer"〕'],
  ])("keeps the answer when the lines cannot be used: %s", async (_, reply) => {
    const { asked, texts } = await answered(ANSWER, reply);
    expect(texts).toEqual([ANSWER]);
    expect(asked).toBe(1);
  });

  it("puts in the lines that are right, beside some that cannot be read", async () => {
    const want = ANSWER.replace("the price.", 'the price 〔p1 "The service fee is 5%"〕.');
    for (const bad of ['8 → 〔p2 "thirty days"〕', '2 → 〔p2 "thirty days']) expect((await answered(ANSWER, `(1) → 〔p1 "The service fee is 5%"〕\n${bad}`)).texts).toEqual([want]);
    expect((await answered(ANSWER, 'The service fee is 5% of the price → 〔p1 "The service fee is 5%"〕')).texts).toEqual([want]);
  });

  it("shows none of the lines while they come", () => {
    expect(withoutFixLines('1 → 〔p1 "The serv\n2 →\n3').trim()).toBe("");
    expect(withoutFixLines("1. The fee is 5%.")).toBe("1. The fee is 5%.");
  });

  it("drops the lines of a run that was stopped", async () => {
    const { texts } = await answered(ANSWER, '1 → 〔p1 "The service fee is 5%"〕\n2 → 〔p2 "Not', false);
    expect(texts.join("\n")).not.toContain("→");
  });
});
