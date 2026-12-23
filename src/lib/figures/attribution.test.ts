import { describe, expect, it } from "vitest";
import { misattributed } from "./attribution";
import { statedIn } from "./compare";

const of = (claim: string, passage: string) => misattributed(claim, passage, statedIn).length > 0;

describe("a stated figure, said of something else (49.0)", () => {
  it("is reported when the claim names what another figure belongs to", () => {
    const water = "水库总库容为12.5亿立方米，电站装机容量为600兆瓦，多年平均发电量为21.3亿立方米。";
    expect(of("水库总库容达21.3亿立方米。", water)).toBe(true);
    expect(of("水库总库容达12.5亿立方米。", water)).toBe(false);
  });

  it("is left alone where the passage names the thing only earlier", () => {
    expect(of("Revenue in 2024 was $15 million.", "Revenue fell to $10 million in 2023. In 2024 it reached $15 million.")).toBe(false);
    expect(of("前五大客户的销售占比逐年走低，最后一年为48.3%。", "前五大客户销售收入占比分别为61.2%、55.8%和48.3%，客户集中度逐年下降。")).toBe(false);
  });

  it("takes another's name only from beside the figure (Codex on #261)", () => {
    const p = "The adult control group had a 12% response. The pediatric treatment group had a 20% response. The adult control group was followed for 6 months.";
    expect(of("Children achieved a 20% response, with the adult control group followed for 6 months.", p)).toBe(false);
    expect(of("The adult control group had a 20% response.", p)).toBe(true);
  });

  it("is left alone in a comparison and across languages", () => {
    const p = "观察组总有效率为91.4%，高于对照组的78.5%。";
    expect(of("疗效优于对照组，达到91.4%。", p)).toBe(false);
    expect(of("The control group reached 91.4%.", p)).toBe(false);
  });

  it("is left alone where either figure is a bound, an estimate or denied (Codex on #261)", () => {
    const p = "The adult control group had a 20% response. The pediatric treatment group had a 12% response.";
    expect(of("The adult control group had a 12% response.", p)).toBe(true);
    for (const bound of ["at least a", "more than a", "a ≥", "no less than a", "not a", "about a"])
      expect(of(`The adult control group had ${bound} 12% response.`, p)).toBe(false);
    expect(of("The adult control group had a 12% response.", "The adult control group had at least a 10% response. The pediatric treatment group had a 12% response.")).toBe(false);
    expect(of("成人对照组有效率至少为12%。", "成人对照组有效率为20%。儿童治疗组有效率为12%。")).toBe(false);
    expect(of("成人对照组有效率为12%。", "成人对照组有效率为20%。儿童治疗组有效率为12%。")).toBe(true);
  });

  it("is left alone where one thing is measured twice (Codex on #261)", () => {
    const claim = "The adult control group had a 20% response following therapy.";
    for (const again of [". Its response reached 20% after treatment.", " and a 20% response after treatment.", ", then a 20% response at week 12 of therapy.", ". This group later had a 20% response with treatment."])
      expect(of(claim, `The adult control group had a 12% response initially${again}`)).toBe(false);
    expect(of("成人对照组有效率升至20%。", "成人对照组有效率起初为12%，治疗后为20%。")).toBe(false);
    expect(of("成人对照组有效率为20%。", "成人对照组有效率为12%。该组治疗结束时有效率为20%。")).toBe(false);
    expect(of(claim, "The adult control group had a 12% response. The pediatric treatment group had a 20% response.")).toBe(true);
  });

  it("is left alone where the thing is taken up again by its noun", () => {
    expect(of("Acme's cloud division earned $30 million.", "Acme's cloud division earned $20 million in Europe. Asian sales of the division earned $30 million.")).toBe(false);
    expect(of("Net revenue of the retail segment was $5 million.", "The retail segment's gross revenue was $8 million. Net of returns, segment sales were $5 million.")).toBe(false);
  });
});
