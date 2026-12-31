import { describe, expect, it } from "vitest";
import { evaluateClaimAgainstPassage } from "../citation-check";

const marked = (claim: string, passage: string) => evaluateClaimAgainstPassage(claim, passage, passage).length > 0;

/** Passage, what follows from it, and what does not. */
const SUMS: ReadonlyArray<readonly [string, readonly string[], readonly string[]]> = [
  ["The annual rent is £24,000 and increases by 5% on 1 January 2026.", ["From 2026 the rent is £25,200 a year.", "The rent goes up to £25,200."], ["The rent goes up to £26,400."]],
  ["The price is $800. Members receive a 15% discount.", ["Members pay $680."], ["Members pay $620."]],
  ["The fee is €1,200, exclusive of 20% VAT.", ["Including VAT the fee is €1,440."], ["Including VAT the fee is €1,340."]],
  ["The deposit is 25% of the price of $60,000; the balance is due on completion.", ["The balance is $45,000.", "The buyer pays $45,000 on completion."], ["The balance is $43,000."]],
  ["合同总价为200万元，增值税税率为13%，价款不含税。", ["含税总价为226万元。"], ["含税总价为200万元。", "含税总价为262万元。"]],
  ["月租金8,000元，自第二年起上浮10%。", ["第二年月租金为8,800元。"], ["第二年月租金为8,600元。"]],
  ["货款总额50万元，甲方先付40%，余款验收后支付。", ["验收后还需支付30万元。", "余款占60%。"], ["验收后还需支付35万元。"]],
  ["月租金8,000元，押二付一。", ["签约时需支付24,000元。", "押金为16,000元。"], ["押金为18,000元。"]],
  ["月租金8,000元，租期一年。", ["三个月租金共24,000元。"], ["三个月租金共26,000元。"]],
  ["The monthly rent is $2,000 and the lease runs for one year.", ["Six months' rent is $12,000."], ["Six months' rent is $13,000."]],
  ["原价1,200元，现八折优惠。", ["现价960元。"], ["现价930元。"]],
  ["原价1,200元，现八五折优惠。", ["现价1,020元。"], ["现价1,040元。"]],
  ["截至年末共有门店2,318家，全年新开214家，关闭63家。", ["年初门店有2,167家。"], []],
];

describe("sums with a percentage or a count (59.0)", () => {
  it.each(SUMS)("%s", (passage, right, wrong) => {
    for (const claim of right) expect(marked(claim, passage), claim).toBe(false);
    for (const claim of wrong) expect(marked(claim, passage), claim).toBe(true);
  });
});
