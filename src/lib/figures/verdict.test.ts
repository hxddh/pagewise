import { describe, expect, it } from "vitest";
import { judgeFigures } from "../quantities";
import { withClaim } from "../citation-check";
import type { CitationCheck } from "../citation-check-store";

const read = (claim: string, passage: string) => {
  const v = judgeFigures(claim, passage);
  return [v.contradicted.map((q) => q.text), v.unsettled.map((q) => q.text)];
};

/** v48: a figure is stated, contradicted, or left open. */
describe("the three outcomes of a figure", () => {
  const survey = "调查共发放问卷1,500份，回收有效问卷1,380份，有效回收率为92.0%。";

  it("says nothing of one the passage states", () => {
    expect(read("共回收1,380份有效问卷。", survey)).toEqual([[], []]);
  });
  it("leaves open one that a step of arithmetic yields", () => {
    expect(read("有120份没有形成有效答卷。", survey)).toEqual([[], ["120"]]);
  });
  it("reports one that nothing yields", () => {
    expect(read("共回收1,830份有效问卷。", survey)).toEqual([["1,830"], []]);
  });
  it("does not take arithmetic for support where many figures yield almost anything", () => {
    const table = Array.from({ length: 12 }, (_, i) => `Item ${i} | ${(i + 1) * 137} | ${(i + 3) * 211}`).join("\n");
    expect(read("Item 5 has 47 more.", table)[0]).toEqual(["47"]);
  });

  it("keeps the citation located and names the open figure", () => {
    const check: CitationCheck = { status: "located", page: 1, rects: [], passage: survey };
    expect(withClaim(check, "有120份没有形成有效答卷。")).toMatchObject({ status: "located", unsettled: ["120"] });
    expect(withClaim(check, "共回收1,380份有效问卷。")).toBe(check);
    expect(withClaim(check, "共回收1,830份有效问卷。")).toMatchObject({ status: "mismatch", unstated: ["1,830"] });
  });
});
