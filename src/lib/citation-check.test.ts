import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TextItemRect } from "./types";

/** What `page_text_items` answers per page: runs, an empty page, or an error. */
let pages: Record<number, TextItemRect[] | Error> = {};
let reads = 0;
vi.mock("./pdf", () => ({
  pageTextItems: async (_path: string, page: number) => {
    reads += 1;
    const answer = pages[page];
    if (answer instanceof Error) throw answer;
    return answer ?? [];
  },
}));

/** What local OCR reads per page, for pages with no text layer. */
let recognised: Record<number, TextItemRect[]> = {};
let ocrOn = true;
/** Mean word confidence OCR reports for every page. */
let ocrConfidence = 90;
vi.mock("./ocr/ocr-service", () => ({
  ocrEnabled: () => ocrOn,
  ocrPage: async (_path: string, page: number) =>
    recognised[page] ? { page, items: recognised[page], text: "", confidence: ocrConfidence, ms: 1 } : null,
}));
vi.mock("./doc-cache", () => ({
  docCache: { get: () => ({ kind: "pdf" }) },
}));

import { clearFindingAnchors, placeFinding } from "./finding-anchors";
import type { Finding } from "./finding-store";
import { MIN_QUOTE_CHARS } from "./quote-locate";
import {
  cachedCitationCheck,
  checkAnswer,
  checkCitation,
  checksEpoch,
  clearCitationChecks,
  tallyCitations,
  withClaim,
} from "./citation-check";
import { ocrTextReplaced } from "./ocr/ocr-events";
import { MAX_PAGE_TEXT } from "./passage";
import { verifiedSentences } from "./answer-sentences";

const PATH = "/docs/contract.pdf";
const run = (text: string, y = 700): TextItemRect => ({ text, rect: { x: 72, y, width: 400, height: 12 } });

beforeEach(() => {
  pages = {};
  recognised = {};
  ocrOn = true;
  ocrConfidence = 90;
  reads = 0;
  clearFindingAnchors();
  clearCitationChecks();
});

describe("checkCitation", () => {
  it("locates a quote on the page it names, with where it is", async () => {
    pages[5] = [run("每逾期一日按逾期金额的万分之三向乙方"), run("支付违约金。", 686)];
    const check = await checkCitation(PATH, 10, { pages: [5], quote: "按逾期金额的万分之三向乙方支付违约金" });
    expect(check.status).toBe("located");
    expect(check.page).toBe(5);
    expect(check.rects).toHaveLength(2);
  });

  it("says unlocated only when the page has text and not these words", async () => {
    pages[5] = [run("每逾期一日按逾期金额的万分之三")];
    expect((await checkCitation(PATH, 10, { pages: [5], quote: "按逾期金额的万分之五" })).status).toBe("unlocated");
  });

  it("never accuses a page it could not read", async () => {
    pages[5] = []; // a scan: no text layer
    expect((await checkCitation(PATH, 10, { pages: [5], quote: "按逾期金额的万分之五" })).status).toBe("unreadable");
    pages[6] = new Error("ipc");
    expect((await checkCitation(PATH, 10, { pages: [6], quote: "按逾期金额的万分之五" })).status).toBe("unreadable");
  });

  it("withholds the accusation when one of a range's pages could not be read", async () => {
    pages[5] = [run("something else entirely")];
    pages[6] = [];
    expect((await checkCitation(PATH, 10, { pages: [5, 6], quote: "the words cited here" })).status).toBe("unreadable");
  });

  it("finds a quote on any page of a range", async () => {
    pages[5] = [run("nothing here of note")];
    pages[6] = [run("the words cited here, exactly")];
    const check = await checkCitation(PATH, 10, { pages: [5, 6], quote: "the words cited here" });
    expect(check).toMatchObject({ status: "located", page: 6 });
  });

  it("flags a page past the end without reading anything", async () => {
    expect((await checkCitation(PATH, 3, { pages: [999], quote: "anything at all" })).status).toBe("outOfRange");
    expect(reads).toBe(0);
  });

  it("treats a page-only citation as unchecked, and a quote too short to check as tooShort", async () => {
    pages[2] = [run("Revenue fell.")];
    expect((await checkCitation(PATH, 3, { pages: [2], quote: null })).status).toBe("unchecked");
    // A quote under MIN_QUOTE_CHARS is its own state (20.0): the reader is
    // told it is too short, rather than shown nothing at all.
    expect("fell".length).toBeLessThan(MIN_QUOTE_CHARS);
    expect((await checkCitation(PATH, 3, { pages: [2], quote: "fell" })).status).toBe("tooShort");
    expect((await checkCitation(PATH, 3, { pages: [2], quote: "Revenue fell" })).status).toBe("located");
  });

  it("reads each page once and remembers the answer for a synchronous caller", async () => {
    pages[1] = [run("the quick brown fox jumps")];
    const c = { pages: [1], quote: "quick brown fox" };
    expect(cachedCitationCheck(PATH, c)).toBeNull();
    await Promise.all([checkCitation(PATH, 3, c), checkCitation(PATH, 3, c)]);
    await checkCitation(PATH, 3, { pages: [1], quote: "brown fox jumps" });
    expect(reads).toBe(1);
    expect(cachedCitationCheck(PATH, c)?.status).toBe("located");
  });

  it("re-checks after a failed read instead of keeping the failure", async () => {
    pages[1] = new Error("ipc");
    const c = { pages: [1], quote: "quick brown fox" };
    expect((await checkCitation(PATH, 3, c)).status).toBe("unreadable");
    pages[1] = [run("the quick brown fox jumps")];
    expect((await checkCitation(PATH, 3, c)).status).toBe("located");
  });
});

describe("on a scanned page (14.0)", () => {
  it("locates a quote among the words OCR recognised, with where they are", async () => {
    recognised[3] = "The filter admits a newcomer only if it is popular".split(" ").map((w, i) => ({
      text: w,
      rect: { x: 72 + i * 40, y: 500, width: 36, height: 11 },
    }));
    const check = await checkCitation(PATH, 10, { pages: [3], quote: "admits a newcomer only if it is popular" });
    expect(check.status).toBe("located");
    expect(check.rects!.length).toBeGreaterThan(0);
  });

  it("calls a quote OCR did not recognise unconfirmed, never unlocated", async () => {
    recognised[3] = [run("The filter admits a newcomer only if it is popular")];
    const check = await checkCitation(PATH, 10, { pages: [3], quote: "the committee rejected every newcomer" });
    expect(check.status).toBe("unconfirmed");
  });

  it("still says unlocated for a page with a real text layer", async () => {
    pages[4] = [run("The filter admits a newcomer only if it is popular")];
    recognised[4] = [run("the committee rejected every newcomer")];
    const check = await checkCitation(PATH, 10, { pages: [4], quote: "the committee rejected every newcomer" });
    expect(check.status).toBe("unlocated");
  });

  it("keeps the first named page's text when the words are not found, for a model to read (22.0)", async () => {
    pages[5] = [run("The filter admits a newcomer"), run("only if it is   popular", 686)];
    const check = await checkCitation(PATH, 10, { pages: [5], quote: "the committee rejected every newcomer" });
    expect(check.status).toBe("unlocated");
    expect(check.pageText).toEqual({ page: 5, text: "The filter admits a newcomer only if it is popular" });

    pages[7] = [run("x".repeat(MAX_PAGE_TEXT + 1))];
    const dense = await checkCitation(PATH, 10, { pages: [7], quote: "the committee rejected every newcomer" });
    expect(dense.status).toBe("unlocated");
    expect(dense.pageText, "a page past the cap is not sent cut short").toBeUndefined();

    recognised[6] = [run("Recognised words of a scan")];
    const scanned = await checkCitation(PATH, 10, { pages: [6], quote: "the committee rejected every newcomer" });
    expect(scanned.status).toBe("unconfirmed");
    expect(scanned.pageText?.text).toBe("Recognised words of a scan");
  });

  it("calls a disagreeing number unconfirmed on a page OCR read poorly, a mismatch on one it read well (v31 A7)", async () => {
    const quote = "The monthly fee is 1,200 dollars";
    const claim = "The monthly fee is 1,800 dollars.";
    recognised[3] = [run("The monthly fee is 1,200 dollars, payable in advance.")];
    ocrConfidence = 92;
    expect(withClaim(await checkCitation(PATH, 10, { pages: [3], quote }), claim, quote, PATH)?.status).toBe("mismatch");
    expect((await placeFinding(PATH, { id: "f1", claim, evidence: quote, pages: [3] } as Finding)).status).toBe("mismatch");

    clearFindingAnchors();
    clearCitationChecks();
    ocrConfidence = 55;
    const doubtful = withClaim(await checkCitation(PATH, 10, { pages: [3], quote }), claim, quote, PATH);
    expect(doubtful?.status).toBe("unconfirmed");
    expect(doubtful?.pageText?.page).toBe(3);
    expect((await placeFinding(PATH, { id: "f2", claim, evidence: quote, pages: [3] } as Finding)).status).toBe("unconfirmed");
    // Agreement is still agreement, however the page was read.
    expect(withClaim(await checkCitation(PATH, 10, { pages: [3], quote }), "The monthly fee is 1,200 dollars.", quote, PATH)?.status).toBe("located");
  });

  it("treats a quote across a page break the same when either page was read poorly (Codex on #179)", async () => {
    const quote = "The monthly fee is 1,200 dollars payable";
    const claim = "The monthly fee is 1,800 dollars payable.";
    recognised[3] = [run("The monthly fee is")];
    recognised[4] = [run("1,200 dollars payable in advance.")];
    ocrConfidence = 55;
    const check = await checkCitation(PATH, 10, { pages: [3, 4], quote });
    expect(check.secondPage?.page).toBe(4);
    expect(withClaim(check, claim, quote, PATH)?.status).toBe("unconfirmed");
    expect((await placeFinding(PATH, { id: "f3", claim, evidence: quote, pages: [3, 4] } as Finding)).status).toBe("unconfirmed");
  });

  it("withholds the accusation when one of the named pages is a scan", async () => {
    pages[4] = [run("Nothing relevant here at all, only other words")];
    recognised[5] = [run("Other recognised words entirely")];
    const check = await checkCitation(PATH, 10, { pages: [4, 5], quote: "the committee rejected every newcomer" });
    expect(check.status).toBe("unconfirmed");
  });
});

describe("tallyCitations", () => {
  it("counts one answer's distinct citations by status", async () => {
    pages[1] = [run("the quick brown fox jumps over")];
    // The same citation for the same sentence ("A" twice) is one citation.
    const md = 'A〔p1 "quick brown fox"〕 B〔p1 "slow green turtle"〕 C〔p1〕 D〔p9 "x y z w"〕 A〔p1 "quick brown fox"〕';
    expect(tallyCitations(PATH, md)).toMatchObject({ total: 4, pending: 4 });
    const tally = await checkAnswer(PATH, 3, md);
    expect(tally).toEqual({ total: 4, located: 1, unlocated: 1, unreadable: 0, unconfirmed: 0, mismatch: 0, unchecked: 1, tooShort: 0, outOfRange: 1, pending: 0 });
  });

  it("counts one citation under two different sentences twice (v31 R-20)", async () => {
    // The tally deduped by citation alone, so a second sentence the same
    // quote fails to support was hidden behind the first one's green.
    pages[1] = [run("The deposit is 30% of the contract price.")];
    const md = 'The deposit is 30%〔p1 "deposit is 30% of the contract price"〕. The balance is 80%〔p1 "deposit is 30% of the contract price"〕.';
    const tally = await checkAnswer(PATH, 3, md);
    expect(tally).toMatchObject({ total: 2, located: 1, mismatch: 1 });
  });
});

describe("an ellipsis over a negation (v31 R-04)", () => {
  it("is not a clean find when the sentence drops what the ellipsis skipped", async () => {
    pages[1] = [run("The Buyer shall not be required to reimburse the Seller for freight charges.")];
    const quote = "The Buyer shall … reimburse the Seller for freight";
    const lie = await checkAnswer(PATH, 3, `The Buyer reimburses the Seller for freight〔p1 "${quote}"〕.`);
    expect(lie).toMatchObject({ total: 1, mismatch: 1 });
    const honest = await checkAnswer(PATH, 3, `The Buyer does not have to reimburse the Seller for freight〔p1 "${quote}"〕.`);
    expect(honest).toMatchObject({ total: 1, located: 1 });
  });

  it("is read against the occurrence the sentence states, not the first one on the page (v31.1)", async () => {
    pages[1] = [
      run("1. The Buyer shall not pay the invoice before delivery.", 700),
      run("2. The Buyer shall promptly pay the invoice upon delivery.", 686),
    ];
    const quote = "The Buyer shall … pay the invoice";
    const claim = "The Buyer shall promptly pay the invoice";
    expect(await checkAnswer(PATH, 3, `${claim}〔p1 "${quote}"〕.`)).toMatchObject({ total: 1, located: 1 });
    expect(await checkAnswer(PATH, 3, `The Buyer shall pay the invoice〔p1 "${quote}"〕.`)).toMatchObject({ total: 1, mismatch: 1 });
    expect((await placeFinding(PATH, { id: "e1", claim, evidence: quote, pages: [1] } as Finding)).status).toBe("located");
  });
});

describe("a quote across a page break with an ellipsis at its edge (v31.1)", () => {
  it("is located", async () => {
    pages[3] = [run("Either party may terminate this Agreement by giving")];
    pages[4] = [run("ninety days written notice to the other party.")];
    for (const quote of ["… terminate this Agreement by giving ninety days written notice …", "...terminate this Agreement by giving ninety days written notice..."]) {
      clearCitationChecks();
      expect((await checkCitation(PATH, 10, { pages: [3, 4], quote })).secondPage?.page).toBe(4);
      expect((await placeFinding(PATH, { id: quote, claim: "Either party may terminate on ninety days notice", evidence: quote, pages: [3, 4] } as Finding)).status).toBe("located");
    }
  });
});

describe("verifiedSentences", () => {
  it("returns every located sentence once, and terminates", async () => {
    // Regression: a shared global regex had its lastIndex reset inside this
    // loop, which never ended — the app froze on the first verified answer.
    pages[1] = [run("the quick brown fox jumps over the lazy dog")];
    const md = 'Foxes are quick〔p1 "quick brown fox"〕. Dogs are lazy〔p1 "the lazy dog"〕. Cats fly〔p1 "cats can fly"〕.';
    await checkAnswer(PATH, 3, md);
    expect(verifiedSentences(PATH, md)).toEqual([
      { claim: "Foxes are quick", page: 1, quote: "quick brown fox" },
      { claim: "Dogs are lazy", page: 1, quote: "the lazy dog" },
    ]);
  });
});

describe("B10: a citation found unreadable is checked again (16.0)", () => {
  const quote = "按逾期金额的万分之三向乙方";

  it("once OCR is turned on", async () => {
    ocrOn = false;
    pages[2] = [];
    recognised[2] = [run("每逾期一日按逾期金额的万分之三向乙方")];
    expect((await checkCitation(PATH, 10, { pages: [2], quote })).status).toBe("unreadable");
    ocrOn = true;
    expect((await checkCitation(PATH, 10, { pages: [2], quote })).status).not.toBe("unreadable");
  });

  it("once OCR has read the page it had not read yet", async () => {
    pages[3] = [];
    expect((await checkCitation(PATH, 10, { pages: [3], quote })).status).toBe("unreadable");
    recognised[3] = [run("每逾期一日按逾期金额的万分之三向乙方")];
    expect((await checkCitation(PATH, 10, { pages: [3], quote })).status).not.toBe("unreadable");
  });
});

describe("words OCR replaced (Codex on #157)", () => {
  it("forget the document's checks, and say so to the chips", async () => {
    pages[5] = [run("The filter admits a newcomer only if it is popular")];
    const c = { pages: [5], quote: "admits a newcomer only if it is popular" };
    await checkCitation(PATH, 10, c);
    const before = checksEpoch();
    ocrTextReplaced(PATH);
    expect(cachedCitationCheck(PATH, c)).toBeNull();
    expect(checksEpoch()).toBeGreaterThan(before);
  });
});
