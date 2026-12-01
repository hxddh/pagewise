import { describe, expect, it } from "vitest";
import { collectReadPages } from "./read-pages";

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

  it("returns empty for missing/empty parts", () => {
    expect(collectReadPages(undefined)).toEqual([]);
    expect(collectReadPages([])).toEqual([]);
  });
});
