import { describe, expect, it } from "vitest";
import { claimReasons } from "./citation-check";
import { standsInPassage, statementsOf } from "./claim-scope";

const said = (claim: string, passage: string, quote: string | null = passage) => {
  const { hard, wording } = claimReasons(claim, passage, quote);
  return [...hard, ...wording];
};

describe("a passage that says one thing of one subject and the opposite of another (57.0)", () => {
  it.each([
    ["定金在开工前可退。", "定金在开工前可退，开工后不予退还。"],
    ["普通股股东享有表决权。", "普通股股东享有表决权，优先股股东不享有表决权。"],
    ["Tenants may keep cats.", "Tenants may keep cats but may not keep dogs."],
    ["运输费用由卖方承担。", "运输费用由卖方承担，保险费用由买方承担。"],
    ["月费包含技术支持。", "月费包含技术支持，安装费不包含技术支持。"],
    // In other words than the passage's.
    ["Cats are allowed.", "Tenants may keep cats but may not keep dogs."],
    ["Guests can smoke on the balcony.", "Smoking is permitted on the balcony; smoking is prohibited in the rooms."],
    ["顾客可以携带饮料入场。", "顾客可以携带瓶装饮料入场，但不得携带酒精饮料。"],
    ["被许可方有权修改文档。", "被许可方可以修改文档，但不得修改源代码。"],
    // In another language: which half it restates cannot be told.
    ["租户可以养猫。", "Tenants may keep cats but may not keep dogs."],
    ["The deposit is refundable before work starts.", "定金在开工前可退，开工后不予退还。"],
  ])("does not mark %s", (claim, passage) => {
    expect(said(claim, passage)).toEqual([]);
  });

  it.each([
    ["开工后定金可退。", "定金在开工前可退，开工后不予退还。"],
    ["优先股股东享有表决权。", "普通股股东享有表决权，优先股股东不享有表决权。"],
    ["Tenants may keep dogs.", "Tenants may keep cats but may not keep dogs."],
    ["Late fees are refundable.", "Booking fees are refundable; late fees are non-refundable."],
    ["买方负责装货。", "卖方负责装货，买方负责卸货。"],
    ["乙方可以转租。", "乙方可以装修房屋，不得转租。"],
    ["监事可以远程参加会议。", "董事可以通过视频方式参加会议，监事不得以远程方式参加会议。"],
  ])("still marks %s, with the subject exchanged", (claim, passage) => {
    expect(said(claim, passage, null).length).toBeGreaterThan(0);
  });
});

describe("a claim that is a run of its passage", () => {
  it("is not marked for a sentence beside it, whatever its spaces and width", () => {
    expect(said("定金 可退", "定金可退；乙方不得转让本合同。")).toEqual([]);
    expect(standsInPassage("Tenants may keep cats", "TENANTS may keep\ncats, but no dogs.")).toBe(true);
  });

  it.each([
    ["定金可退", "定金可退的情形不存在。"],
    ["定金可退", "乙方不得主张定金可退。"],
    ["买方可以取消订单", "本合同并未约定买方可以取消订单。"],
    ["甲方可以解除合同", "甲方可以解除合同的约定不适用。"],
    ["定金可退", "除非甲方书面同意，定金可退一说无效。"],
    ["乙方可以转租", "如甲方书面同意，乙方可以转租。"],
    ["许可方可以转让本协议", "被许可方可以转让本协议。"],
    ["不得转让本合同", "未经甲方同意，不得转让本合同。"],
    ["The deposit is refundable", "It is not the case that the deposit is refundable."],
    ["The deposit is refundable", "The deposit is refundable only if notice is given."],
    ["Employees may work from home", "Employees may work from home, unless a manager objects."],
    ["The Buyer may cancel the order", "No clause states that the Buyer may cancel the order."],
    ["assign this Agreement", "The Tenant shall not: (a) sublet the flat; (b) assign this Agreement."],
    ["The licence is transferable", "The licence is transferable, which is no longer the case."],
    ["refundable deposits", "Non-refundable deposits are kept."],
  ])("is not taken as said where it is denied or conditional: %s", (claim, passage) => {
    expect(standsInPassage(claim, passage)).toBe(false);
  });

  it("is taken as said where the claim carries the condition, or the denial is of something else", () => {
    expect(standsInPassage("The deposit is refundable only if notice is given", "The deposit is refundable only if notice is given.")).toBe(true);
    expect(standsInPassage("Visitors may enter", "Visitors may enter without a ticket.")).toBe(true);
    expect(standsInPassage("租期不少于五年", "租期不少于五年，年租金不超过120万元。")).toBe(true);
  });

  it("keeps the marks of a claim cut out of its denial", () => {
    expect(said("定金可退。", "乙方不得主张定金可退。").length).toBeGreaterThan(0);
    expect(said("The deposit is refundable.", "The deposit is refundable only if notice is given; it is otherwise non-refundable.").length).toBeGreaterThan(0);
    expect(said("The Customer may assign the contract.", "The Supplier shall not agree that the Customer may assign the contract.").length).toBeGreaterThan(0);
  });

  it("leaves the figures to their own rules", () => {
    expect(claimReasons("The fee is $500.", "The fee is $350, and late fees are non-refundable.", null).hard).toEqual(["$500"]);
  });
});

it("a list stays with the denial that governs it", () => {
  const text = "The Supplier shall not assign, transfer or pledge the rights, and the Customer may assign them.";
  expect(statementsOf(text).map((s) => text.slice(s.start, s.end).trim().replace(/,$/, ""))).toEqual([
    "The Supplier shall not assign, transfer or pledge the rights",
    "the Customer may assign them",
  ]);
});

describe("a figure rounded from one worked out (57.0)", () => {
  const passage = "The survey was sent to 12,480 households, and 80% of them replied.";
  it("is right when the claim says about", () => {
    expect(said("About 10,000 households replied.", passage)).toEqual([]);
    expect(said("Roughly 10,000 households replied.", passage)).toEqual([]);
    expect(said("约一万户家庭回复了调查。", "调查发放给12,480户家庭，其中80%作了回复。")).toEqual([]);
    expect(said("大约10,000户家庭回复了调查。", "调查发放给12,480户家庭，其中80%作了回复。")).toEqual([]);
  });
  it("is wrong when it is not near", () => {
    expect(said("About 9,000 households replied.", passage)).toEqual(["9,000"]);
    expect(said("About 20,000 households replied.", passage)).toEqual(["20,000"]);
    expect(said("10,000 households replied.", passage)).toEqual(["10,000"]);
  });
});
