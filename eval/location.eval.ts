/**
 * Can a verbatim quote be found again on the page it came from?
 *
 * This is the question every citation check in PageWise rests on, and until
 * 13.0 it had been measured once — in 4.4, on one mathematics textbook, against
 * a matcher that has since been replaced. The assistant reads a page as the
 * Markdown `open_document` produced; a citation is located among the runs
 * `page_text_items` returns. Those are two extraction paths, and a quote copied
 * faithfully from the first has to be found in the second.
 *
 * No model is involved. The quotes are cut from exactly the text the model is
 * given, so a miss here is a miss the model could not have avoided: it copied
 * the words correctly and PageWise still could not find them. That is the
 * number the 13.0 gate is set on.
 *
 * Variants then apply the rewrites a model makes while copying — straight
 * quotes for curly ones, a ligature spelled out, full-width punctuation made
 * half-width. Those are reported beside the gate, not in it: they measure how
 * forgiving the matcher is, not whether it works.
 */
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { locateAcrossPages, locateQuote } from "../src/lib/quote-locate";
import { corpusFiles, loadDoc, OUT, type DumpDoc } from "./lib/corpus";
import { CJK, NEGATIVES, quotesFor, rng, type Kind } from "./lib/quotes";

/** What a model tends to do to a quote while copying it. */
const VARIANTS: Record<string, (q: string) => string> = {
  straightQuotes: (q) => q.replace(/[‘’]/g, "'").replace(/[“”]/g, '"'),
  nfkc: (q) => q.normalize("NFKC"),
  ellipsisDots: (q) => q.replace(/…/g, "..."),
  // 24.0: a model reading the Markdown `open_document` returns keeps its marks.
  markdownKept: (q) => {
    const words = q.split(" ");
    if (words.length < 3) return q;
    const i = Math.floor(words.length / 2);
    if (!/[\p{L}\p{N}]/u.test(words[i]!)) return q;
    words[i] = `**${words[i]}**`;
    return words.join(" ");
  },
  // 24.0: …and shortens a long sentence by eliding its middle.
  elided: (q) => elide(q) ?? q,
};

/** The first and last third of a long quote with the middle replaced by "…", or null. */
export function elide(q: string): string | null {
  if (CJK.test(q)) {
    if (q.length < 30) return null;
    const third = Math.floor(q.length / 3);
    return `${q.slice(0, third)}…${q.slice(q.length - third)}`;
  }
  const words = q.split(" ");
  if (words.length < 9) return null;
  const third = Math.floor(words.length / 3);
  return `${words.slice(0, third).join(" ")} … ${words.slice(words.length - third).join(" ")}`;
}

/** Variants with a gate of their own (24.0): a miss on either was a red chip on a true citation. */
export const VARIANT_GATES: Record<string, number> = { markdownKept: 0.9, elided: 0.95 };

interface Row {
  doc: string;
  pages: number;
  quotes: number;
  located: number;
  byKind: Record<Kind, [number, number]>;
  variants: Record<string, [number, number]>;
  misses: Array<{ page: number; kind: Kind; text: string }>;
}

function evaluate(doc: DumpDoc): Row {
  const byPage = new Map(doc.pages.map((p) => [p.page, p.items]));
  const row: Row = {
    doc: doc.id,
    pages: doc.page_count,
    quotes: 0,
    located: 0,
    byKind: { sentence: [0, 0], span: [0, 0], cell: [0, 0] },
    variants: Object.fromEntries(Object.keys(VARIANTS).map((k) => [k, [0, 0]])),
    misses: [],
  };
  for (const q of quotesFor(doc)) {
    const items = byPage.get(q.page) ?? [];
    const outcome = locateQuote(items, q.text);
    if (outcome.status === "uncheckable") continue;
    row.quotes += 1;
    row.byKind[q.kind][1] += 1;
    if (outcome.status === "located") {
      row.located += 1;
      row.byKind[q.kind][0] += 1;
    } else if (row.misses.length < 40) {
      row.misses.push({ page: q.page, kind: q.kind, text: q.text });
    }
    for (const [name, fn] of Object.entries(VARIANTS)) {
      const v = fn(q.text);
      if (v === q.text) continue;
      row.variants[name]![1] += 1;
      if (locateQuote(items, v).status === "located") row.variants[name]![0] += 1;
    }
  }
  return row;
}

function falsePositives(doc: DumpDoc): {
  tried: number;
  found: number;
  examples: string[];
  splices: [number, number];
} {
  const next = rng(doc.page_count * 104729 + 17);
  const byPage = new Map(doc.pages.map((p) => [p.page, p]));
  let tried = 0;
  let found = 0;
  const examples: string[] = [];
  const splices: [number, number] = [0, 0];
  const quotes = quotesFor(doc);
  for (const [n, q] of quotes.entries()) {
    const page = byPage.get(q.page)!;
    // A mutation that happens to be real text elsewhere on the page is not a fabrication.
    const pageFolded = page.items.map((i) => i.text).join("").replace(/\s/g, "").toLowerCase();
    for (const [name, mutate] of Object.entries(NEGATIVES)) {
      const neg = mutate(q.text, next);
      if (!neg || neg === q.text) continue;
      if (pageFolded.includes(neg.replace(/\s/g, "").toLowerCase())) continue;
      const outcome = locateQuote(page.items, neg);
      if (outcome.status === "uncheckable") continue;
      tried += 1;
      if (outcome.status === "located") {
        found += 1;
        if (examples.length < 10) examples.push(`${name} p${q.page}: ${neg}`);
      }
    }
    // 24.0: an elision joining this quote's opening to words from another
    // page — the fabrication an ellipsis makes easy — must not be located.
    const otherPages = quotes.filter((x) => x.page !== q.page);
    const other =
      otherPages.length > 0
        ? otherPages[(n + Math.floor(next() * otherPages.length)) % otherPages.length]!
        : quotes[(n + 1) % quotes.length]!;
    const head = elide(q.text)?.split(/\s*…\s*/)[0];
    const tail = elide(other.text)?.split(/\s*…\s*/)[1];
    if (other.page !== q.page && head && tail) {
      const splice = `${head} … ${tail}`;
      if (!pageFolded.includes(tail.replace(/\s/g, "").toLowerCase())) {
        const outcome = locateQuote(page.items, splice);
        if (outcome.status !== "uncheckable") {
          tried += 1;
          splices[1] += 1;
          if (outcome.status === "located") {
            found += 1;
            splices[0] += 1;
            if (examples.length < 10) examples.push(`splice p${q.page}: ${splice}`);
          }
        }
      }
    }
  }
  return { tried, found, examples, splices };
}

const pct = (a: number, b: number) => (b === 0 ? "—" : `${((100 * a) / b).toFixed(1)}%`);

/** The 13.0 gate, on verbatim quotes pooled over the whole corpus. */
export const LOCATION_GATE = 0.9;

/** An altered quote reported as found on the page. */
export const FALSE_POSITIVE_CEILING = 0.01;

/** The fewest cross-page splices the ceiling above is measured on (1 / ceiling). */
export const SPLICE_SAMPLE_FLOOR = 100;

describe("citation location rate", () => {
  it("locates verbatim quotes on the page they came from", () => {
    const rows = corpusFiles().map((f) => evaluate(loadDoc(f)));
    const total = rows.reduce((n, r) => n + r.quotes, 0);
    const located = rows.reduce((n, r) => n + r.located, 0);

    const lines = [
      "| document | pages | quotes | located | sentence | span | table cell | curly→straight | NFKC | markdown kept | elided |",
      "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
      ...rows.map(
        (r) =>
          `| ${r.doc} | ${r.pages} | ${r.quotes} | ${pct(r.located, r.quotes)} | ` +
          `${pct(...r.byKind.sentence)} | ${pct(...r.byKind.span)} | ${pct(...r.byKind.cell)} | ` +
          `${pct(...r.variants.straightQuotes!)} | ${pct(...r.variants.nfkc!)} | ` +
          `${pct(...r.variants.markdownKept!)} | ${pct(...r.variants.elided!)} |`,
      ),
      `| **all** | | ${total} | **${pct(located, total)}** | | | | | | | |`,
    ];
    console.log(lines.join("\n"));
    writeFileSync(join(OUT, "location.json"), JSON.stringify({ total, located, rows }, null, 2));

    expect(total).toBeGreaterThan(300);
    expect(located / total).toBeGreaterThanOrEqual(LOCATION_GATE);

    for (const [name, gate] of Object.entries(VARIANT_GATES)) {
      const [hit, of] = rows.reduce(([a, b], r) => [a + r.variants[name]![0], b + r.variants[name]![1]], [0, 0]);
      console.log(`${name}: ${hit}/${of} (${pct(hit, of)}), gate ${gate * 100}%`);
      expect(of).toBeGreaterThan(100);
      expect(hit / of).toBeGreaterThanOrEqual(gate);
    }
    // v31 B6: the elided gate holds on every document, not only pooled — the
    // pool hid `paper-en` at 89.1% and `mpl-2.0` at 90.6%.
    const elidedShort = rows
      .filter((r) => r.variants.elided![1] >= 20 && r.variants.elided![0] / r.variants.elided![1] < VARIANT_GATES.elided!)
      .map((r) => `${r.doc} ${pct(...r.variants.elided!)}`);
    expect(elidedShort).toEqual([]);
  });

  it("does not locate a quote that was altered", () => {
    const rows = corpusFiles().map((f) => ({ doc: loadDoc(f).id, ...falsePositives(loadDoc(f)) }));
    const tried = rows.reduce((n, r) => n + r.tried, 0);
    const found = rows.reduce((n, r) => n + r.found, 0);
    console.log(
      ["| document | altered quotes | wrongly located |", "|---|---:|---:|",
        ...rows.map((r) => `| ${r.doc} | ${r.tried} | ${r.found} |`),
        `| **all** | ${tried} | **${found}** (${pct(found, tried)}) |`].join("\n"),
    );
    for (const r of rows) for (const e of r.examples) console.log(`  ${r.doc}: ${e}`);
    const [spliced, splicesTried] = rows.reduce(([a, b], r) => [a + r.splices[0], b + r.splices[1]], [0, 0]);
    console.log(`elided splices across pages: ${spliced}/${splicesTried} located (${pct(spliced, splicesTried)})`);
    writeFileSync(join(OUT, "false-positives.json"), JSON.stringify({ tried, found, rows }, null, 2));
    expect(tried).toBeGreaterThan(300);
    expect(found / tried).toBeLessThanOrEqual(FALSE_POSITIVE_CEILING);
    // A floor on the sample, not a result: below 100 splices the 1% ceiling
    // could not see a single wrongly located one. The committed corpus makes
    // exactly 100 (contract-zh-rl 12, contract-zh 6, gpl-3.0 42, mpl-2.0 20,
    // paper-en 20 — the draw is seeded, so this does not vary between runs);
    // CI's fetched documents add more. Until v42 this read `toBeGreaterThan`,
    // so the suite failed on the committed corpus alone by exactly one.
    expect(splicesTried).toBeGreaterThanOrEqual(SPLICE_SAMPLE_FLOOR);
    expect(spliced / splicesTried).toBeLessThanOrEqual(FALSE_POSITIVE_CEILING);
  });
});

describe("formatting, bracketed elisions, and cross-page quotes (v25)", () => {
  const run = (text: string, y: number, x = 72) => ({
    text,
    rect: { x, y, width: 420, height: 12 },
  });

  it("locates quotes containing inline HTML tags and Markdown table pipes", () => {
    const items = [
      run("Section 4: Payment Obligations and Delivery Schedule", 700),
      run("Milestone A   30%   Upon contract signing", 680),
    ];
    expect(locateQuote(items, "<u>Section 4: Payment Obligations</u>").status).toBe("located");
    expect(locateQuote(items, "| Milestone A | 30% | Upon contract signing |").status).toBe(
      "located",
    );
  });

  it("backtracks across repeated prefixes and supports bracketed [...] / . . . elisions", () => {
    const items = [
      run("The supplier shall maintain all equipment in good order during transit.", 720),
      run("Intermediate operational clauses occupy this middle paragraph.", 660),
      run("The supplier shall indemnify the buyer against third-party patent claims.", 600),
    ];
    expect(
      locateQuote(
        items,
        "The supplier shall [...] indemnify the buyer against third-party patent claims.",
      ).status,
    ).toBe("located");
    expect(
      locateQuote(
        items,
        "The supplier shall . . . indemnify the buyer against third-party patent claims.",
      ).status,
    ).toBe("located");
  });

  it("locates cross-page quotes across running footers/headers while rejecting non-seam splices", () => {
    const page1 = [
      run("All confidential materials disclosed under this Agreement shall be returned", 84),
      run("Page 1 of 12", 24),
    ];
    const page2 = [
      run("Master Services Agreement — Confidential", 768),
      run("or destroyed within fifteen business days of termination.", 720),
    ];
    const cross = locateAcrossPages(
      page1,
      page2,
      "materials disclosed under this Agreement shall be returned or destroyed within fifteen business days",
    );
    expect(cross?.status).toBe("located");
    expect(cross?.first.items[0]?.text).toContain("disclosed under this Agreement");
    expect(cross?.second.items[0]?.text).toContain("or destroyed within fifteen");

    const unrelated = [run("Appendix B lists the hardware serial numbers.", 720)];
    expect(
      locateAcrossPages(
        page1,
        unrelated,
        "materials disclosed under this Agreement shall be returned or destroyed within fifteen business days",
      ),
    ).toBeNull();
  });
});
