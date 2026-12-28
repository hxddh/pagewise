import { describe, expect, it } from "vitest";
import { chineseNumeral, quantities, unstatedQuantities } from "./quantities";

const values = (s: string) => quantities(s).map((q) => [q.value, q.kind]);

describe("chineseNumeral", () => {
  it("reads lower and upper case, with 万", () => {
    expect(chineseNumeral("三十六")).toBe(36);
    expect(chineseNumeral("十")).toBe(10);
    expect(chineseNumeral("七十二")).toBe(72);
    expect(chineseNumeral("肆佰叁拾陆万捌仟")).toBe(4_368_000);
    expect(chineseNumeral("一千二百")).toBe(1200);
    expect(chineseNumeral("统一")).toBeNull();
    // 万亿 is one scale: a trillion was read as ten thousand.
    expect(chineseNumeral("一万亿")).toBe(1e12);
    expect(chineseNumeral("一万二千亿")).toBe(1.2e12);
    expect(chineseNumeral("三万亿五千亿")).toBeNull();
    expect(chineseNumeral("一亿二千万三千")).toBe(120_003_000);
  });
});

describe("quantities", () => {
  it("reads the spellings a contract uses", () => {
    expect(values("质保期为最终验收合格之日起三十六个月")).toEqual([[36, ""]]);
    expect(values("按逾期金额的万分之三支付")).toEqual([[0.03, "%"]]);
    expect(values("预付百分之三十，即 1,310,400.00 元")).toEqual([[30, "%"], [1310400, ""]]);
    expect(values("合同总价为人民币肆佰叁拾陆万捌仟元整")).toEqual([[4368000, ""]]);
    expect(values("Memory use is fixed at 12.5% of the cache")).toEqual([[12.5, "%"]]);
  });

  it("leaves words that only look like numbers alone", () => {
    expect(values("甲乙双方统一意见，任何一方不得")).toEqual([]);
    expect(values("第三方")).toEqual([]);
  });

  it("does not read page references", () => {
    expect(values("As page 12 says, and p. 14 repeats")).toEqual([]);
    expect(values("见第 12 页")).toEqual([]);
  });
});

describe("unstatedQuantities", () => {
  const passage = "质保期为最终验收合格之日起三十六个月。甲方逾期付款的，每逾期一日按逾期金额的万分之三向乙方支付违约金，合同总价为人民币肆佰叁拾陆万捌仟元整。";

  it("accepts the same number in another spelling or unit", () => {
    expect(unstatedQuantities("质保期是 36 个月", passage)).toEqual([]);
    expect(unstatedQuantities("质保期三年", passage)).toEqual([]);
    expect(unstatedQuantities("The warranty runs 3 years", passage)).toEqual([]);
    expect(unstatedQuantities("合同总价 436.8 万元", passage)).toEqual([]);
    expect(unstatedQuantities("合同总价 4,368,000 元", passage)).toEqual([]);
    expect(unstatedQuantities("违约金为每日万分之三", passage)).toEqual([]);
  });

  it("names the number the passage does not state", () => {
    expect(unstatedQuantities("质保期是 24 个月", passage).map((q) => q.text)).toEqual(["24"]);
    expect(unstatedQuantities("违约金为每日千分之三", passage).map((q) => q.text)).toEqual(["千分之三"]);
    expect(unstatedQuantities("质保期两年", passage).map((q) => q.value)).toEqual([2]);
  });

  it("has nothing to say about a sentence without numbers", () => {
    expect(unstatedQuantities("乙方负责维修", passage)).toEqual([]);
  });
});

describe("16.0: spellings 15.0 read wrong", () => {
  const ok = (claim: string, passage: string) => expect(unstatedQuantities(claim, passage).map((q) => q.text)).toEqual([]);

  it("B3: 万 after 亿 is part of the numeral", () => {
    expect(chineseNumeral("一亿五千万")).toBe(150_000_000);
    ok("金额为一亿五千万元", "金额为150,000,000元");
    ok("金额为1.5亿元", "金额为一亿五千万元");
    ok("合同价肆佰叁拾陆万捌仟元", "合同价4,368,000元");
  });

  it("B4: a year written digit by digit", () => {
    expect(chineseNumeral("二〇二五")).toBe(2025);
    ok("于二〇二五年生效", "于2025年生效");
  });

  it("B5: per mille and per ten thousand are percentages", () => {
    ok("费率为万分之三", "费率为0.03%");
    ok("rate of 0.3%", "按千分之三计");
    expect(unstatedQuantities("费率为千分之三", "费率为万分之三").map((q) => q.text)).toEqual(["千分之三"]);
  });

  it("B5: percent spelled as a word", () => {
    ok("a 30 percent deposit", "定金为30%");
    ok("a 30 per cent deposit", "定金为百分之三十");
  });

  it("B5: a bare 万 or 亿 scales the number", () => {
    ok("罚款131.04万", "罚款1,310,400元");
    ok("5万", "50,000");
    ok("5万元", "50000");
    expect(unstatedQuantities("罚款13.04万", "罚款1,310,400元").map((q) => q.text)).toEqual(["13.04万"]);
  });

  it("B5: halves and quarters", () => {
    ok("保修6个月", "保修半年");
    ok("期限一年半", "期限18个月");
    ok("每3个月结算", "每一个季度结算");
    expect(unstatedQuantities("保修9个月", "保修半年").map((q) => q.text)).toEqual(["9"]);
  });

  it("B5: clause and section numbers are not quantities", () => {
    expect(values("见第9.2款")).toEqual([]);
    expect(values("按第十二条执行")).toEqual([]);
    expect(values("See Section 12.3 and clause 4")).toEqual([]);
  });
});

describe("v31 R-03 (B2): a loss or decline stated against an accounting negative", () => {
  const unstated = (claim: string, passage: string) => unstatedQuantities(claim, passage).map((q) => q.text);

  it("matches by magnitude when the claim carries a loss / decline word", () => {
    expect(unstated("Operating loss was $1.2 million", "Operating loss ($1,200,000)")).toEqual([]);
    expect(unstated("Revenue declined 5.2%", "Revenue (5.2%)")).toEqual([]);
    expect(unstated("Revenue declined 5.2%", "Revenue change −5.2%")).toEqual([]);
    expect(unstated("营业利润亏损120万元", "营业利润 (1,200,000)元")).toEqual([]);
    expect(unstated("收入同比下降5.2%", "收入同比 -5.2%")).toEqual([]);
  });

  it("still catches a negative written as a positive with no direction word", () => {
    expect(unstated("Revenue growth was +3.2%", "Revenue growth -3.2%")).toEqual(["+3.2%"]);
    expect(unstated("Revenue growth was 3.2%", "Revenue growth -3.2%")).toEqual(["3.2%"]);
    expect(unstated("Revenue declined +3.2%", "Revenue growth -3.2%")).toEqual(["+3.2%"]);
  });

  it("does not let a direction word excuse a different magnitude", () => {
    expect(unstated("Operating loss was $1.5 million", "Operating loss ($1,200,000)")).toEqual(["$1.5 million"]);
  });
});

describe("v31 R-21 (B4): clock times, quarters, space-grouped thousands", () => {
  const unstated = (claim: string, passage: string) => unstatedQuantities(claim, passage).map((q) => q.text);

  it("reads 10:00 a.m. and 10 a.m. as the same time, and 10 p.m. as a different one", () => {
    expect(unstated("The meeting starts at 10:00 a.m.", "Meetings begin at 10 a.m. sharp.")).toEqual([]);
    expect(unstated("The meeting starts at 10 a.m.", "Meetings begin at 10:00 a.m. sharp.")).toEqual([]);
    expect(unstated("The meeting starts at 10 am", "Meetings begin at 10:00.")).toEqual([]);
    expect(unstated("The meeting starts at 10:30 a.m.", "Meetings begin at 10:30 sharp.")).toEqual([]);
    expect(unstated("The meeting starts at 10 p.m.", "Meetings begin at 10:00 a.m. sharp.")).toEqual(["10 p.m."]);
  });

  it("reads Q3 as the third quarter", () => {
    expect(unstated("Q3 revenue was $4 million", "Revenue in the third quarter was $4 million.")).toEqual([]);
    expect(unstated("Q3 revenue was $4 million", "第三季度收入为400万美元")).toEqual([]);
    expect(unstated("Q4 revenue was $4 million", "Revenue in the third quarter was $4 million.")).toEqual(["Q4"]);
    // "third quarter" in a claim is not made to need a number of its own.
    expect(unstated("Third-quarter revenue was $4 million", "Revenue for the three months to September was $4 million.")).toEqual([]);
  });

  it("reads a space as a thousands separator after a currency", () => {
    expect(unstated("The fee is €1,000", "The fee is EUR 1 000 per year.")).toEqual([]);
    expect(unstated("The fee is EUR 1 000", "The fee is €1,000 per year.")).toEqual([]);
    expect(unstated("The fee is EUR 12 500", "The fee is 12 500 euros per year.")).toEqual([]);
    expect(unstated("The fee is €2,000", "The fee is EUR 1 000 per year.")).toEqual(["€2,000"]);
  });
});

describe("a sign written after a currency (Codex on #182)", () => {
  it("is the claim's own sign, never excused as an accounting negative", () => {
    expect(unstatedQuantities("Net loss was USD +3.2 million", "Net loss was (USD 3.2 million).").length).toBeGreaterThan(0);
    // Unsigned, the loss word still matches the accounting negative.
    expect(unstatedQuantities("Net loss was USD 3.2 million", "Net loss was (USD 3.2 million).")).toEqual([]);
  });
});

describe("a loss word in another clause (Codex on #182)", () => {
  it("does not excuse a figure it does not describe", () => {
    const source = "Despite a loss in customers, net income was ($3.2 million).";
    expect(unstatedQuantities("Despite a loss in customers, net income was $3.2 million", source).length).toBeGreaterThan(0);
    expect(unstatedQuantities("Net loss was $3.2 million", "Net loss was ($3.2 million).")).toEqual([]);
  });
});

describe("a bound's role is not a loss (Codex on #182)", () => {
  it("still catches a reversed sign on a lower bound", () => {
    expect(unstatedQuantities("The lower bound is 5%", "The lower bound is -5%.").map((q) => q.text)).toEqual(["5%"]);
    // A real decline still matches by magnitude.
    expect(unstatedQuantities("Margin was 5% lower", "Margin change: -5%.")).toEqual([]);
  });
});

describe("a level reached after a decline keeps its sign (Codex on #182)", () => {
  it("catches a reversed destination value", () => {
    expect(unstatedQuantities("Operating margin fell to 5%", "Operating margin fell to -5%.").map((q) => q.text)).toEqual(["5%"]);
    expect(unstatedQuantities("营业利润率降至5%", "营业利润率降至 -5%。").map((q) => q.text)).toEqual(["5%"]);
    // The amount of the fall still matches by magnitude.
    expect(unstatedQuantities("Operating margin fell by 5%", "Operating margin change: -5%.")).toEqual([]);
  });
});

describe("a UTC offset keeps its sign (Codex on #182)", () => {
  it("catches a reversed offset", () => {
    expect(unstatedQuantities("The meeting starts at 10:00 (UTC +05:00)", "The meeting starts at 10:00 (UTC -05:00).").map((q) => q.text)).toEqual(["+05:00"]);
    expect(unstatedQuantities("The meeting starts at 10:00 (UTC -05:00)", "The meeting starts at 10:00 (UTC -05:00).")).toEqual([]);
    expect(unstatedQuantities("The meeting starts at 10:00", "The meeting starts at 10:00 a.m.")).toEqual([]);
  });
});

describe("a time range is not a signed offset", () => {
  it("reads the dash of 9:00-17:00 as a range", () => {
    expect(unstatedQuantities("Open from 9:00 to 17:00", "Opening hours: 9:00-17:00.")).toEqual([]);
    expect(unstatedQuantities("The call is at 10:00 GMT+01:00", "The call is at 10:00 GMT-01:00.").map((q) => q.text)).toEqual(["+01:00"]);
  });
});
