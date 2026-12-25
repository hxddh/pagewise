import { describe, expect, it } from "vitest";
import { otherLanguage } from "./query-language";

const en = [{ text: "The Supplier shall deliver the goods within thirty days of the order. ".repeat(20) }];
const zh = [{ text: "供应商应当在收到订单后三十日内交付货物，逾期应支付违约金。".repeat(20) }];

describe("otherLanguage (52.0)", () => {
  it("names the document's language when the words are in the other script", () => {
    expect(otherLanguage("违约金是多少", en)).toContain("English");
    expect(otherLanguage("late delivery penalty", zh)).toBe("Chinese");
    expect(otherLanguage("遅延の罰則", [{ text: "これは契約書のほんぶんであり、のうひんのきげんをさだめる。".repeat(20) }])).toBeNull();
  });

  it("says nothing when they agree, are mixed, or are only figures", () => {
    expect(otherLanguage("delivery", en)).toBeNull();
    expect(otherLanguage("违约金", zh)).toBeNull();
    expect(otherLanguage("ETag 是什么", en)).toBeNull();
    expect(otherLanguage("30.5%", zh)).toBeNull();
    expect(otherLanguage("违约金", [{ text: "" }])).toBeNull();
  });
});
