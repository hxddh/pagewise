import { describe, expect, it } from "vitest";
import { collectReadPages } from "./read-pages";
import { compactToolOutput } from "./prune-chat-history";

/** A finished `read` call, as the transcript holds it. */
function read(pages: Array<{ page: number; text?: string; status?: string }>, state = "output-available") {
  return { type: "tool-read", toolCallId: `r-${Math.random()}`, state, input: {}, output: { pages } } as never;
}

describe("collectReadPages (v33)", () => {
  it("collects the pages reads returned text for, deduped and sorted", () => {
    expect(
      collectReadPages([
        read([{ page: 5, text: "e" }, { page: 2, text: "b" }]),
        read([{ page: 2, text: "b" }, { page: 9, text: "i" }]),
      ]),
    ).toEqual([2, 5, 9]);
  });

  it("does not claim pages a read asked for but did not return", () => {
    expect(
      collectReadPages([read([{ page: 3, text: "c" }, { page: 4, status: "scan-limit" }, { page: 5, status: "empty" }])]),
    ).toEqual([3]);
  });

  it("ignores other tools, unfinished calls and cancelled ones", () => {
    const search = { type: "tool-search", toolCallId: "s", state: "output-available", input: {}, output: { hits: [{ page: 1 }] } } as never;
    const cancelled = { type: "tool-read", toolCallId: "c", state: "output-available", input: {}, output: "[cancelled]" } as never;
    expect(collectReadPages([search, cancelled, read([{ page: 7, text: "g" }], "input-available")])).toEqual([]);
  });

  it("keeps the pages of a read shortened in history (Codex on #211)", () => {
    const pruned = {
      type: "tool-read", toolCallId: "p", state: "output-available", input: { pages: "1-20" },
      output: "[Read pages 2–4, 9, 1200 chars: Terms — read again to quote verbatim]",
    } as never;
    const one = { type: "tool-read", toolCallId: "q", state: "output-available", input: { pages: 7 },
      output: "[Read page 7, 300 chars — read again to quote verbatim]" } as never;
    expect(collectReadPages([pruned, one])).toEqual([2, 3, 4, 7, 9]);
  });

  it("reads back exactly what history compaction writes", () => {
    const output = compactToolOutput("read", { pages: "1-9" }, { pages: [{ page: 2, text: "a" }, { page: 3, text: "b" }, { page: 8, text: "c" }, { page: 5, status: "empty" }] });
    expect(collectReadPages([{ type: "tool-read", toolCallId: "r", state: "output-available", input: {}, output } as never])).toEqual([2, 3, 8]);
  });

  it("returns empty for missing/empty parts", () => {
    expect(collectReadPages(undefined)).toEqual([]);
    expect(collectReadPages([])).toEqual([]);
  });
});
