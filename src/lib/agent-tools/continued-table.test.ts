import { describe, expect, it } from "vitest";
import { continuedTableHeaderAcross, headerlessOpeningColumns, trailingTableHeader } from "./continued-table";

const continuedTableHeader = (previous: string, page: string) =>
  continuedTableHeaderAcross(page, (back) => (back === 1 ? previous : undefined))?.header ?? null;

const PAGE_11 = `Segment results
| Region | 2023 | 2024 |
| --- | --- | --- |
| North | 120 | 131 |
| South | 98 | 104 |
Annual report 2024 · 11`;

const PAGE_12 = `Annual report 2024
| East | 77 | 81 |
| West | 65 | 70 |
| Total | 360 | 386 |

The figures above exclude discontinued operations.`;

describe("a table over a page break (47.0)", () => {
  it("finds the header of the table a page ends inside, past a running foot", () => {
    expect(trailingTableHeader(PAGE_11)).toEqual({ header: "| Region | 2023 | 2024 |\n| --- | --- | --- |", columns: 3 });
  });

  it("finds a page that opens on rows with no header, past a running head", () => {
    expect(headerlessOpeningColumns(PAGE_12)).toBe(3);
  });

  it("gives the continuation the previous page's header when the columns agree", () => {
    expect(continuedTableHeader(PAGE_11, PAGE_12)).toBe("| Region | 2023 | 2024 |\n| --- | --- | --- |");
  });

  it("gives nothing when the columns differ, the page opens with its own header, or the previous page ends in prose", () => {
    expect(continuedTableHeader(PAGE_11, "| A | B |\n| C | D |")).toBeNull();
    expect(continuedTableHeader(PAGE_11, "| Region | 2025 | 2026 |\n| --- | --- | --- |\n| North | 1 | 2 |")).toBeNull();
    expect(continuedTableHeader(`${PAGE_11}\n\nThe North grew fastest, as the chart on the next page shows in some detail across every quarter of the year.`, PAGE_12)).toBeNull();
    expect(continuedTableHeader(PAGE_11, "Notes to the accounts\n\nThe figures are audited.")).toBeNull();
  });
});

describe("a table over three pages or more (47.1.0, review §3.1-3)", () => {
  const HEADER = "| Region | 2023 | 2024 |\n| --- | --- | --- |";
  const MIDDLE = "Annual report 2024\n| Central | 50 | 52 |\n| Coast | 44 | 46 |\nAnnual report 2024 · 12";
  const before = (pages: string[]) => (back: number) => pages[pages.length - back];

  it("walks back past a middle page of header-less rows: 3 pages", () => {
    expect(continuedTableHeaderAcross(PAGE_12, before([PAGE_11, MIDDLE]))).toEqual({ header: HEADER, back: 2 });
  });

  it("walks back past two middle pages: 4 pages", () => {
    expect(continuedTableHeaderAcross(PAGE_12, before([PAGE_11, MIDDLE, MIDDLE]))).toEqual({ header: HEADER, back: 3 });
    // The middle pages themselves get it too.
    expect(continuedTableHeaderAcross(MIDDLE, before([PAGE_11, MIDDLE]))).toEqual({ header: HEADER, back: 2 });
  });

  it("stops at a middle page of other columns, of prose, or at the first page", () => {
    const twoCols = "| Central | 50 |\n| Coast | 44 |";
    expect(continuedTableHeaderAcross(PAGE_12, before([PAGE_11, twoCols]))).toBeNull();
    expect(continuedTableHeaderAcross(PAGE_12, before([PAGE_11, "The regions are described in the notes.", MIDDLE]))).toBeNull();
    expect(continuedTableHeaderAcross(PAGE_12, before([MIDDLE, MIDDLE]))).toBeNull();
  });

  it("reads pdf-inspector's shape: a separator under the continuation's first row of figures", () => {
    // tables/format.rs writes `|---|` after row 0 of every fragment.
    const p1 = "Segment results\n|Region|2023|2024|\n|---|---|---|\n|North|120|131|\n|South|98|104|";
    const p2 = "|Central|50|52|\n|---|---|---|\n|Coast|44|46|";
    const p3 = "|East|77|81|\n|---|---|---|\n|West|65|70|\n\nThe figures exclude discontinued operations.";
    const header = "|Region|2023|2024|\n|---|---|---|";
    expect(continuedTableHeaderAcross(p2, before([p1]))).toEqual({ header, back: 1 });
    expect(continuedTableHeaderAcross(p3, before([p1, p2]))).toEqual({ header, back: 2 });
  });

  it("keeps a first row of words or years as a header of its own, and gives no header of figures", () => {
    const p1 = "|Region|2023|2024|\n|---|---|---|\n|North|120|131|";
    expect(continuedTableHeaderAcross("|Region|2025|2026|\n|---|---|---|\n|North|1|2|", before([p1]))).toBeNull();
    expect(continuedTableHeaderAcross("|Item|FY2025|FY2026|\n|---|---|---|\n|North|1|2|", before([p1]))).toBeNull();
    // The page before starts its table on figures: its real header is unknown.
    const orphan = "Results by region follow.\n|North|120|131|\n|---|---|---|\n|South|98|104|";
    expect(continuedTableHeaderAcross("|East|77|81|\n|---|---|---|\n|West|65|70|", before([orphan]))).toBeNull();
  });

  it("reads a separator of two dashes or with colons, as the knowledge graph does", () => {
    const p1 = "| Region | 2023 | 2024 |\n|:--|--:|--|\n| North | 120 | 131 |";
    expect(trailingTableHeader(p1)).toEqual({ header: "| Region | 2023 | 2024 |\n|:--|--:|--|", columns: 3 });
    expect(headerlessOpeningColumns("| Region | 2025 | 2026 |\n|--|--|--|\n| North | 1 | 2 |")).toBeNull();
  });
});

describe("a header of evenly stepped numbers (v47.1 review P2-7)", () => {
  it("is a header of its own, not a row of figures", () => {
    const aging = "| Customer | 30 | 60 | 90 |\n|---|---|---|---|\n| Acme | 1,200 | 340 | 15 |";
    const previous = "| Region | 2022 | 2023 | 2024 |\n|---|---|---|---|\n| East | 1 | 5 | 9 |";
    expect(continuedTableHeaderAcross(aging, () => previous)).toBeNull();
    const data = "| North | 30 | 62 | 90 |\n|---|---|---|---|\n| South | 12 | 34 | 15 |";
    expect(continuedTableHeaderAcross(data, () => previous)?.back).toBe(1);
  });
});

describe("a table of words, and the notes under one (62.0)", () => {
  /** Pages before this one, the nearest last. */
  const before = (pages: string[]) => (back: number) => pages.at(-back);
  const p1 = "|Party|Duty|Remedy|\n|---|---|---|\n|Seller|Deliver|Replace|\n|Buyer|Pay|Interest|";
  const words = "|Carrier|Insure|Refund|\n|---|---|---|\n|Agent|Report|Notice|";
  const end = "|Broker|Disclose|Damages|\n|---|---|---|\n|Bank|Hold|Release|";

  it("gives no row of the page before as the header, when that page may itself go on with a table", () => {
    const given = continuedTableHeaderAcross("|Broker|Disclose|Damages|\n|Bank|Hold|Release|", before([p1, words]));
    expect(given?.header ?? "").not.toContain("Carrier");
    expect(continuedTableHeaderAcross(end, before([p1, words]))?.header ?? "").not.toContain("Carrier");
  });

  it("keeps a header that is one: after a line of its own, over figures, or with no such table before it", () => {
    const rows = "|Broker|Disclose|Damages|\n|Bank|Hold|Release|";
    expect(continuedTableHeaderAcross(rows, before([p1, `The roles are these, in the order in which they act under it and with what each of them owes.\n${words}`]))?.back).toBe(1);
    expect(continuedTableHeaderAcross(rows, before(["Only prose here.", words]))?.back).toBe(1);
    expect(continuedTableHeaderAcross("|East|7|8|", before([p1, "|Region|Q1|Q2|\n|---|---|---|\n|North|1|2|"]))?.header).toContain("Region");
  });

  it("takes a row with \"n/a\" or a dash for a figure as a row", () => {
    const years = "|Region|2023|2024|\n|---|---|---|\n|North|120|131|";
    for (const none of ["n/a", "—", "-", "不适用", "nil"]) {
      const middle = `|Coast|${none}|${none}|\n|---|---|---|\n|South|98|104|`;
      expect(continuedTableHeaderAcross("|East|77|81|", before([years, middle])), none).toEqual({ header: "|Region|2023|2024|\n|---|---|---|", back: 2 });
    }
  });

  it("looks past a long note under the table, and not past a long sentence", () => {
    const years = "|Region|2023|2024|\n|---|---|---|\n|North|120|131|";
    const long = "the figures are taken from the audited accounts of each of the companies and exclude discontinued operations.";
    for (const note of [`Source: ${long}`, `* ${long}`, `(1) ${long}`, `Note: ${long}`, `注：${"本表数据均取自各公司经审计的年度财务报告，不包括已终止经营的业务。".repeat(3)}`]) {
      expect(continuedTableHeaderAcross("|East|77|81|", before([`${years}\n\n${note}\n\n12`]))?.back, note).toBe(1);
    }
    expect(continuedTableHeaderAcross("|East|77|81|", before([`${years}\n\nIn the year ${long}`]))).toBeNull();
  });
});
