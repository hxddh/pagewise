import { describe, expect, it, vi } from "vitest";
import type { LoadedDocument } from "./types";

vi.mock("./mark-store", () => ({ getMarks: () => [] }));
const { buildSmartStarters } = await import("./smart-starters");

const t = (key: string, vars?: Record<string, string | number>) => `${key}${vars ? ` ${Object.values(vars).join(" ")}` : ""}`;
const doc = (titles: Array<[string, number]>) =>
  ({ kind: "pdf", path: "/a.pdf", totalPages: 23, outline: titles.map(([title, page]) => ({ title, page, level: 1 })) }) as unknown as LoadedDocument;

describe("suggested questions (54.0)", () => {
  const contract = doc([["Master Supply Agreement", 1], ["Contents", 1], ["1. Definitions", 2], ["2. Supply of Goods", 4], ["3. Delivery", 7]]);

  it("asks about the whole document on its first page, and about a section that says something", () => {
    expect(buildSmartStarters(contract, 1, 23, t).slice(0, 2)).toEqual(["empty.exampleWholeDoc 23", "empty.starterOutline 1. Definitions"]);
  });

  it("asks about the section in view, and the next one", () => {
    expect(buildSmartStarters(contract, 4, 23, t).slice(0, 2)).toEqual(["empty.starterSection 4 2. Supply of Goods", "empty.starterOutline 3. Delivery"]);
    // At the end, an earlier one.
    expect(buildSmartStarters(contract, 7, 23, t)[1]).toBe("empty.starterOutline 1. Definitions");
  });

  it("asks about the section being read, not the first that begins on the page (55.0)", () => {
    const outline = contract.outline!;
    expect(buildSmartStarters(contract, 7, 23, t, outline[3])[0]).toBe("empty.exampleThisPage 7");
    const near = doc([["2. Supply of Goods", 4], ["3. Delivery", 5], ["3.1 Risk", 5]]);
    expect(buildSmartStarters(near, 5, 23, t, near.outline![0])[0]).toBe("empty.starterSection 4 2. Supply of Goods");
    expect(buildSmartStarters(near, 5, 23, t, near.outline![2])[0]).toBe("empty.starterSection 5 3.1 Risk");
    expect(buildSmartStarters(near, 3, 23, t, null)[0]).toBe("empty.exampleThisPage 3");
  });

  it("asks nothing about a list of contents or references, in either language", () => {
    const book = doc([["Preface", 2], ["目 录", 3], ["Table of Contents", 4], ["References", 22]]);
    expect(buildSmartStarters(book, 3, 23, t).join()).not.toMatch(/目|starterOutline|starterSection/);
  });
});
