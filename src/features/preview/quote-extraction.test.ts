/**
 * Probes for the selection -> quote path (selection-quote.ts, region-snapshot.ts).
 * extractRegion is mocked with what the real Rust `extract_region` returns; the strings
 * marked "verified" were produced by pdf-inspector 1.27.1 on a variant of
 * src-tauri/tests/fixtures/latex-prose.pdf / a Helvetica page with a footnote marker.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const pdf = vi.hoisted(() => ({ regions: [] as Array<{ text: string; table: string | null; latex?: string | null }> }));
vi.mock("../../lib/pdf", () => ({
  getPageGeometry: async () => ({
    viewportWidth: 600,
    viewportHeight: 800,
    toPdfPoint: (x: number, y: number) => [x, 800 - y],
    toViewportPoint: (x: number, y: number) => [x, 800 - y],
    view: [0, 0, 600, 800],
  }),
  extractRegion: vi.fn(async () => pdf.regions.shift() ?? { text: "", table: null, latex: null }),
}));

import { selectionQuote } from "./selection-quote";
import { regionSnapshot } from "./region-snapshot";

const box = { left: 0, top: 0, width: 600, height: 800 };
const sel = { left: 60, top: 80, width: 400, height: 16 };

beforeEach(() => {
  pdf.regions = [];
});

describe("inline math / superscript in TeX prose", () => {
  // verified: a CMR10 prose line with one superscript letter (a footnote/citation marker)
  const PROSE_WITH_SUP = {
    text: "However, these systems deliver batches n<sup>a</sup> ephemerally,",
    table: null,
    latex: "However,thesesystemsdeliverbatchesn^aephemerally,",
  };
  const DOM = "However, these systems deliver batches na ephemerally,";

  it("text-selection ask on a prose line with a superscript quotes the prose, not run-together LaTeX", async () => {
    pdf.regions = [PROSE_WITH_SUP];
    const quote = await selectionQuote("/p.pdf", 1, DOM, sel, box);
    expect(quote).not.toContain("thesesystems");
  });

  it("two-line selection: the math reader interleaves the lines' letters", async () => {
    // verified: same page, region covering both lines
    pdf.regions = [{
      text: "However, these systems deliver batches n<sup>a</sup> ephemerally,\nso a reader sees each one only once.",
      table: null,
      latex: "Hsooawerevaedr,etrhseeseesseyasctehmosnedeolnivlyerobnactec.hesn^aephemerally,",
    }];
    const quote = await selectionQuote("/p.pdf", 1, `${DOM} so a reader sees each one only once.`, { ...sel, height: 32 }, box);
    expect(quote).not.toContain("Hsooawer");
  });

  it("box-region ask on the same line: snapshot is not run-together LaTeX", () => {
    expect(regionSnapshot(PROSE_WITH_SUP)).not.toContain("thesesystems");
  });
});

describe("extractor markup leaking into quotes", () => {
  it("box-region snapshot strips <sup> markup from a footnote marker", () => {
    // verified: Helvetica line "Revenue grew 12% in 2023" + raised "3"
    const snap = regionSnapshot({ text: "Revenue grew 12% in 2023<sup>3</sup> while costs fell.", table: null, latex: null });
    expect(snap).not.toMatch(/<\/?sup>/);
  });
});

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

describe("truncation", () => {
  it("does not split a surrogate pair (math italic from a TeX PDF) at the 500-char cap", async () => {
    const dom = `${"a".repeat(499)}\u{1D465}tail`; // 𝑥 straddles the cut
    const quote = await selectionQuote("/p.pdf", 1, dom, sel, null);
    expect(quote).not.toMatch(LONE_SURROGATE);
  });

  it("region snapshot truncation does not split a surrogate pair either", () => {
    const snap = regionSnapshot({ text: `${"a".repeat(499)}\u{1D465}tail`, table: null, latex: null });
    expect(snap).not.toMatch(LONE_SURROGATE);
  });
});

describe("multi-page selection", () => {
  const p1 = { left: 0, top: 0, width: 600, height: 800 };
  const p2 = { left: 0, top: 810, width: 600, height: 800 };
  const slices = [
    { page: 1, pageBox: p1, rects: [{ left: 300, top: 760, width: 250, height: 12 }], text: "$4.2 billion in the year." },
    { page: 2, pageBox: p2, rects: [{ left: 50, top: 830, width: 200, height: 12 }], text: "Costs fell." },
  ];
  const DOM = "$4.2 billion in the year. Costs fell.";

  it("prose that merely begins with a dollar amount is not treated as a LaTeX quote", async () => {
    // No table, no LaTeX: the DOM text is what was selected. The region text carries the
    // envelope's extra words (the start of page 1's line, here) and extractor markup.
    pdf.regions = [
      { text: "$4.2 billion in the year.<sup>1</sup>", table: null, latex: null },
      { text: "Costs fell.", table: null, latex: null },
    ];
    const quote = await selectionQuote("/p.pdf", 1, DOM, slices[0]!.rects[0]!, p1, slices);
    expect(quote).toBe(DOM);
  });

  it("a page whose region reads empty (OCR'd scan page) keeps its selected words when the other page has a table", async () => {
    const table = "| Item | 2023 | 2024 |\n|---|---|---|\n| Revenue | 12 | 14 |\n| Costs | 8 | 9 |";
    pdf.regions = [
      { text: "", table: null, latex: null }, // scan page: text layer is OCR words, Rust region is empty
      { text: "Item 2023 2024 Revenue 12 14 Costs 8 9", table, latex: null },
    ];
    const s = [
      { ...slices[0]!, text: "Scanned conclusion paragraph." },
      { ...slices[1]!, text: "Item 2023 2024 Revenue 12 14 Costs 8 9" },
    ];
    const quote = await selectionQuote("/p.pdf", 1, "Scanned conclusion paragraph. Item 2023 2024 Revenue 12 14 Costs 8 9", s[0]!.rects[0]!, p1, s);
    expect(quote).toContain("Scanned conclusion paragraph.");
  });
});

describe("a formula naming an operator several times (Codex on #204)", () => {
  it("keeps its LaTeX", () => {
    const snap = regionSnapshot({ text: "Var(Xi + Yi) = Var(Xi) + Var(Yi)", table: null, latex: "\\mathrm{Var}(X_i+Y_i)=\\mathrm{Var}(X_i)+\\mathrm{Var}(Y_i)" });
    expect(snap).toContain("\\mathrm{Var}");
  });
});

describe("descriptive subscripts (Codex on #204)", () => {
  it("keep the formula's LaTeX", () => {
    const snap = regionSnapshot({ text: "L<sub>total</sub> = L<sub>data</sub> + L<sub>prior</sub>", table: null, latex: "L_{total}=L_{data}+L_{prior}" });
    expect(snap).toBe("$L_{total}=L_{data}+L_{prior}$");
  });
  it("short prose with a script is still prose", () => {
    expect(regionSnapshot({ text: "We show that n<sup>2</sup> grows", table: null, latex: "Weshowthatn^2grows" })).toBe("We show that n2 grows");
  });
});

describe("words a formula's operator apart (Codex on #204)", () => {
  it("are not glued prose", () => {
    expect(regionSnapshot({ text: "ABC + DEF = G<sup>2</sup>", table: null, latex: "ABC+DEF=G^{2}" })).toBe("$ABC+DEF=G^{2}$");
  });
});
