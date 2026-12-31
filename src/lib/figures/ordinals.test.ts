import { describe, expect, it } from "vitest";
import { evaluateClaimAgainstPassage } from "../citation-check";
import { quantities } from "./read";

const marked = (claim: string, passage: string) => evaluateClaimAgainstPassage(claim, passage, passage);
const AGAIN = "乙方应在接到书面通知后十五日内免费更换或修复，并重新申请验收；第二次验收仍不合格的，甲方有权解除本合同。";
const BUYER = "甲方（采购方）：临川市第二人民医院，统一社会信用代码见附件。";

describe("a place in an order, a name, and a line's end inside a number (59.0)", () => {
  it("reads a number across the end of its line, wherever that falls", () => {
    for (const broken of ["第二\n次", "第\n二次"]) expect(marked("第二次验收仍不合格的，甲方有权解除本合同。", AGAIN.replace("第二次", broken)), broken).toEqual([]);
    for (const broken of ["十五\n日", "十\n五日", "十五日"]) {
      expect(marked("乙方应在十五日内更换。", AGAIN.replace("十五日", broken)), broken).toEqual([]);
      expect(marked("乙方应在二十五日内更换。", AGAIN.replace("十五日", broken)), broken).not.toEqual([]);
    }
    expect(quantities("违约金为百分\n之二十，款项三千\n万元").map((q) => [q.text, q.value])).toEqual([["百分之二十", 20], ["三千万", 3e7]]);
    // One under another they are rows, not one number.
    expect(quantities("一\n二\n三次").map((q) => q.value)).toEqual([3]);
  });

  it("holds an ordinal only against another of the same thing", () => {
    expect(marked("采购方为临川市第二人民医院。", BUYER)).toEqual([]);
    // Named where the passage only says 甲方: nothing there contradicts it.
    expect(marked("甲方（临川市第二人民医院）有权解除本合同。", "验收仍不合格的，甲方有权解除本合同。")).toEqual([]);
    expect(marked("第二次验收不合格的可以解除。", "验收仍不合格的，甲方有权解除本合同。")).toEqual([]);
    expect(marked("采购方为临川市第三人民医院。", BUYER)).toEqual(["三"]);
    expect(marked("第三次验收仍不合格的，甲方有权解除本合同。", AGAIN)).toEqual(["三"]);
    expect(marked("第三次验收仍不合格的，甲方有权解除本合同。", AGAIN.replace("第二次", "第二\n次"))).toEqual(["三"]);
    // A count is one still.
    expect(marked("验收共三次。", "验收共两次。")).not.toEqual([]);
  });
});
