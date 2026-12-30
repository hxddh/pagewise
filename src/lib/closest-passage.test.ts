import { beforeEach, describe, expect, it, vi } from "vitest";
import { closestPassage } from "./closest-passage";
import { absencesIn, isUncitedFactualAnswer } from "./run-citation-check";
import type { PageText } from "./types";

const PAGES = vi.hoisted(() => [
  "第一条 定义。本合同所称设备指医学影像设备。",
  "5.3 甲方逾期付款的，每逾期一日按逾期金额的万分之三向乙方支付违约金。质保期为最终验收合格之日起三十六个月。",
  "争议由合同签订地人民法院管辖。",
]);
vi.mock("./doc-cache", async (orig) => {
  const actual = await orig<typeof import("./doc-cache")>();
  const pages = PAGES.map((text, i) => ({ page: i + 1, text }));
  return { docCache: Object.assign(Object.create(actual.docCache), { get: () => ({ kind: "pdf", totalPages: 3, path: "/d.pdf", pages }), getPages: () => pages }) };
});
import { __resetRunSteeringForTests } from "./agent-steering";
import { checkCitationsOnce } from "./pagewise-chat-transport";
import { createUsageMetadataTracker, noteOpeningPages } from "./run-metadata";

const pages = PAGES.map((text, i) => ({ page: i + 1, text })) as PageText[];
const LATE = "甲方逾期付款要承担什么违约责任？";

describe("what an answer says the document does not have (58.0)", () => {
  it("is read sentence by sentence, whatever else the answer quotes", () => {
    expect(absencesIn('违约金为万分之三〔p2 "万分之三"〕。合同没有约定逾期利息。')).toEqual(["合同没有约定逾期利息"]);
    expect(absencesIn("合同未作约定。Kein Betrag〔—〕.")).toEqual(["合同未作约定", "Kein Betrag"]);
    expect(absencesIn("本合同未约定的事项，按民法典处理。")).toEqual([]);
    expect(isUncitedFactualAnswer("合同中没有约定甲方逾期付款 30 日以上的利息如何计算。")).toBe(false);
  });

  it("is shown with the passage nearest to the question", () => {
    expect(closestPassage(pages, LATE, "合同未约定甲方逾期付款的违约责任。")).toEqual({
      page: 2,
      quote: "5.3 甲方逾期付款的，每逾期一日按逾期金额的万分之三向乙方支付违约金。",
    });
    expect(closestPassage(pages, "设备能不能转租给第三人？", "合同没有约定〔—〕。")).toBeNull();
    expect(closestPassage(pages, LATE, "按万分之三支付。")).toBeNull();
    // Cited already: the reader has the page.
    expect(closestPassage(pages, LATE, '每日万分之三〔p2 "万分之三"〕。没有约定其他责任。')).toBeNull();
  });
});

describe("in a run", () => {
  beforeEach(() => {
    __resetRunSteeringForTests();
    noteOpeningPages([1, 2, 3]);
  });
  it("goes with the answer once every page was read, and corrects nothing", async () => {
    const queue = vi.fn();
    await checkCitationsOnce({ queue }, "/d.pdf", undefined, LATE)({ text: "合同没有约定甲方逾期付款的违约责任〔—〕。" });
    expect(queue).not.toHaveBeenCalled();
    const meta = createUsageMetadataTracker("m").messageMetadata({ part: { type: "finish", finishReason: "stop" } });
    expect(meta?.closest?.page).toBe(2);
  });
});
