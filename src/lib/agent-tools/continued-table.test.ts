import { describe, expect, it } from "vitest";
import { continuedTableHeader, headerlessOpeningColumns, trailingTableHeader } from "./continued-table";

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
