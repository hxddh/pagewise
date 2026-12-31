import { describe, expect, it } from "vitest";
import { judgeFigures } from "./compare";

const wrong = (claim: string, passage: string) => judgeFigures(claim, passage).contradicted.map((q) => q.text);
/** Every figure of the claim stands. */
const settled = (claim: string, passage: string) => {
  const { contradicted, unsettled } = judgeFigures(claim, passage);
  return contradicted.length + unsettled.length === 0;
};

describe("dates worked out from dates (58.0)", () => {
  const start = "本合同于 2025 年 4 月 17 日生效，乙方应于生效之日起四十五日内将全部设备运抵甲方。";
  it("are held to the arithmetic, across two cited passages too", () => {
    expect(wrong("设备最迟 2025 年 6 月 1 日送到。", start)).toEqual([]);
    expect(wrong("设备最迟 2025 年 6 月 1 日送到。", "乙方应于本合同生效之日起四十五日内交付。\n日期：2025 年 4 月 17 日 日期：2025 年 4 月 17 日")).toEqual([]);
    expect(wrong("The warranty ends in July 2026.", "The warranty runs for 18 months from delivery on 10 January 2025.")).toEqual([]);
    expect(wrong("The option lapses on 2 May 2024.", "Notice must be given 30 days before 1 June 2024.")).toEqual([]);
  });

  it("no more than two days of two years are let through", () => {
    const passed = Array.from({ length: 730 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)))
      .map((d) => `${d.getUTCFullYear()} 年 ${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日`)
      .filter((d) => wrong(`设备最迟 ${d}送到。`, start).length === 0);
    expect(passed).toEqual(["2025 年 4 月 17 日", "2025 年 5 月 31 日", "2025 年 6 月 1 日"]);
  });

  it("and where the claim sets the sum out itself, from the passage's date", () => {
    const signed = "日期：2025 年 4 月 17 日";
    expect(wrong("2025 年 4 月 17 日加四十五日即 2025 年 6 月 1 日。", signed)).not.toContain("2025 年 6 月 1 日");
    expect(wrong("2025 年 4 月 17 日加四十五日即 2025 年 6 月 11 日。", signed)).toContain("2025 年 6 月 11 日");
    expect(wrong("2025 年 4 月 16 日加四十五日即 2025 年 5 月 31 日。", signed)).toContain("2025 年 4 月 16 日");
  });

  it("counted back where the words say before, on either side of the length", () => {
    const back: Array<[string, string]> = [
      ["乙方须在2025年6月1日前三十日提交申请。", "申请最迟在2025年5月2日提交。"],
      ["乙方须于 2025 年 6 月 1 日之前至少 30 日提交申请。", "申请最迟在2025年5月2日提交。"],
      ["本合同于2025年6月1日届满，不续签的应提前三十日通知。", "通知最迟在2025年5月2日发出。"],
      ["本合同于2025年6月1日届满。届满前三十日应书面通知。", "通知最迟在2025年5月2日发出。"],
      ["会议定于2025年6月1日召开，三十日前发出通知。", "通知最迟在2025年5月2日发出。"],
      ["The term ends on 1 June 2025; notice is due 30 days in advance.", "Notice is due by 2 May 2025."],
    ];
    for (const [passage, claim] of back) {
      expect(wrong(claim, passage), passage).toEqual([]);
      const later = claim.replace("5月2日", "7月1日").replace("2 May", "1 July");
      expect(wrong(later, passage), passage).not.toEqual([]);
    }
    // The first thirty days after a date are counted on.
    expect(wrong("前三十日到2025年7月1日为止。", "本合同于2025年6月1日生效，生效后的前三十日为试用期。")).toEqual([]);
    expect(wrong("付款最迟在2025年7月1日。", "应自2025年6月1日起三十日内付款，逾期前应先行通知。")).toEqual([]);
    expect(wrong("Payment is due by 1 July 2025.", "Payment is due within 30 days of 1 June 2025 or on delivery if earlier.")).toEqual([]);
    // And in a sum the claim sets out itself.
    expect(wrong("2025年6月1日前三十日即2025年5月2日。", "本合同于2025年6月1日届满。")).not.toContain("2025年5月2日");
    expect(wrong("2025年6月1日前三十日即2025年7月1日。", "本合同于2025年6月1日届满。")).toContain("2025年7月1日");
  });

  // 59.0: which length goes with which date is not judged. A date some date and some length come to stands.
  it("stand whatever other lengths and dates are near", () => {
    const lease = "租期自2024年9月1日起，共三十六个月。";
    for (const more of ["", "承租人提前解约的，应提前六十日书面通知。", "逾期十五日未付租金的，出租人有权解除合同。", "违约金为两个月租金。", "装修免租期为30日。", "房屋保修期为一年。"]) {
      for (const claim of ["租约到2027年8月31日届满。", "租约三年，2027年8月底到期。", "租约2027年到期。"]) expect(settled(claim, lease + more), claim + more).toBe(true);
      expect(wrong("租约到2026年12月31日届满。", lease + more), more).toEqual(["2026年12月31日"]);
      expect(wrong("租约2029年到期。", lease + more), more).toEqual(["2029"]);
    }
    const passage = "The contract begins on 1 January 2025 and payment is due within 30 days of delivery on 1 June 2025.";
    expect(settled("Payment is due by 1 July 2025.", passage)).toBe(true);
    expect(wrong("Payment is due by 1 August 2025.", passage)).toEqual(["1 August 2025"]);
  });

  it("but not the day a thing began, nor one counted in working days", () => {
    const two = "The deed was signed on 5 May 2024. The option began on 1 June 2024. The notice period is 14 days.";
    expect(wrong("The option began on 15 June 2024.", two)).toEqual(["15 June 2024"]);
    expect(wrong("合同于2025年6月15日生效。", "合同于2025年6月1日生效，通知期为14日。")).toEqual(["2025年6月15日"]);
    expect(wrong("Payment is due by 11 June 2024.", "Payment is due within 10 business days of 1 June 2024.")).toEqual(["11 June 2024"]);
  });
});

describe("rates worked out (58.0)", () => {
  const daily = "甲方逾期付款的，每逾期一日按逾期金额的万分之三支付违约金。";
  it("for a year, and on the claim's own example", () => {
    expect(wrong("万分之三即每天 0.03%，年化约 10.95%。", daily)).toEqual([]);
    expect(wrong("万分之三，年化约 15.95%。", daily)).toEqual(["15.95%"]);
    expect(wrong("例如逾期 100 万元，10 天的违约金是 3,000 元。", daily)).toEqual([]);
    expect(wrong("例如逾期 100 万元，10 天的违约金是 30,000 元。", daily)).not.toEqual([]);
    // The length is counted in the rate's own periods, or settles nothing.
    expect(settled("例如逾期 100 万元，10 周的违约金是 21,000 元。", daily)).toBe(true);
    for (const said of ["10 周的违约金是 3,000 元", "10 个月的违约金是 3,000 元", "10 天的违约金是 300 元"]) {
      expect(settled(`例如逾期 100 万元，${said}。`, daily), said).toBe(false);
    }
    expect(settled("例如逾期 100 万美元，10 天的违约金是 3,000 元。", daily)).toBe(false);
    expect(settled("例如逾期 100 万美元，10 天的违约金是 3,000 美元。", daily)).toBe(true);
    expect(settled("例如逾期人民币 100 万元，10 天的违约金是 ¥3,000。", daily)).toBe(true);
    // The larger amount is not the principal for being larger.
    const steep = "每逾期一日按逾期金额的百分之一支付违约金。";
    for (const said of ["逾期 100 万元，50 天的违约金是 200 万元", "违约金是 200 万元，逾期 100 万元，共 50 天", "100 万元 50 天是 200 万元"]) {
      expect(settled(`例如${said}。`, steep), said).toBe(false);
    }
    expect(settled("例如逾期 100 万元，50 天的违约金是 50 万元。", steep)).toBe(true);
    expect(settled("例如违约金为 50 万元，对应逾期 100 万元、50 天。", steep)).toBe(true);
    expect(settled("例如逾期 100 万元，200 天的违约金是 200 万元。", steep)).toBe(true);
    const english = "Late sums bear interest at 0.03% per day.";
    expect(settled("For example, interest on $1,000,000 for 10 days is $3,000.", english)).toBe(true);
    expect(settled("Interest on, e.g., $1,000,000 for 10 days is $3,000.", english)).toBe(true);
    expect(settled("以逾期 100 万元、10 天为例，违约金是 3,000 元。", daily)).toBe(true);
    expect(settled("That is $3,000 on $1,000,000 for 10 days.", english)).toBe(true);
    expect(settled("That is $3,000 on $1,000,000 for 10 days.", `The overdue principal is $500,000. ${english}`)).toBe(false);
    // Told as a fact, it starts from the passage's figures.
    const told = "The overdue principal is $1,000,000 and the interest for 10 days is $3,000.";
    expect(wrong(told, `The overdue principal is $500,000. ${english}`)).toContain("$1,000,000");
    expect(settled(told, `The overdue principal is $1,000,000, paid 10 days late. ${english}`)).toBe(true);
    expect(wrong(told, english)).toEqual([]);
    const due = `Payment is due in 30 days. ${english}`;
    expect(wrong(told, due)).toEqual([]);
    expect(settled(told, due)).toBe(false);
    expect(settled(told, english)).toBe(false);
    expect(settled("For example, interest on $3,000 for 10 days is $1,000,000.", english)).toBe(false);
    const yearly = "借款利率为年利率 6%。";
    expect(wrong("例如借款 100 万元，6 个月的利息是 30,000 元。", yearly)).toEqual([]);
  });
});

describe("worked out one way only (58.0)", () => {
  const daily = "Late sums bear interest at 0.03% per day.";
  const open = (claim: string, passage: string) => {
    expect(wrong(claim, passage), claim).toEqual([]);
    expect(settled(claim, passage), claim).toBe(false);
  };

  it("two examples do not vouch for each other", () => {
    open("For example, interest on $1,000,000 for 10 days is $6,000 and for 20 days is $3,000.", daily);
    open("例如逾期 100 万元，10 天的违约金是 6,000 元，20 天的是 3,000 元。", "每逾期一日按逾期金额的万分之三支付违约金。");
  });

  it("a rate is the one spoken of", () => {
    const two = "逾期付款的，每日按万分之三支付违约金。逾期交货的，每日按千分之一支付违约金。";
    // Of two, the one the claim gives; where it gives none, neither is called right (59.0).
    for (const rate of ["36.5%", "10.95%"]) open(`逾期付款的违约金年化约 ${rate}。`, two);
    expect(settled("千分之一，年化约 36.5%。", two)).toBe(true);
    open("例如逾期付款 100 万元，10 天的违约金是 10,000 元。", two);
    expect(settled("例如逾期付款 100 万元，按万分之三，10 天的违约金是 3,000 元。", two)).toBe(true);
    expect(settled("万分之三，年化约 10.95%。", two)).toBe(true);
  });

  it("a sum does not follow where the rate is not all there is to the charge", () => {
    const claim = "For example, interest on $1,000,000 for 10 days is $3,000.";
    for (const more of [", capped at $1,000.", ". The total interest shall not exceed $1,000.", ",\nsubject to a minimum charge of $5,000.", ", compounded daily.", " after a grace period of 5 days."]) open(claim, `Interest is 0.03% per day${more}`);
    expect(settled(claim, "Interest is 0.03% per day on the overdue amount. Invoices are sent monthly.")).toBe(true);
    const zh = "例如逾期 100 万元，10 天的违约金是 3,000 元。";
    for (const more of ["，累计不超过1,000元。", "。违约金以1,000元为限。", "，宽限期为五日。", "，自逾期第六日起计算。"]) open(zh, `每逾期一日按逾期金额的万分之三支付违约金${more}`);
    open("Interest of 1% per month is 12% a year.", "Interest is charged at 1% per month, compounded monthly.");
    open("The annual interest rate is 10.95%.", "Interest is 0.03% per day on business days only.");
    open("The annual interest rate is 36.5%.", "Interest is 0.1% per day, but shall not exceed 24% a year.");
    open("年利率为 36%。", "月利率为3%，但年利率最高不超过24%。");
  });

  it("a year is as long as it is said to be", () => {
    for (const [basis, right, wrongly] of [["calculated using a 365-day year", "10.95%", "10.8%"], ["on the basis of a year of 360 days", "10.8%", "10.95%"], ["Actual/360", "10.8%", "10.95%"]] as const) {
      const passage = `Interest is 0.03% per day, ${basis}.`;
      expect(settled(`The annual interest rate is ${right}.`, passage), basis).toBe(true);
      expect(settled(`The annual interest rate is ${wrongly}.`, passage), basis).toBe(false);
    }
    expect(settled("年利率为 10.95%。", "日利率为0.03%，一年按360天计算。")).toBe(false);
    expect(settled("年利率为 10.8%。", "日利率为0.03%，一年按360天计算。")).toBe(true);
    for (const rate of ["10.8%", "10.95%"]) expect(settled(`The annual interest rate is ${rate}.`, "Interest is 0.03% per day, payable within 90 days.")).toBe(true);
  });

  it("a sum for each day is no sum for all of them", () => {
    expect(settled("For example, interest on $1,000,000 for 10 days is $3,000 per day.", daily)).toBe(false);
    expect(settled("For example, interest on $1,000,000 is $300 per day.", daily)).toBe(true);
    expect(settled("For example, at 0.03% per day, interest on $1,000,000 for 10 days is $3,000.", daily)).toBe(true);
    const zh = "每逾期一日按逾期金额的万分之三支付违约金。";
    expect(settled("例如逾期 100 万元，每天的违约金是 300 元。", zh)).toBe(true);
    expect(settled("例如逾期 100 万元，10 天里每天的违约金是 3,000 元。", zh)).toBe(false);
    expect(settled("For example, interest on $1,000,000 for 10 business days is $3,000.", daily)).toBe(false);
  });

  it("a rate is told from one as high", () => {
    const rates = "Late payment attracts interest of 1% per day. The deposit earns interest of 1% per month.";
    open("The deposit earns 365% annually.", rates);
    expect(settled("The deposit earns 12% annually.", "The deposit earns interest of 1% per month.")).toBe(true);
  });

  it("a month is worked out from a month", () => {
    const passage = "The warranty runs for 18 months from January 2025.";
    expect(settled("The warranty ends in July 2026.", passage)).toBe(true);
    expect(wrong("The warranty ends in October 2026.", passage)).not.toEqual([]);
  });

  it("a span is between two of the dates there are", () => {
    expect(settled("The study lasted three years.", "The study ran from March 2018 to March 2021.")).toBe(true);
    expect(settled("租期为三年。", "租赁期自2024年1月1日起至2026年12月31日止。")).toBe(true);
    expect(settled("租期为五年。", "租赁期自2024年1月1日起至2026年12月31日止。")).toBe(false);
  });

  it("a sum set out in the claim is held to its figures", () => {
    const passage = "Signed on 1 June 2025 and delivered on 1 August 2025. Notice is 30 days, or 45 days for tenants.";
    expect(settled("1 June 2025 plus 30 days is 1 July 2025.", passage)).toBe(true);
    expect(wrong("1 June 2025 plus 30 days is 9 July 2025.", passage)).toEqual(["9 July 2025"]);
  });
});
