/** A mark's words with a letter misread by OCR (56.0): the same passage, or another that says something else. */
import { describe, expect, it } from "vitest";
import { foldWords } from "../lib/quote-locate";
import { misreadPlace } from "./mark-misread";

const BEFORE = "This agreement is made between the parties named on its first page and takes effect when both have signed it.";
const AFTER = "Notices are sent by courier to the address each party has given, and are received on the working day that follows.";
const CLAUSE = "The purchaser shall settle every undisputed invoice within thirty days of the date on which the goods are delivered to its principal warehouse.";
const ZH_BEFORE = "本协议由首页所列各方签订，自盖章之日起生效，一式四份，具有同等法律效力。";
const ZH = "甲方应当在收到设备清单之后组织技术人员对设备进行调试，发现质量问题的，应当书面通知对方并说明具体情况。";
const ZH_AFTER = "通知以快递方式送达对方预留的地址，签收次日视为送达。";

/** What the mark on `marked` is taken to be in a document of these. */
function found(marked: string, ...document: string[]): string | null {
  const text = foldWords(document.join(" "));
  const place = misreadPlace(marked, foldWords(marked), text);
  return place && text.slice(place.from, place.to);
}
const changed = (text: string, from: string, to: string) => {
  expect(text).toContain(from);
  return text.replace(from, to);
};

describe("a passage OCR misread a letter of", () => {
  it.each([
    ["undisputed", "undispnted"],
    ["delivered", "delivcred"],
    ["the goods", "tne goods"],
    ["warehouse", "warehou5e", null],
    ["principal", "prineipal"],
    ["undisputed invoice", "undisputed invoice,"],
    ["purchaser", "purchascr", null], // in its last letters another word may be made: "lessee"
  ])("%s, read as %s", (from, to, none?: null) => {
    const now = changed(CLAUSE, from, to);
    expect(found(CLAUSE, BEFORE, now, AFTER)).toBe(none === null ? null : foldWords(now));
  });

  it("two in a long passage, each in a word of its own, and not two in one word", () => {
    const now = changed(changed(CLAUSE, "undisputed", "undispnted"), "delivered", "delivcred");
    expect(found(CLAUSE, BEFORE, now, AFTER)).toBe(foldWords(now));
    expect(found(CLAUSE, BEFORE, changed(CLAUSE, "undisputed", "undlspnted"), AFTER)).toBeNull();
  });

  it("in Chinese, a character that makes no word with those beside it", () => {
    for (const [from, to] of [["组织", "组积"], ["具体情况", "具休情况"]] as const) {
      const now = changed(ZH, from, to);
      expect(found(ZH, ZH_BEFORE, now, ZH_AFTER)).toBe(foldWords(now));
    }
    // "具休" is in the document elsewhere: that is what it says.
    expect(found(ZH, ZH_BEFORE, changed(ZH, "具体情况", "具休情况"), "具休一词另有定义。")).toBeNull();
  });
});

describe("a passage that says something else is not the mark's", () => {
  it.each([
    ["thirty", "thirsty"], ["thirty", "ninety"], ["thirty days", "30 days"], ["shall settle", "shall not settle"], ["shall settle", "may settle"],
    ["shall settle", "shell settle"], ["every", "any"], ["undisputed", "disputed"], ["purchaser", "purchasee"], ["settle", "sett1e"], ["delivered to", "delivered by"],
    ["within", "without"], ["on which", "in which"], ["delivered", "delibered"], ["principal warehouse.", "principal warehouses."], ["the goods", "no goods"], ["The purchaser", "A purchaser"], ["its principal", "his principal"], ["days", "day"],
  ])("%s made %s", (from, to) => {
    expect(found(CLAUSE, BEFORE, changed(CLAUSE, from, to), AFTER)).toBeNull();
  });

  it("nor when it is a number of digits, with its near twin there or alone", () => {
    const clause = "The supplier credits the customer with 45 dollars for each full hour in which the service is not available to its users.";
    for (const to of ["46 dollars", "4 dollars", "450 dollars"]) {
      const twin = changed(clause, "45 dollars", to);
      expect(found(clause, BEFORE, twin, AFTER)).toBeNull();
      // Misread, and beside one that is as good as the same: which of them is not known.
      expect(found(clause, BEFORE, changed(clause, "customer", "custorner"), twin, AFTER)).toBeNull();
      expect(found(clause, BEFORE, changed(clause, "customer", "custorner"), AFTER)).not.toBeNull();
    }
  });

  it.each([
    ["甲方", "乙方"], ["应当在", "不应在"], ["收到", "发到"], ["之后", "之前"], ["应当书面", "可当书面"], ["具体", "全体"], ["书面通知", "书面通知。"],
  ])("%s made %s", (from, to) => {
    const now = changed(ZH, from, to);
    // A full stop more changes nothing of what it says.
    expect(found(ZH, ZH_BEFORE, now, ZH_AFTER)).toBe(from === "书面通知" ? foldWords(now) : null);
  });

  it("nor a short one, which something else may say almost as well", () => {
    expect(found("the undisputed invoice", BEFORE, "He paid the undispnted invoice at once.", AFTER)).toBeNull();
    expect(found("设备清单", ZH_BEFORE, "附件是设备清旦。", ZH_AFTER)).toBeNull();
  });
});
