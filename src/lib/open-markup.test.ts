import { describe, expect, it } from "vitest";
import { settleOpenMarkup } from "./open-markup";

describe("markup still being written (59.0)", () => {
  it.each([
    ["The cap is **EUR 5", "The cap is **EUR 5**"],
    ["The cap is **EUR ", "The cap is **EUR**"],
    ["The cap is **EUR 5*", "The cap is **EUR 5**"],
    ["The cap is **", "The cap is "],
    ["- **责任上限：", "- **责任上限：**"],
    ["an *Annex", "an *Annex*"],
    ["**a *b* c", "**a *b* c**"],
    ["**a *b*", "**a *b***"],
    ["the `read", "the `read`"],
    ["the `", "the "],
    ["see [the page](https://exa", "see the page"],
    ["Three things\n-", "Three things"],
  ])("%j reads %j", (tail, shown) => expect(settleOpenMarkup(tail)).toBe(shown));

  it.each(["Done.", "**All** of it", "2 * 3 and 2*3", "* an item", "a \\*star", "- one\n- two", "`**` is bold", "```\n**raw\n| a"])("%j is left as it is", (tail) =>
    expect(settleOpenMarkup(tail)).toBe(tail),
  );

  it("holds a table back until the line under its head is whole, and then not", () => {
    const table = "So:\n| Term | Days |\n| --- | --- |\n| Notice | 30 |";
    const at = [...table].map((_, i) => settleOpenMarkup(table.slice(0, i + 1)));
    expect(at.filter((text) => text.includes("|") && !/\| --- \| -+/.test(text))).toEqual([]);
    expect(at.at(-1)).toBe(table);
    expect(at).toContain("So:\n| Term | Days |\n| --- | --- |\n| Notice");
    // The same text while it waits: nothing to parse again.
    expect(new Set(at.slice(4, 24))).toEqual(new Set(["So:"]));
  });

  it("never shows a mark on its own, wherever the text stops", () => {
    const text = "**One** is `two`, *three* and **four:** five\n- **Six** 〔p1〕";
    for (let i = 1; i <= text.length; i += 1) {
      const shown = settleOpenMarkup(text.slice(0, i));
      expect((shown.match(/\*/g) ?? []).length % 2, shown).toBe(0);
      expect((shown.match(/`/g) ?? []).length % 2, shown).toBe(0);
    }
  });
});
