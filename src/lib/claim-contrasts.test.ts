import { describe, expect, it } from "vitest";
import { evaluateClaimAgainstPassage } from "./citation-check";

const check = (claim: string, passage: string) => evaluateClaimAgainstPassage(claim, passage, passage);

const RISK = "设备的所有权自甲方签收之日起转移至甲方；设备毁损、灭失的风险自最终验收合格之日起转移至甲方。";
const RENT = "The Tenant shall pay the Rent quarterly in advance. The Landlord shall insure the Building.";
const RFC = "A server is free to log each request separately. A client SHOULD NOT automatically retry a failed automatic retry.";
const PENALTY = "甲方逾期付款的，每逾期一日按逾期金额的万分之三支付违约金，但逾期违约金累计不超过逾期金额的百分之五。";
const COVER = "质保期内因设备本身质量问题发生的故障，乙方负责免费维修或更换零部件，包括球管、平板探测器等核心部件。";
const ACCEPT = "甲方应在安装调试完成后五个工作日内组织最终验收。乙方应派员到场。";
const COSTS = "Revenue rose 12% to $48.2 million in 2023, while operating costs fell from $30.1 million to $27.9 million.";
const VISITS = "Visitor numbers were 18% below the earlier level. Replace the seal at 8,000 hours or two years, whichever comes first.";

describe("a claim that says the opposite in other words (54.0)", () => {
  it.each([
    ["风险自签收之日起转移至甲方", RISK],
    ["The rent is due quarterly in arrears.", RENT],
    ["The rent is due monthly in advance.", RENT],
    ["The Tenant shall insure the Building.", RENT],
    ["A server must not log each request separately.", RFC],
    ["Clients must never retry a failed automatic retry.", RFC],
    ["逾期违约金没有上限", PENALTY],
    ["球管不在免费更换范围内", COVER],
    ["验收由乙方组织", ACCEPT],
    ["Operating costs were $30.1 million in 2023.", COSTS],
    ["Visitor numbers were 18% above the earlier level.", VISITS],
    ["Replace the seal at 8,000 hours or two years, whichever comes later.", VISITS],
    ["The committee approved the proposal.", "The committee rejected the proposal after a lengthy debate."],
    ["董事会批准了该议案。", "董事会否决了该议案。"],
    ["本项目接受联合体投标", "本项目不接受联合体投标。开标时间另行通知。"],
    ["客户集中度逐年上升", "报告期内，客户集中度逐年下降。"],
  ])("%s", (claim, passage) => expect(check(claim, passage)).not.toEqual([]));

  it.each([
    ["所有权在签收时转移，风险在验收合格后才转移", RISK],
    ["Rent is payable four times a year, up front.", RENT],
    ["The building is insured by the landlord.", RENT],
    ["Clients should not retry a failed automatic retry.", RFC],
    ["A server may log requests separately.", RFC],
    ["逾期违约金最高为逾期金额的5%", PENALTY],
    ["球管属于免费更换的范围", COVER],
    ["The proposal was rejected.", "The committee rejected the proposal. An approved budget is attached."],
    ["The committee did not approve the proposal.", "The committee rejected the proposal."],
    ["议案未获批准。", "董事会否决了该议案。"],
    ["甲方负责组织验收，乙方派人到场", ACCEPT],
    ["Operating costs fell to $27.9 million in 2023.", COSTS],
    ["Operating costs had been $30.1 million before 2023.", COSTS],
    ["Reverse engineering the software is prohibited.", "The Licensee shall not reverse engineer the Software."],
    ["The insurer pays within 30 days.", "The Insured shall submit proof of loss, and the Insurer shall pay within 30 days."],
    ["The clause does not limit liability for fraud.", "Nothing in this Agreement limits liability for fraud."],
    ["验收后付尾款。", "最终验收合格后，甲方支付剩余30%。预付款在签约后支付。"],
    ["The highest score was in Asia.", "Asia scored 82, the lowest was Africa with 41."],
    ["The price does not include taxes.", "The price includes delivery."],
    ["Capex is not expected to exceed $500 million in 2025.", "Capital expenditures are expected to be between $450 million and $500 million in 2025."],
  ])("not: %s", (claim, passage) => expect(check(claim, passage)).toEqual([]));
});
