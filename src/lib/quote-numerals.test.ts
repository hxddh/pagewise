import { describe, expect, it } from "vitest";
import { locateQuoteAll } from "./quote-locate";
import { inDigits } from "./quote-numerals";
import type { TextItemRect } from "./types";

const page = (...lines: string[]): TextItemRect[] =>
  lines.map((text, i) => ({ text, rect: { x: 72, y: 700 - i * 14, width: 400, height: 12 } }));
const lit = (items: TextItemRect[], quote: string) =>
  locateQuoteAll(items, quote).map((m) => m.rects.map((r) => (r.part ? r.part.text.slice(r.part.from, r.part.to) : "*")).join("|"));

describe("a quote whose numbers the page writes the other way (56.0)", () => {
  it("finds 36个月 where the page has 三十六个月, and marks just those words", () => {
    expect(lit(page("6.2 质保期为最终验收合格之日起三十六个月。质保期内"), "36个月")).toEqual(["三十六个月"]);
    expect(lit(page("质保期为 36 个月，自验收起算。"), "质保期为三十六个月")).toEqual(["质保期为 36 个月"]);
    expect(lit(page("并按合同总价的百分之二十支", "付违约金，每次人民币伍仟元。"), "合同总价的20%支付违约金")).toHaveLength(1);
    expect(lit(page("每发生一次，按人民币伍仟元支付"), "人民币5,000元")).toEqual(["人民币伍仟元"]);
    expect(lit(page("合同总价为四百三十六万八千元整"), "合同总价为436.8万元")).toEqual(["合同总价为四百三十六万八千元"]);
  });

  it("never takes one number for another", () => {
    const p = page("质保期为三十六个月，三百五十元，两三个月，表2三个月，百分之十点五，二〇二五年。");
    for (const q of ["质保期为30个月", "质保期为6个月", "16个月，350", "23个月，百分", "表23个月", "百分之10支付", "百分之1，二", "2026年。"]) {
      expect(lit(p, q), q).toEqual([]);
    }
    expect(lit(page("付款期为三十六个工作日"), "6个工作日")).toEqual([]);
    expect(lit(page("利率为百分之十点五，按年"), "利率为10%")).toEqual([]);
    for (const written of ["一万亿", "1万亿"]) {
      expect(lit(page(`合同总价为${written}元整`), "合同总价为10000元整"), written).toEqual([]);
      expect(lit(page(`合同总价为${written}元整`), "合同总价为1,000,000,000,000元"), written).toHaveLength(1);
    }
    expect(inDigits("两三个月三百五").text).toBe("两三个月三百五");
    expect(inDigits("二十三、一百零五、二〇二五、十").text).toBe("23、105、2025、10");
  });
});
