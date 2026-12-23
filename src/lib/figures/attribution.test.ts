import { describe, expect, it } from "vitest";
import { misattributed } from "./attribution";
import { statedIn } from "./compare";
import { deniedMismatch } from "./denial";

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
});

describe("the passage's own words turned round (49.0)", () => {
  it("is reported when the negation is dropped or added", () => {
    expect(deniedMismatch("本项目接受联合体投标。", "投标保证金为5万元。本项目不接受联合体投标。")).toHaveLength(1);
    expect(deniedMismatch("温度超过550℃时，晶粒没有明显粗化。", "当退火温度超过550℃时，晶粒明显粗化。")).toHaveLength(1);
    expect(deniedMismatch("The guideline recommends combining an ACE inhibitor with an ARB.", "Do not combine an ACE inhibitor with an ARB.")).toHaveLength(1);
  });

  it("is not reported for a condition, a kept negation, or words the passage states both ways", () => {
    expect(deniedMismatch("甲方同意后，乙方可以转让本合同。", "未经甲方同意，乙方不转让本合同。")).toEqual([]);
    expect(deniedMismatch("联合体投标不被接受。", "本项目不接受联合体投标。")).toEqual([]);
    expect(deniedMismatch("A项目接受联合体投标。", "A项目接受联合体投标，B项目不接受联合体投标。")).toEqual([]);
  });

  it("is not reported when the negation is said of something else (Codex on #261)", () => {
    const p = "Serious adverse events occurred in the pediatric cohort. The adult cohort did not experience serious adverse events.";
    expect(deniedMismatch("The pediatric cohort experienced serious adverse events.", p)).toEqual([]);
    expect(deniedMismatch("The adult cohort experienced serious adverse events.", p)).toHaveLength(1);
    expect(deniedMismatch("甲项目接受联合体投标。", "乙项目不接受联合体投标。")).toEqual([]);
  });

  it("is not reported when what is denied is narrower than what is claimed (Codex on #261)", () => {
    const p = "The trial enrolled patients with mild renal impairment. The trial did not include patients with severe renal impairment.";
    expect(deniedMismatch("The trial included patients with mild renal impairment.", p)).toEqual([]);
    expect(deniedMismatch("The trial included patients with severe renal impairment.", p)).toHaveLength(1);
    expect(deniedMismatch("本研究纳入肾功能轻度不足的患者。", "本研究未纳入肾功能重度不足的患者。")).toEqual([]);
  });

  it("is not pieced together from two parts of the claim", () => {
    const p = "Serious adverse events occurred in the pediatric cohort. The adult cohort did not experience serious adverse events.";
    for (const join of [", and the", " and the", " while the", "; the"])
      expect(deniedMismatch(`The pediatric cohort experienced serious adverse events${join} adult cohort was followed.`, p)).toEqual([]);
    expect(deniedMismatch("甲项目接受联合体投标，乙项目另行招标。", "乙项目不接受联合体投标。")).toEqual([]);
  });

  it("keeps apart what only a number, a letter or one character tells apart (Codex on #261)", () => {
    const p = "The trial enrolled 20 patients with renal impairment. The trial did not include 30 patients with renal impairment.";
    expect(deniedMismatch("The trial included 20 patients with renal impairment.", p)).toEqual([]);
    expect(deniedMismatch("The trial included 30 patients with renal impairment.", p)).toHaveLength(1);
    expect(deniedMismatch("The trial included 1,200 patients with renal impairment.", "The trial did not include 1,500 patients with renal impairment.")).toEqual([]);
    expect(deniedMismatch("Patients in arm A received rescue medication weekly.", "Patients in arm B did not receive rescue medication weekly.")).toEqual([]);
    expect(deniedMismatch("乙方承担设备运输费用。", "甲方不承担设备运输费用。")).toEqual([]);
    expect(deniedMismatch("乙承担设备运输费用。", "甲不承担设备运输费用。")).toEqual([]);
    expect(deniedMismatch("第1组出现严重不良事件。", "第2组未出现严重不良事件。")).toEqual([]);
    expect(deniedMismatch("报价包括安装费用1.2万元。", "报价不包括安装费用1.5万元。")).toEqual([]);
    expect(deniedMismatch("甲承担设备运输费用。", "甲不承担设备运输费用。")).toHaveLength(1);
  });
});
