/**
 * The scorer against answers whose grade is known (v48). It read every
 * citation as not found from 40.0 to 47.1 and nothing noticed, because its
 * numbers were only ever read, never held to an expected value.
 */
import { describe, expect, it } from "vitest";
import type { DumpDoc } from "./corpus";
import { QUESTIONS, answerWordings } from "../questions";
import { score, scoreByKind, type Recording } from "./score";

const run = (text: string, y: number) => ({ text, rect: { x: 72, y, width: 400, height: 10 } });
const page = (n: number, lines: string[]) => ({
  page: n,
  text: lines.join("\n"),
  needs_vision: false,
  items: lines.map((l, i) => run(l, 700 - 14 * i)),
  items_error: null,
});

const DOC: DumpDoc = {
  id: "known",
  file: "known.pdf",
  page_count: 3,
  pages: [
    page(1, ["The Supplier shall deliver the goods within 30 days of the order date.", "Risk passes to the Buyer on delivery."]),
    page(2, ["Late payment bears interest at 5% per year on the unpaid amount.", "The warranty period is 24 months from acceptance."]),
    page(3, []),
  ],
};

const rec = (id: string, answer: string, more: Partial<Recording> = {}): Recording => ({
  id,
  kind: "lookup",
  doc: "known",
  question: "?",
  answerWording: null,
  model: "scripted",
  answer,
  error: null,
  steps: 1,
  ...more,
});

const RECS: Recording[] = [
  // Two quotes that hold, on the page the answer rests on.
  rec(
    "holds",
    'Goods arrive within 30 days〔p1 "deliver the goods within 30 days"〕. Risk passes on delivery〔p1 "Risk passes to the Buyer on delivery"〕.',
    { answerWording: "within 30 days of the order date", facts: ["30 days"], toolCalls: [["search"], ["read", "read"]] },
  ),
  // A quote nobody wrote, and a real one cited to the wrong page.
  rec(
    "invented",
    'The Buyer may cancel at will〔p1 "the Buyer may cancel this agreement at will"〕. The warranty lasts 24 months〔p1 "The warranty period is 24 months"〕.',
    { answerWording: "The warranty period is 24 months", facts: ["24 months", "acceptance"] },
  ),
  // The words are there; the figure in the sentence is not.
  rec("wrong figure", 'Late payment bears interest at 9% per year〔p2 "Late payment bears interest at"〕.'),
  // Past the end, and on a page with no text.
  rec("no such page", 'Notices go by post〔p9 "notices shall be sent by registered post"〕.'),
  rec("unreadable", 'The annex lists the parts〔p3 "the parts listed in this annex"〕.'),
  // The right refusal.
  rec("absent", "The document does not state a governing law 〔—〕.", { kind: "none" }),
  // The model failed.
  rec("failed", "", { error: "timeout" }),
];

const docs = new Map([[DOC.id, DOC]]);

describe("the scorer, against answers whose grade is known", () => {
  it("counts each citation as the app would", async () => {
    expect(await score(RECS, docs)).toMatchObject({
      answers: 7,
      errors: 1,
      cited: 5,
      citations: 7,
      quoted: 6,
      located: 2,
      mismatch: 1,
      unfound: 2,
      unreadable: 1,
      outOfRange: 1,
      paged: 2,
      rightPage: 1,
    });
  });

  it("grades by kind, with invented quotes apart from wrong pages", async () => {
    const [lookup, none] = await scoreByKind(RECS, docs);
    expect(lookup).toMatchObject({
      kind: "lookup",
      answers: 6,
      errors: 1,
      quoted: 6,
      located: 2,
      paged: 2,
      rightPage: 1,
      withFacts: 2,
      factShare: 1.5,
      fabricated: 2,
      withTools: 1,
      toolCalls: 3,
    });
    expect(none).toMatchObject({ kind: "none", answers: 1, saysNo: 1, refused: 1 });
  });

  it("gives an all-correct recording full marks, so a broken check cannot pass as a weak model", async () => {
    const s = await score([RECS[0]!], docs);
    expect([s.located, s.quoted, s.verified, s.marked]).toEqual([2, 2, 2, 2]);
  });

  it("counts the quotes whose own words say what the sentence says (61.0)", async () => {
    const quotes = async (answer: string) => {
      const s = await score([rec("q", answer)], docs);
      return [s.located + s.mismatch, s.judged, s.supported];
    };
    expect(await quotes(RECS[0]!.answer)).toEqual([2, 2, 2]);
    // On its page, and about something else; a figure of its own; a lead-in.
    expect(await quotes('The warranty lasts two years〔p2 "Late payment bears interest at 5%"〕.')).toEqual([1, 1, 0]);
    expect(await quotes('Late payment bears interest at 9% per year〔p2 "Late payment bears interest at 5% per year"〕.')).toEqual([1, 1, 0]);
    expect(await quotes('The document says:〔p2 "Late payment bears interest at 5% per year"〕')).toEqual([1, 0, 0]);
  });

  it("says why an answer has no right page (58.0)", async () => {
    const asked = { answerWording: "The warranty period is 24 months" };
    const s = await score(
      [
        rec("none", "The warranty is 24 months.", { ...asked, pagesSent: [1, 2] }),
        rec("wrong", "The warranty is 24 months〔p1〕.", { ...asked, pagesSent: [1, 2] }),
        rec("unread", "The warranty is 24 months〔p1〕.", { ...asked, pagesSent: [1] }),
        rec("old", "The warranty is 24 months.", asked),
      ],
      docs,
    );
    expect([s.rightPage, s.noCitation, s.wrongPage, s.pageNotRead]).toEqual([0, 2, 1, 1]);
  });

  it("does not ask for the page the question itself quotes (58.0)", async () => {
    const q = QUESTIONS.find((x) => x.doc === "paper-en" && x.given?.startsWith("16 KiB"))!;
    expect(answerWordings(q)).toEqual(["Memory use is fixed"]);
    const paper: DumpDoc = { ...DOC, id: "paper-en", pages: [page(1, [q.given!]), page(2, ["Memory use is fixed by the design."])], page_count: 2 };
    const s = await score([rec(q.id, "It is two arrays〔p2〕.", { doc: "paper-en", answerWordings: q.answers })], new Map([["paper-en", paper]]));
    expect(s.rightPage).toBe(1);
  });
});
