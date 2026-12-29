import { describe, expect, it } from "vitest";
import { foldedText, foldWords, locateAcrossPages, locateQuote, locateQuoteAll, rangesAt, unionRect, MIN_QUOTE_CHARS } from "./quote-locate";
import type { TextItemRect } from "./types";

/**
 * Finding the assistant's own words on the page.
 *
 * The assistant supplies wording, never coordinates; the anchor is derived here
 * from the page's own text runs. The failure case is the valuable one — a quote
 * that is not on the page it was attributed to is a citation that is not there,
 * and this is the only place that can say so.
 */

const run = (text: string, y: number): TextItemRect => ({
  text,
  rect: { x: 72, y, width: 400, height: 12 },
});

describe("locateQuote", () => {
  it("finds a quote that sits inside one run", () => {
    const items = [run("Revenue fell by twelve percent.", 700), run("Costs were flat.", 686)];
    const out = locateQuote(items, "fell by twelve percent");
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.items.map((i) => i.text)).toEqual(["Revenue fell by twelve percent."]);
  });

  it("finds a quote broken across lines", () => {
    // The limit `matchingItems` documents and accepts — "a phrase broken across
    // two lines matches neither" — is exactly what a sentence-long piece of
    // evidence always is, so this is the case that has to work.
    const items = [run("Revenue fell by twelve", 700), run("percent in the second half.", 686)];
    const out = locateQuote(items, "fell by twelve percent in the second half");
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.items).toHaveLength(2);
  });

  it("finds a wrapped CJK quote, where a line break is not a word boundary", () => {
    // Joining runs with a space would insert one in the middle of a sentence
    // the quote does not have. Dropping whitespace from both sides is the rule
    // that handles wrapped English and wrapped Chinese identically.
    const items = [run("收入在下半年下降了", 700), run("百分之十二。", 686)];
    const out = locateQuote(items, "收入在下半年下降了百分之十二");
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.items).toHaveLength(2);
  });

  it("ignores how the quote itself is spaced and cased", () => {
    const items = [run("Revenue fell by twelve percent.", 700)];
    expect(locateQuote(items, "  REVENUE   fell\nby TWELVE percent ").status).toBe("located");
  });

  it("reports a quote that is not on the page as absent", () => {
    // The fabrication signal. Nothing else in the app can produce it.
    const items = [run("Revenue fell by twelve percent.", 700)];
    expect(locateQuote(items, "revenue rose by twelve percent").status).toBe("absent");
  });

  it("reports a page with no text runs as unreadable, never as absent", () => {
    // A scan has no runs. Until 12.0 this was "absent", and the record panel
    // turned it into "this wording is not on the page it cites" — about a
    // page the app had never been able to look at. Nothing was confirmed and
    // nothing was doubted; the outcome has to say exactly that.
    expect(locateQuote([], "revenue fell by twelve percent").status).toBe("unreadable");
  });

  it("still says absent when the page has text and the quote is not in it", () => {
    const items = [run("Costs were flat.", 700)];
    expect(locateQuote(items, "revenue fell by twelve percent").status).toBe("absent");
  });

  it("refuses to judge a quote too short to mean anything", () => {
    // Four characters occur on nearly every page, so "found" would be noise and
    // "not found" would be an accusation. Neither is said.
    const items = [run("Revenue fell by twelve percent.", 700)];
    expect(locateQuote(items, "fell").status).toBe("uncheckable");
    expect("fell".length).toBeLessThan(MIN_QUOTE_CHARS);
    expect(locateQuote(items, "   ").status).toBe("uncheckable");
  });

  it("counts folded characters, not raw ones, against the minimum", () => {
    const items = [run("Revenue fell by twelve percent.", 700)];
    // Four characters of substance, spread over nine. Whitespace is not
    // evidence, so this is judged as the short quote it is — while the same
    // string measured raw would clear the minimum and be located.
    expect("f e l l".length).toBeGreaterThanOrEqual(MIN_QUOTE_CHARS);
    expect(locateQuote(items, "f e l l").status).toBe("uncheckable");
  });

  it("returns the runs in document order, spanning first to last", () => {
    const items = [run("alpha", 700), run("beta", 686), run("gamma", 672), run("delta", 658)];
    const out = locateQuote(items, "betagammadel");
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.items.map((i) => i.text)).toEqual(["beta", "gamma", "delta"]);
  });

  it("matches a word hyphenated across a break", () => {
    // Recorded as a known limit at 10.0 and counted by the 11.0 review among
    // the ways a true citation was reported as not on its page. Hyphens are
    // dropped from both sides now, so the break costs nothing.
    const items = [run("Reve-", 700), run("nue fell sharply.", 686)];
    const out = locateQuote(items, "revenue fell sharply");
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.items).toHaveLength(2);
  });

  it("treats a hyphen in the quote and none on the page as the same word", () => {
    const items = [run("They reenter the market in May.", 700)];
    expect(locateQuote(items, "re-enter the market").status).toBe("located");
    // And an en dash on the page against a hyphen in the quote.
    expect(locateQuote([run("pages 12–15 cover it", 700)], "pages 12-15 cover").status).toBe(
      "located",
    );
  });

  it("survives a fold that changes length", () => {
    // `toLowerCase` on U+0130 yields two code units. Folding the whole string
    // at once desyncs every offset after it — the trap `document-search.ts`
    // documents, and the reason folding here is per code point.
    const items = [run("İstanbul office closed", 700)];
    const out = locateQuote(items, "stanbul office closed");
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.items).toHaveLength(1);
  });
});

/** A run at an explicit position, for the layouts the fast path cannot read. */
const at = (text: string, x: number, y: number, width = 200): TextItemRect => ({
  text,
  rect: { x, y, width, height: 10 },
});

describe("locateQuote — reading order (13.0)", () => {
  /**
   * `page_text_items` lists runs top to bottom across the page, so two columns
   * arrive interleaved line by line. Before 13.0 the page was read as one
   * string in that order, and quotes from two-column documents were found 40%
   * of the time on the evaluation corpus.
   */
  const twoColumns = [
    at("A cache that admits every", 60, 700),
    at("cache of capacity C bytes", 320, 700),
    at("object it fetches is making", 60, 688),
    at("serves a request from memory", 320, 688),
    at("a bet on reuse.", 60, 676),
    at("if the object is resident.", 320, 676),
  ];

  it("follows a sentence down one column of a two-column page", () => {
    const out = locateQuote(twoColumns, "admits every object it fetches is making a bet");
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.items.map((i) => i.text)).toEqual([
      "A cache that admits every",
      "object it fetches is making",
      "a bet on reuse.",
    ]);
  });

  it("does not follow a sentence into the other column", () => {
    // Left line one, then right line two: adjacent to nobody in the list, and
    // not the next line of the same column either.
    expect(locateQuote(twoColumns, "admits every serves a request").status).toBe("absent");
  });

  it("continues from the foot of one column to the head of the next", () => {
    const items = [at("the end of the left", 60, 100), at("column carries on here", 320, 700)];
    expect(locateQuote(items, "end of the left column carries on").status).toBe("located");
  });

  it("will not reorder words that the page splits into one run each", () => {
    // Justified lines are often one run per word. If any run that continued
    // the quote could come next, "most real" would match "real most" — the
    // first version of the chain did, on 6% of deliberately altered quotes.
    const words = ["small", "objects", "that", "most", "real", "traces"];
    let x = 60;
    const items = words.map((w) => {
      const item = at(w, x, 500, w.length * 5);
      x += w.length * 5 + 4;
      return item;
    });
    expect(locateQuote(items, "objects that most real traces").status).toBe("located");
    expect(locateQuote(items, "objects that real most traces").status).toBe("absent");
  });
});

describe("locateQuote — what a model does while copying (13.0)", () => {
  it("matches straight quotes against curly ones, and the reverse", () => {
    expect(locateQuote([run("the filter’s benefit disappears", 700)], "the filter's benefit").status).toBe("located");
    expect(locateQuote([run('he said "stop" twice', 700)], "he said “stop” twice").status).toBe("located");
  });

  it("matches a ligature on the page against the letters typed for it", () => {
    expect(locateQuote([run("the e\uFB03cient path", 700)], "the efficient path").status).toBe("located");
  });

  it("matches full-width punctuation against half-width", () => {
    expect(locateQuote([run("合同总价为人民币（¥4,368,000.00）", 700)], "合同总价为人民币(¥4,368,000.00)").status).toBe(
      "located",
    );
  });

  it("still refuses a changed number", () => {
    expect(locateQuote([run("by 7.4% on average", 700)], "by 7.9% on average").status).toBe("absent");
  });
});

describe("locateQuote — what a model writes into a quote (24.0)", () => {
  it("ignores Markdown emphasis and heading marks the model kept", () => {
    const items = [run("The licence is perpetual and irrevocable.", 700)];
    expect(locateQuote(items, "The licence is **perpetual** and irrevocable").status).toBe("located");
    expect(locateQuote([run("Termination for convenience", 700)], "## Termination for convenience").status).toBe(
      "located",
    );
  });

  it("matches a typed minus against the page's U+2212", () => {
    expect(locateQuote([run("a change of −3.2% year on year", 700)], "a change of -3.2% year on year").status).toBe(
      "located",
    );
  });

  it("does not tell a dropped minus from a kept one (a known cost)", () => {
    // The fold drops both signs, so this is located — the known cost of
    // treating a hyphen as soft. Pinned so a change to it is a decision.
    expect(locateQuote([run("a change of −3.2% year on year", 700)], "a change of 3.2% year on year").status).toBe(
      "located",
    );
  });

  it("finds a quote the model shortened with an ellipsis", () => {
    const items = [
      run("The supplier shall deliver the goods within thirty days", 700),
      run("of the order date, packed and labelled as agreed, to the", 686),
      run("buyer's nominated warehouse.", 672),
    ];
    for (const q of [
      "The supplier shall deliver the goods … to the buyer's nominated warehouse",
      "The supplier shall deliver the goods ... to the buyer's nominated warehouse",
    ]) {
      const out = locateQuote(items, q);
      expect(out.status).toBe("located");
      if (out.status !== "located") return;
      expect(out.items).toHaveLength(3);
    }
  });

  it("does not splice an elided quote across distant parts of the page", () => {
    const filler = Array.from({ length: 20 }, (_, i) => run(`Clause ${i} sets out unrelated obligations at length here.`, 650 - i * 14));
    const items = [run("The supplier shall deliver the goods", 700), ...filler, run("to the buyer's nominated warehouse.", 300)];
    expect(locateQuote(items, "The supplier shall deliver the goods … to the buyer's nominated warehouse").status).toBe(
      "absent",
    );
  });

  it("does not splice parts that appear out of order", () => {
    const items = [run("to the buyer's nominated warehouse.", 700), run("The supplier shall deliver the goods", 686)];
    expect(locateQuote(items, "The supplier shall deliver the goods … to the buyer's nominated warehouse").status).toBe(
      "absent",
    );
  });

  it("finds the next part later on the line a wrapped part ended on (v31 B6)", () => {
    // Two columns, their lines interleaved in content order, so the first part
    // can only be followed line to line. It ends partway into the left
    // column's second line, and the second part starts on that same line.
    const col = (text: string, x: number, y: number): TextItemRect => ({ text, rect: { x, y, width: 238, height: 10 } });
    const items = [
      col("right to modify or publish new versions of this License. Each", 50, 757),
      col("Contributor grants You a licence under its patent claims.", 306, 757),
      col("version will be given a distinguishing version number.", 50, 747),
      col("No other rights are granted by this section of the text.", 306, 747),
    ];
    expect(locateQuote(items, "Each version will … distinguishing version number.").status).toBe("located");
    expect(locateQuote(items, "Each version will … distinguishing patent claims.").status).toBe("absent");
  });

  it("reports the words each ellipsis stands for (v31 R-04)", () => {
    const items = [
      run("The Buyer shall not be required to reimburse", 700),
      run("the Seller for freight, except as set out in Schedule 2.", 686),
    ];
    const out = locateQuote(items, "The Buyer shall … reimburse the Seller … set out in Schedule 2");
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.skipped).toEqual(["not be required to", "for freight, except as"]);
    const whole = locateQuote(items, "The Buyer shall not be required to reimburse");
    expect(whole.status === "located" && whole.skipped).toBeFalsy();
  });

  it("reports only its own column's words as skipped on a two-column page (Codex on #182)", () => {
    const at = (text: string, x: number, y: number): TextItemRect => ({ text, rect: { x, y, width: 240, height: 10 } });
    // Runs interleaved by row, as two columns come out of a PDF.
    const items = [
      at("The Licensee may, with prior consent,", 50, 700),
      at("There is no warranty of merchantability.", 320, 700),
      at("assign this Agreement to third parties.", 50, 688),
    ];
    const out = locateQuote(items, "The Licensee may … assign this Agreement to third parties");
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.skipped?.[0]).toContain("with prior consent");
    expect(out.skipped?.[0]).not.toContain("warranty");
  });

  it("keeps a skipped figure's sign (Codex on #182)", () => {
    const items = [run("Operating margin was -5% in 2025, and (3.2%) in 2024.", 700)];
    const out = locateQuote(items, "Operating margin was … in 2025, and … in 2024.");
    expect(out.status).toBe("located");
    if (out.status !== "located") return;
    expect(out.skipped).toEqual(["-5%", "(3.2%)"]);
  });

  it("refuses an elided quote whose parts are too short to mean anything", () => {
    const items = [run("The supplier shall deliver the goods to the buyer.", 700)];
    expect(locateQuote(items, "The … buyer").status).toBe("absent");
  });
});

describe("unionRect", () => {
  it("covers every run of a located quote", () => {
    const rects = [
      { x: 72, y: 700, width: 100, height: 12 },
      { x: 60, y: 686, width: 200, height: 12 },
    ];
    expect(unionRect(rects)).toEqual({ x: 60, y: 686, width: 200, height: 26 });
  });

  it("is null when there is nothing to cover", () => {
    expect(unionRect([])).toBeNull();
  });
});

describe("locateQuoteAll — an elided quote found more than once (v31.1)", () => {
  it("returns each occurrence with what its own ellipsis skipped", () => {
    const items = [run("1. The Buyer shall not pay the invoice before delivery.", 700), run("2. The Buyer shall promptly pay the invoice upon delivery.", 686)];
    const all = locateQuoteAll(items, "The Buyer shall … pay the invoice");
    expect(all.map((m) => m.skipped)).toEqual([["not"], ["promptly"]]);
    expect(all.map((m) => m.items[0]!.text.slice(0, 2))).toEqual(["1.", "2."]);
  });
});

/** What of each run is the quote's: the words lit on the page (55.0). */
describe("the quoted characters of each run", () => {
  const lit = (items: TextItemRect[], quote: string) => {
    const out = locateQuote(items, quote);
    return out.status === "located" ? out.rects.map((r) => (r.part ? r.part.text.slice(r.part.from, r.part.to) : null)) : out.status;
  };

  it("takes the words out of their lines, and the whole of the lines between", () => {
    expect(lit([run("Revenue fell by twelve percent.", 700)], "fell by twelve percent")).toEqual(["fell by twelve percent"]);
    const lines = [run("The Buyer shall pay each", 700), run("undisputed invoice within thirty", 686), run("days of its receipt.", 672)];
    expect(lit(lines, "pay each undisputed invoice within thirty days")).toEqual(["pay each", null, "days"]);
    expect(lit(lines, "The Buyer shall pay each undisputed invoice within thirty days of its receipt.")).toEqual([null, null, null]);
  });

  it("keeps the hyphen of a word broken over the line", () => {
    expect(lit([run("all confidential infor-", 700), run("mation it receives", 686)], "confidential information")).toEqual(["confidential infor-", "mation"]);
  });

  it("counts a ligature, an accent and a wide character as what stands on the page", () => {
    expect(lit([run("an o\ufb03cer o\ufb00ered ca\u0301lm words", 700)], "officer offered c\u00e1lm")).toEqual(["o\ufb03cer o\ufb00ered c\u00e1lm"]);
    expect(lit([run("第七条 乙方应在三十日内付款。", 700)], "乙方应在三十日内付款")).toEqual(["乙方应在三十日内付款"]);
    expect(lit([run("the \ud835\udc65\ud835\udc66 plane of symmetry", 700)], "the xy")).toEqual("uncheckable");
    expect(lit([run("in the plane \ud835\udc65\ud835\udc66 of symmetry", 700)], "the plane xy")).toEqual(["the plane \ud835\udc65\ud835\udc66"]);
  });

  it("leaves out what an ellipsis leaves out, twice on one line if need be", () => {
    expect(lit([run("The Buyer shall promptly and in full reimburse the Seller.", 700)], "The Buyer shall … reimburse the Seller")).toEqual([
      "The Buyer shall",
      "reimburse the Seller",
    ]);
  });

  it("takes a table's cells one by one", () => {
    const at = (text: string, x: number, width: number): TextItemRect => ({ text, rect: { x, y: 700, width, height: 12 } });
    expect(lit([at("Milestone A (first)", 72, 100), at("30% of fees", 200, 60)], "Milestone A (first) 30%")).toEqual([null, "30%"]);
  });

  it("holds both ends of a quote that crosses the page", () => {
    const across = locateAcrossPages([run("ends here. The term is three", 80)], [run("years from the date of signing", 700)], "The term is three years from the date");
    expect(across?.first.rects[0]!.part).toMatchObject({ from: 11, to: 28 });
    expect(across?.second.rects[0]!.part).toMatchObject({ from: 0, to: 19 });
  });

  it("does not say where, on a run whose words were taken out", () => {
    const out = locateQuote([{ ...run("pay within   days of receipt", 700), cut: true }], "days of receipt");
    expect(out.status === "located" && out.rects[0]!.part).toBeUndefined();
  });
});

describe("a rare character or an emoji before the words (55.0)", () => {
  const said = "delivery within thirty days after order confirmation.";
  it.each(["\u{20BB7}\u91CE\u5BB6 offers ", "\u{1F69A}\u{1F4E6} Fast ", "\u{1D400}\u{1D401} says "])("%s", (before) => {
    const items = [run(`${before}${said} \u{20BB7} and more`, 700)];
    const out = locateQuote(items, said);
    const part = out.status === "located" ? out.rects[0]!.part! : null;
    expect(part?.text.slice(part.from, part.to)).toBe(said);
    const from = foldedText(items).indexOf(foldWords(said));
    const ranges = rangesAt(items, from, from + foldWords(said).length);
    expect(ranges.map((r) => items[r.item]!.text.slice(r.from, r.to))).toEqual([said]);
  });

  it("is itself taken whole at a quote's end", () => {
    const out = locateQuote([run("Sold by \u{20BB7}\u91CE\u5BB6\u{20BB7} in Tokyo.", 700)], "Sold by \u{20BB7}\u91CE\u5BB6\u{20BB7}");
    const part = out.status === "located" ? out.rects[0]!.part! : null;
    expect(part?.text.slice(part.from, part.to)).toBe("Sold by \u{20BB7}\u91CE\u5BB6\u{20BB7}");
  });

  it("is not left by half in what an ellipsis skipped", () => {
    const [m] = locateQuoteAll([run("The shop named \u{20BB7} shall never sell the goods abroad.", 700)], "The shop named \u{20BB7} \u2026 sell the goods abroad");
    expect(m?.skipped).toEqual(["shall never"]);
  });
});

describe("a quote that parts its clauses differently (58.0)", () => {
  const page = [run("7.2 响应时间不超过两小时；到场时间不超过六小时。费用为 1,200 元，", 700), run("The rate is 3.5 percent; it is fixed, once.", 686)];
  it("is found when only commas, semicolons and stops differ", () => {
    expect(locateQuote(page, "响应时间不超过两小时，到场时间不超过六小时，费用为 1,200 元").status).toBe("located");
    expect(locateQuote(page, "The rate is 3.5 percent, it is fixed once").status).toBe("located");
  });
  it("is not when a figure's own mark does", () => {
    expect(locateQuote(page, "The rate is 35 percent, it is fixed").status).toBe("absent");
    expect(locateQuote(page, "六小时，费用为 1.200 元").status).toBe("absent");
    expect(locateQuote(page, "六小时，费用为 1,20").status).toBe("absent");
  });
});
