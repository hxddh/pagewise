import { describe, expect, it } from "vitest";
import { evaluateClaimAgainstPassage } from "./citation-check";
import { everydayOpposite } from "./claim-opposites";

const check = (claim: string, passage: string) => evaluateClaimAgainstPassage(claim, passage, passage);

const PAPER = "The filter lowers tail latency and raises throughput. On KV it outperforms TinyLFU; on MIX it is slightly worse than TinyLFU. The median cost is 5 units, and memory use is unchanged.";
const PRICE = "The price includes delivery and installation but excludes training. In case of conflict, the Schedule prevails over these Terms.";
const ZH = "合同价格不因汇率变化而调整。补充协议与本合同不一致的，以补充协议为准。年度开机率应不低于95%，延迟为 1.8 毫秒。新调度器降低了尾延迟，提高了吞吐量。";

describe("everyday opposites of the same thing (56.0)", () => {
  it.each([
    ["The filter raises tail latency.", PAPER],
    ["The filter reduces throughput.", PAPER],
    ["On MIX it is better than TinyLFU.", PAPER],
    ["The mean cost is 5 units.", PAPER],
    ["Memory use increased.", PAPER],
    ["The filter lowers latency.", "The filter raises latency."],
    ["Costs were reduced.", "Costs were raised."],
    ["The fee was cut.", "The fee was increased."],
    ["Results improved.", "Results worsened."],
    ["Sieve-A is better than ARC on MIX.", "On MIX, Sieve-A is worse than ARC."],
    ["TinyLFU outperforms Sieve-A on KV.", "On KV, Sieve-A outperforms TinyLFU."],
    ["The filter raises the miss ratio by 7.4%.", "The filter lowers the miss ratio by 7.4%."],
    ["The price excludes delivery.", PRICE],
    ["The price includes training.", PRICE],
    ["Training is included in the price.", PRICE],
    ["The monthly fee includes support.", "The monthly fee includes hosting. It excludes support."],
    ["The monthly fee includes support.", "The setup fee includes training, while the monthly fee covers hosting and excludes support."],
    ["月费包含技术支持。", "月费包含托管，但不包含技术支持。"],
    ["If they conflict, these Terms prevail over the Schedule.", PRICE],
    ["The delay is 40 ms.", "The delay is 40 ns."],
    ["The delay is 0.1 ns.", "The delay is 1 ns."],
    ["The gap is 0.2 nm.", "The gap is 0.9 nm."],
    ["The median latency is 5 ms.", "The average latency is 5 ms."],
    ["中位延迟为5毫秒。", "平均延迟为5毫秒。"],
    ["响应时间的平均值降至2.1毫秒。", "响应时间的中位数由3.2毫秒降至2.1毫秒。"],
    ["The average fell to 5 ms.", "The median latency fell from 9 ms to 5 ms."],
    ["季度考核占60%。", "每季考核占40%。年度考核占60%。"],
    ["The delay is over 40 ns.", "The delay is under 40 ns."],
    ["The deviation was at least 0.3 points.", "The deviation never exceeded 0.3 points."],
    ["Every configuration is run three times.", "Every configuration is run five times with new seeds."],
    ["价格不含培训费。", "价格包含培训费。"],
    ["补充协议与合同冲突时，以本合同为准。", ZH],
    ["合同价格可随汇率变化而调整。", ZH],
    ["月度开机率应不低于95%。", ZH],
    ["延迟为 1.8 微秒。", ZH],
    ["新调度器提高了尾延迟。", ZH],
    ["吞吐量明显下降。", "吞吐量没有受到影响。"],
    ["TinyLFU's median was 5.", "TinyLFU's mean was 5."],
    ["只有甲方可以解除合同。", "任何一方均有权以书面通知解除本合同。"],
    ["The warranty lasts 36 months from delivery.", "质保期为最终验收合格之日起三十六个月。"],
  ])("%s", (claim, passage) => expect(check(claim, passage)).not.toEqual([]));

  it.each([
    ["The filter raises throughput and lowers tail latency.", PAPER],
    ["Throughput goes up while latency goes down.", PAPER],
    ["The filter improves tail latency.", PAPER],
    ["TinyLFU is better than the filter on MIX.", "On MIX, the filter is worse than TinyLFU."],
    ["It beats TinyLFU on KV.", PAPER],
    ["Delivery is included; training is not.", PRICE],
    ["Training is not included in the price.", PRICE],
    ["The Schedule takes precedence over these Terms.", PRICE],
    ["The hit ratio rises.", "The filter lowers the miss ratio."],
    ["Error rates improved.", "Error rates fell after the update."],
    ["Revenue rose in 2024.", "Revenue fell to $10 million in 2023. In 2024 it reached $15 million."],
    ["Revenue rose, then fell.", "Revenue rose in the first half and fell in the second."],
    ["Lower temperatures shorten battery life.", "Battery life falls as the temperature is lowered."],
    ["Raising the limit reduces errors.", "Errors fall when the limit is raised."],
    ["Uptime is no less than 99.95%.", "Uptime of at least 99.95% is guaranteed."],
    ["Orders over $50 ship free.", "Orders under $50 pay a $5 shipping fee."],
    ["Results are the average of the median scores.", "We report the median score per task and then the mean over tasks."],
    ["The average fell by about 7%.", "The average fell by 7.4%."],
    ["约下降 7%。", "下降 7.4%。"],
    ["It takes about 2 years.", "It takes 26 months."],
    ["补充协议优先于本合同。", ZH],
    ["以补充协议为准，本合同让位。", ZH],
    ["尾延迟降低，吞吐量提高。", ZH],
    ["汇率变化时价格不调整。", ZH],
    ["The latency is 1.8 ms.", ZH],
    ["Users must be at least 12 to use the product.", "Children under 12 must not use the product."],
    ["Bids must be under $3.4 million.", "Bids over $3.4 million are rejected."],
    ["The analysis covers 461 patients.", "The analysis included 461 patients, excluding patients with diabetes."],
    ["Rural areas had higher unemployment.", "Rural areas had lower incomes than urban areas, and unemployment there was 8% against 5%."],
    ["Costs in the southern region rose.", "Costs in the northern region fell, while the southern region saw them climb."],
    ["Only the Company may terminate immediately for Cause.", "Either party may terminate for convenience. The Company may terminate immediately for Cause."],
    ["Women were more likely than men to exercise.", "Men were less likely than women to exercise."],
    ["The term is three years from signing.", "本合同自生效之日起三年内有效。"],
    ["The drug is taken once daily by adults.", "Adults take one tablet daily; children take half a tablet twice daily."],
    ["销售费用增加。", "销售费用同比增加，管理费用减少。"],
    ["第三季度收入增长。", "年度收入增长，第三季度收入亦增长。"],
    ["The run was repeated twice as often.", "The run was repeated five times."],
    ["The monthly fee includes support.", "Support comes with the monthly fee. The setup fee excludes support."],
    ["The monthly fee excludes support.", "The setup fee includes support, while the monthly fee is for hosting alone."],
    ["The median latency is 5 ms.", "The 50th percentile latency is 5 ms. The average cost is 5 dollars."],
    ["The median latency is 5 ms.", "The 50th percentile latency is 5 ms. The average pause is 5 ms."],
    ["中位延迟为5毫秒。", "延迟的第50百分位为5毫秒。平均成本为5元。"],
    ["The monthly fee is higher than the yearly charge.", "The monthly fee exceeds the yearly charge. The setup fee is lower than the exit charge."],
    ["季度考核占40%。", "每季考核占40%。年度考核占60%。"],
    ["Support is included in the monthly fee.", "The monthly fee is due on the first, and the setup fee excludes support."],
  ])("not: %s", (claim, passage) => expect(check(claim, passage)).toEqual([]));

  it.each([
    ["Latency improved in 2024.", "Latency was unchanged in 2023. Latency got better in 2024."],
    ["Latency improved in 2024.", "Latency was unchanged in 2023. In 2024 latency went from 9 ms to 5 ms."],
    ["Latency improved in Asia.", "Latency was unchanged in Europe. In Asia latency went from 9 ms to 5 ms."],
    ["2024年延迟下降。", "2023年延迟保持不变。2024年延迟由9毫秒变为5毫秒。"],
    ["亚洲地区延迟下降。", "欧洲地区延迟保持不变。亚洲地区延迟由9毫秒变为5毫秒。"],
    ["The audit ran twice in 2024.", "The audit ran three times in 2023. In 2024 there were two runs of the audit."],
    ["The audit ran twice in Asia.", "The audit ran three times in Europe. In Asia there were two runs of the audit."],
    ["In 2024 the median latency was 5 ms.", "The average latency was 5 ms in 2023. The 50th percentile was 5 ms in 2024."],
    ["The median latency in Asia was 5 ms.", "The average latency was 5 ms in Europe. The 50th percentile in Asia was 5 ms."],
    ["In 2024 the fee includes support.", "In 2023 the fee excluded support. From 2024 support comes with the fee."],
    ["In 2024 the fee includes support.", "The fee excludes support in 2023. From 2024 support comes with the fee."],
    ["In Asia the fee includes support.", "In Europe the fee excludes support. In Asia support comes with the fee."],
    ["In 2024 Alpha was faster than Beta.", "In 2023 Alpha was slower than Beta. In 2024 Alpha took less time than Beta."],
    ["In Asia Alpha is faster than Beta.", "In Europe Alpha is slower than Beta. In Asia Alpha takes less time than Beta."],
    ["In 2024 delays were at least 5 days.", "In 2023 delays were at most 5 days. In 2024 no delay was shorter than five days."],
    ["In Asia delays were at least 5 days.", "In Europe delays were at most 5 days. In Asia every delay took five days or more."],
    ["Revenue in Asia increased in 2024.", "Revenue in Asia fell in 2023. Revenue in Asia was up in 2024."],
    ["In 2024 the Schedule prevails over the Order.", "In 2023 the Order prevails over the Schedule. From 2024 the Schedule comes first."],
    ["只有甲方可以在2024年解除合同。", "任何一方可以在2023年解除合同。2024年仅甲方有解除权。"],
    ["在亚洲，只有甲方可以解除合同。", "在欧洲，任何一方可以解除合同。在亚洲，解除权仅属甲方。"],
    ["No delay exceeded 5 days.", "Delays were at most 5 days."],
  ])("another year or place is not this one: %s", (claim, passage) => expect(everydayOpposite(claim, passage)).toBeNull());

  it.each([
    ["Latency improved in 2024.", "In 2024 latency was unchanged."],
    ["Latency improved.", "Latency was unchanged in 2024."],
    ["The audit ran twice in 2024.", "The audit ran three times in 2024."],
    ["In 2024 the fee includes support.", "In 2024 the fee excludes support."],
    ["The median latency was 5 ms in 2024.", "The average latency was 5 ms in 2024."],
    ["In Asia Alpha is faster than Beta.", "In Asia Alpha is slower than Beta."],
    ["Delays were at most 5 days.", "No delay was shorter than 5 days."],
    ["Latency improved in 2024.", "Latency got better in 2023, but latency was unchanged in 2024."],
  ])("the same year and place: %s", (claim, passage) => expect(everydayOpposite(claim, passage)).not.toBeNull());

  it.each([
    ["The contract price is higher than the service price.", "The contract price exceeds the service price. The contract cost is lower than the service cost."],
    ["服务费可随汇率变化而调整。", "合同价格不因汇率变化而调整。服务费可随汇率变化而调整。"],
    ["服务费可随汇率变化而调整。", "合同价格不因汇率变化而调整。"],
    ["The premium plan includes phone support.", "Phone support comes with the premium plan. The plan excludes phone support on trial."],
    ["The upload latency rose.", "The upload latency went from 5 to 9 ms. The latency fell for uploads that were cached."],
    ["The audit of payments runs twice a year.", "The audit of payments has two runs a year. The audit runs three times a year for payments abroad."],
  ])("the sentence it was taken from comes first: %s", (claim, passage) => expect(everydayOpposite(claim, passage)).toBeNull());

  it.each([
    ["Alpha is faster than Beta with caching enabled.", "With caching enabled, Alpha takes 1 ms and Beta takes 2 ms, but if caching is disabled, Alpha is slower than Beta."],
    ["Alpha is faster than Beta with caching enabled.", "Alpha is slower than Beta, but faster if caching is enabled."],
    ["Alpha is faster than Beta with caching enabled.", "Alpha is slower than Beta when caching is disabled, while with caching enabled it takes half as long."],
    ["Latency improved under heavy load.", "Under heavy load latency went from 9 to 5 ms, but latency was unchanged when idle."],
    ["The fee includes support during the trial.", "During the trial support comes with the fee, but the fee excludes support once the trial ends."],
    ["缓存开启时，甲方案优于乙方案。", "缓存开启时甲方案得分更高，但缓存关闭时甲方案不如乙方案。"],
    ["The median latency is 5 ms under load.", "Under load the 50th percentile latency is 5 ms, but when idle the average latency is 5 ms."],
    ["The audit runs twice when sales are high.", "When sales are high there are two runs of the audit, but when sales are low the audit runs three times."],
  ])("another condition is not this one: %s", (claim, passage) => expect(everydayOpposite(claim, passage)).toBeNull());

  it.each([
    ["Alpha is faster than Beta with caching enabled.", "With caching enabled, Alpha is slower than Beta, but if caching is disabled, Alpha takes half as long."],
    ["Latency improved under heavy load.", "When idle latency got better, but under heavy load latency was unchanged."],
  ])("the same condition: %s", (claim, passage) => expect(everydayOpposite(claim, passage)).not.toBeNull());

  it.each([
    ["The monthly fee includes support.", "Support comes with the monthly fee, but the monthly fee excludes support if it is unpaid."],
    ["The monthly fee includes support.", "Support comes with the monthly fee. If it is unpaid, the monthly fee excludes support."],
    ["Alpha is faster than Beta.", "Alpha beats Beta on speed, but Alpha is slower than Beta when caching is off."],
    ["月费包含技术支持。", "技术支持随月费提供，但逾期未付时月费不包含技术支持。"],
    ["The monthly fee includes support.", "The monthly fee does not exclude support."],
    ["The monthly fee includes support.", "The monthly fee never excludes support."],
    ["The monthly fee includes support.", "Nothing in the monthly fee excludes support."],
    ["The monthly fee includes support.", "The monthly fee may not exclude support."],
    ["The monthly fee includes support.", "The monthly fee doesn't exclude support."],
    ["The monthly fee includes support.", "The monthly fee is no longer excluding support."],
    ["The monthly fee excludes support.", "The monthly fee no longer includes support."],
    ["The monthly fee excludes support.", "The monthly fee never includes support."],
    ["The monthly fee excludes support.", "The monthly fee doesn't include support."],
    ["The monthly fee excludes support.", "The monthly fee cannot include support."],
    ["月费包含技术支持。", "月费并非不包含技术支持。"],
    ["月费不包含技术支持。", "月费并不包含技术支持。"],
    ["月费不包含技术支持。", "月费未包含技术支持。"],
    ["月费不包含技术支持。", "月费没有包含技术支持。"],
    ["The median latency is 5 ms.", "The average latency is not 5 ms."],
    ["中位延迟为5毫秒。", "平均延迟并非5毫秒。"],
    ["The Schedule prevails over the Order.", "The Order does not prevail over the Schedule."],
    ["The Schedule prevails over the Order.", "In no case shall the Order prevail over the Schedule."],
    ["附件优先，以附件为准。", "附件与订单不一致的，不以订单为准。"],
    ["The audit runs twice a year.", "The audit does not run three times a year."],
    ["Latency improved.", "Latency was not unchanged."],
    ["Latency improved.", "Latency did not remain unchanged."],
    ["延迟下降。", "延迟并非保持不变。"],
    ["服务费可随汇率变化而调整。", "服务费并非不因汇率变化而调整。"],
    ["月度开机率为95%。", "并非按年度开机率95%考核。"],
    ["The delay is at least 5 days.", "It is not the case that the delay is at most 5 days."],
  ])("a denied opposite is none, nor one that holds only at times: %s / %s", (claim, passage) => expect(everydayOpposite(claim, passage)).toBeNull());

  it.each([
    ["Alpha is faster than Beta.", "Alpha is slower than Beta when caching is off."],
    ["The monthly fee includes support.", "The monthly fee excludes support. If it is prepaid, support comes with the monthly fee."],
    ["The monthly fee includes support.", "The monthly fee does not include support."],
    ["The monthly fee includes support.", "The monthly fee excludes support, not hosting."],
    ["The monthly fee excludes support.", "The monthly fee includes support, not hosting."],
    ["The monthly fee includes support.", "The monthly fee is not cheap and excludes support."],
    ["月费不包含技术支持。", "月费不高，包含技术支持。"],
  ])("a denial of something else changes nothing: %s / %s", (claim, passage) => expect(everydayOpposite(claim, passage)).not.toBeNull());

  it("still reads the price that does not move", () => {
    expect(everydayOpposite("合同价格可随汇率变化而调整。", "合同价格不因汇率变化而调整。服务费可随汇率变化而调整。")).not.toBeNull();
  });

  it("does not take the installation fee for the monthly fee", () => {
    expect(everydayOpposite("月费包含技术支持。", "技术支持随月费提供。安装费不包含技术支持。")).toBeNull();
    expect(everydayOpposite("月费不包含技术支持。", "安装费包含技术支持，月费仅用于托管。")).toBeNull();
  });

  it("does not take a hedge for a licence", () => {
    expect(check("The average fell by about 9%.", "The average fell by 7.4%.")).not.toEqual([]);
    expect(check("It takes about 3 years.", "It takes 26 months.")).not.toEqual([]);
    expect(check("The average fell by 7%.", "The average fell by 7.4%.")).not.toEqual([]);
  });
});
