import { describe, expect, it } from "vitest";
import { locateQuote } from "./quote-locate";

const run = (text: string, y: number, x = 72) => ({ text, rect: { x, y, width: text.length * 5, height: 10 } });
describe("elided quote with a short tail", () => {
  it("is found (or at worst uncheckable), never 'absent'", () => {
    const items = [
      run("Payment is due upon receipt of a valid invoice,", 700),
      run("and in any event no later than net 30 days.", 688),
    ] as never;
    const out = locateQuote(items, "Payment is due … net 30");
    expect(out.status).not.toBe("absent");
  });
});
describe("CJK elided quote", () => {
  it("每逾期一日…万分之三 is found", () => {
    const items = [run("买方逾期付款的，每逾期一日，应按逾期金额的万分之三支付违约金。", 700)] as never;
    const out = locateQuote(items, "每逾期一日…万分之三");
    expect(out.status).toBe("located");
  });
});
