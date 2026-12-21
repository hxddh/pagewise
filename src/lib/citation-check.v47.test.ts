import { describe, expect, it } from "vitest";
import { evaluateClaimAgainstPassage } from "./citation-check";
import { directionMismatch, unstatedQuantities } from "./quantities";

const flags = (claim: string, passage: string) => evaluateClaimAgainstPassage(claim, passage, null);

// v47 review §2.1: opposite statements were marked verified.
describe("profit claimed where the page says loss (v47 §2.1a)", () => {
  it.each([
    ["Net income was $3 million.", "Net loss was $3 million."],
    ["Operating profit was $3 million.", "Operating loss was $3 million."],
    ["The company made a profit of $3 million.", "The company recorded a loss of $3 million."],
    ["2024年净利润为500万元。", "2024年净亏损500万元。"],
    ["公司盈利500万元。", "公司亏损500万元。"],
  ])("flags %s over %s", (claim, passage) => {
    expect(flags(claim, passage)).not.toEqual([]);
  });

  it("still flags the v44 direction: loss claimed where the page says profit", () => {
    expect(flags("Net loss was $3 million.", "Net income was $3 million.")).not.toEqual([]);
    expect(flags("2024年净亏损500万元。", "2024年净利润500万元。")).not.toEqual([]);
  });

  it.each([
    ["Net income was $3 million.", "Net income was $3 million."],
    ["Net loss was $3 million.", "Net loss was $3 million."],
    ["2024年净利润为500万元。", "2024年净利润500万元。"],
    ["2024年净亏损500万元。", "2024年净亏损500万元。"],
    // A match stated as a profit somewhere in the passage is enough.
    ["Net income was $3 million.", "Net loss was $3 million in 2023, and net income was $3 million in 2024."],
    // A charge against the profit is not the profit.
    ["Operating income included a $3 million impairment.", "The Company recorded an impairment loss of $3 million."],
    // A denial is not a claim of profit.
    ["The company did not earn a profit of $3 million.", "Net loss was $3 million."],
  ])("passes %s over %s", (claim, passage) => {
    expect(flags(claim, passage)).toEqual([]);
  });
});

describe("direction of change (v47 §2.1b)", () => {
  it.each([
    ["Revenue increased by 10%.", "Revenue decreased by 10%."],
    ["Revenue decreased by 10%.", "Revenue increased by 10%."],
    ["Revenue rose 10% to $11 million.", "Revenue fell 10% to $11 million."],
    ["Revenue was up 10%.", "Revenue was down 10%."],
    ["Revenue grew 10%.", "Revenue declined 10%."],
    ["Costs shrank by $2 million.", "Costs grew by $2 million."],
    ["收入增长10%。", "收入下降10%。"],
    ["收入下降10%。", "收入增长10%。"],
    ["利润提高了5%。", "利润降低了5%。"],
    ["Revenue +12%", "revenue fell 12%"],
    ["收入增长10%。", "收入负增长10%。"],
  ])("flags %s over %s", (claim, passage) => {
    expect(flags(claim, passage)).not.toEqual([]);
  });

  it("says which way the page has it", () => {
    expect(directionMismatch("Revenue increased by 10%.", "Revenue decreased by 10%.")).toEqual(["10% (decreased, not increased)"]);
  });

  it.each([
    ["Revenue increased by 10%.", "Revenue rose 10% year over year."],
    ["Revenue fell 10%.", "Revenue declined 10%."],
    ["收入增长10%。", "收入同比上升10%。"],
    ["Revenue grew 10%.", "Revenue grew 10% despite a decline in units."],
    // One place reads the same way: not every match is opposite.
    ["Revenue rose 5%.", "Revenue rose 5%, while costs fell 5%."],
    ["Costs fell 5%.", "Revenue rose 5% and costs fell 5%."],
    // "up to" is a bound, "down payment" a thing, not directions.
    ["Fees may rise by 5%.", "Fees may go up to 5% higher; a down payment of 5% is due."],
    // A hedge or a denial reads no direction.
    ["Prices may increase by 5%.", "Prices may increase or decrease by 5%."],
    ["Revenue did not fall 10%.", "Revenue fell 10%."],
    // "improved" is down for a loss.
    ["The net loss improved by 10%.", "The net loss decreased 10%."],
    // No direction word on the page.
    ["Revenue rose 10%.", "Revenue growth: 10%."],
    ["Revenue rose 10%.", "Revenue 10%"],
  ])("passes %s over %s", (claim, passage) => {
    expect(flags(claim, passage)).toEqual([]);
  });
});

describe("currency words (v47 §2.1c)", () => {
  it.each([
    ["Revenue was 10 million yuan.", "Revenue was US$10 million."],
    ["Revenue was 10 million renminbi.", "Revenue was €10 million."],
    ["The fine was 5 billion won.", "The fine was $5 billion."],
    ["The fee is 2 million Swiss francs.", "The fee is £2 million."],
    ["Revenue was 10 million pesos.", "Revenue was US$10 million."],
    ["Revenue in yuan was 10 million.", "Revenue was US$10 million."],
  ])("flags %s over %s", (claim, passage) => {
    expect(flags(claim, passage)).not.toEqual([]);
  });

  it.each([
    ["Revenue was 10 million yuan.", "Revenue was RMB 10 million."],
    ["Revenue was 10 million yuan.", "营业收入为1000万元。"],
    ["The fine was 5 billion won.", "The fine was KRW 5 billion."],
    ["The fee is 2 million Swiss francs.", "The fee is CHF 2 million."],
    ["Revenue was 10 million pesos.", "Revenue was 10 million."],
    // Dollars name the first figure; the bare one is matched as before.
    ["Revenue was $5 million and 10 million units shipped.", "Revenue was $5 million; €10 million was spent; 10 million units shipped."],
    // "won" as a verb is not money.
    ["In 2019 won the award with 3 entries.", "In 2019 won the award with 3 entries."],
  ])("passes %s over %s", (claim, passage) => {
    expect(flags(claim, passage)).toEqual([]);
  });
});

describe("two-digit fiscal years (v47 §2.1d)", () => {
  const passage = "Revenue was $10 million in FY23 and $12 million in FY24.";

  it("flags a figure put in the wrong fiscal year", () => {
    expect(flags("In FY24 revenue was $10 million.", passage)).toEqual(["$10 million (2023, not 2024)"]);
    expect(flags("In FY2024 revenue was $10 million.", passage)).not.toEqual([]);
    expect(flags("Revenue was $12 million in FY23.", passage)).not.toEqual([]);
  });

  it("passes the right year, however it is written", () => {
    expect(flags("In FY24 revenue was $12 million.", passage)).toEqual([]);
    expect(flags("In FY2024 revenue was $12 million.", passage)).toEqual([]);
    expect(flags("Revenue was $10 million in fiscal 2023.", passage)).toEqual([]);
    expect(flags("In FY24 revenue was $12 million.", "Revenue was $10 million in fiscal 2023 and $12 million in fiscal 2024.")).toEqual([]);
  });
});

// v47 review §3.2-3: a change in basis points is in percentage points.
describe("basis points (v47 §3.2-3)", () => {
  it("flags a change in basis points over a change in percent, as percentage points are", () => {
    expect(unstatedQuantities("Margin rose 200 basis points.", "Margin rose 2%.")).toHaveLength(1);
    expect(unstatedQuantities("Margin rose 2 percentage points.", "Margin rose 2%.")).toHaveLength(1);
    expect(unstatedQuantities("利润率上升200个基点。", "利润率上升2%。")).toHaveLength(1);
    expect(unstatedQuantities("The spread widened by 50 bps.", "The spread widened by 0.5%.")).toHaveLength(1);
  });

  it("passes a change in basis points over the same change in percentage points, or in basis points", () => {
    expect(unstatedQuantities("Margin rose 200 basis points.", "Margin rose 2 percentage points.")).toEqual([]);
    expect(unstatedQuantities("Margin rose 200 basis points.", "Margin rose 200 bps.")).toEqual([]);
    expect(unstatedQuantities("Margin rose 2 percentage points.", "Margin rose 200 basis points.")).toEqual([]);
    expect(unstatedQuantities("Margins rose 100-200 bps.", "Margins rose 1-2 percentage points.")).toEqual([]);
  });

  it("still reads a level in basis points as a rate", () => {
    expect(unstatedQuantities("Fee is 1.5%", "Management fee is 150 bps per annum.")).toEqual([]);
    expect(unstatedQuantities("The fee is 150 bps.", "The fee is 1.5% per annum.")).toEqual([]);
    expect(unstatedQuantities("The rate rose to 150 bps.", "The rate rose to 1.5%.")).toEqual([]);
  });
});

// v47 review §3.2-4: units the check did not compare.
describe("more units (v47 §3.2-4)", () => {
  it("tells Fahrenheit from Celsius, and converts between them", () => {
    expect(unstatedQuantities("The limit is 50°F.", "The limit is 50°C.")).toHaveLength(1);
    expect(unstatedQuantities("The limit is 50°C.", "The limit is 50°F.")).toHaveLength(1);
    expect(unstatedQuantities("The limit is 10°C.", "The limit is 50°F.")).toEqual([]);
    expect(unstatedQuantities("The limit is 50 degrees Fahrenheit.", "The limit is 10 ℃.")).toEqual([]);
  });

  it("reads bn and mn with a space as scales", () => {
    expect(unstatedQuantities("Revenue was 5.2 bn.", "Revenue was 5.2 mn.")).toHaveLength(1);
    expect(unstatedQuantities("Revenue was $5.2 mn.", "Revenue was $5.2 bn.")).toHaveLength(1);
    expect(unstatedQuantities("Revenue was 5.2 bn.", "Revenue was 5.2 billion.")).toEqual([]);
    expect(unstatedQuantities("Revenue was $5.2 mn.", "Revenue was $5,200,000.")).toEqual([]);
    expect(unstatedQuantities("The part is 5 mm thick.", "The part is 5 mm thick.")).toEqual([]);
  });

  it("reads crore and lakh", () => {
    expect(unstatedQuantities("Revenue was 5 crore.", "Revenue was 5 lakh.")).toHaveLength(1);
    expect(unstatedQuantities("Revenue was 50 lakh.", "Revenue was 5,000,000.")).toEqual([]);
    expect(unstatedQuantities("Revenue was 2 crore.", "Revenue was 200 lakh.")).toEqual([]);
  });
});

// Codex on #254: a level started from is a rate, and °F ranges convert both ends.
describe("basis-point levels and Fahrenheit ranges (v47 review follow-up)", () => {
  it("reads a starting level in basis points as a rate, like the level reached", () => {
    expect(unstatedQuantities("The fee increased from 1.5% to 2%.", "The fee increased from 150 bps to 200 bps.")).toEqual([]);
    expect(unstatedQuantities("费率从1.5%上升到2%。", "费率从150个基点上升到200个基点。")).toEqual([]);
    // A change is still in points.
    expect(unstatedQuantities("The fee rose 2%.", "The fee rose 50 bps from 150 bps.")).toHaveLength(1);
  });

  it("converts both ends of a range written once in °F", () => {
    expect(unstatedQuantities("Temperature ranged from 0 to 10°C.", "Temperature ranged from 32 to 50°F.")).toEqual([]);
    expect(unstatedQuantities("Temperature ranged from 6.4 to 10°C.", "Temperature ranged from 32 to 50°F.")).toHaveLength(1);
  });
});

// Codex on #254, second pass.
describe("direction bound to its own figure, and bps periods (v47 review follow-up)", () => {
  it("does not give one figure the direction another figure's statement has", () => {
    expect(directionMismatch("Revenue was $10 million and costs fell 5%.", "Revenue increased to $10 million. Costs decreased by 5%.")).toEqual([]);
    expect(directionMismatch("收入为1000万元，成本下降5%。", "收入增长至1000万元。成本下降5%。")).toEqual([]);
    // Still caught when the statement about the figure is the one reversed.
    expect(directionMismatch("Revenue was $10 million and costs rose 5%.", "Revenue was $10 million. Costs decreased by 5%.")).toHaveLength(1);
    expect(directionMismatch("Sales rose 8% to $10 million.", "Sales fell 8% to $10 million.").length).toBeGreaterThan(0);
  });

  it("keeps the period of a change in basis points", () => {
    expect(unstatedQuantities("The annual increase was 100 bps.", "The monthly increase was 100 bps.")).toHaveLength(1);
    expect(unstatedQuantities("The monthly increase was 100 bps.", "The monthly increase was 100 bps.")).toEqual([]);
  });
});

// Codex on #254, third pass: a change in °F has no offset.
describe("temperature changes in °F (v47 review follow-up)", () => {
  it("converts a change by 5/9 only, and a reading with the offset", () => {
    expect(unstatedQuantities("The temperature increased by 10°C.", "The temperature increased by 50°F.")).toHaveLength(1);
    expect(unstatedQuantities("The temperature increased by 10°C.", "The temperature increased by 18°F.")).toEqual([]);
    expect(unstatedQuantities("The temperature was 10°C.", "The temperature was 50°F.")).toEqual([]);
    expect(unstatedQuantities("The temperature rose to 10°C.", "The temperature rose to 50°F.")).toEqual([]);
  });
});

// Codex on #254, fourth pass: a change in basis points is not an amount in a unit.
describe("basis-point changes against amounts in units (v47 review follow-up)", () => {
  it("does not let a change in bps stand for dollars, weights or durations", () => {
    expect(unstatedQuantities("The fee increased by $2.", "The fee increased by 200 bps.")).toHaveLength(1);
    expect(unstatedQuantities("The fee increased by 200 bps.", "The fee increased by $2.")).toHaveLength(1);
    expect(unstatedQuantities("It rose by 2 kg.", "It rose by 200 bps.")).toHaveLength(1);
    // Still matches percentage points and bare points.
    expect(unstatedQuantities("The fee increased by 2 percentage points.", "The fee increased by 200 bps.")).toEqual([]);
  });
});

// Codex on #254, fifth pass: a level reached with an approximation is still a reading.
describe("qualified levels in °F and bps (v47 review follow-up)", () => {
  it("reads \"to about 90°F\" as a reading, not a change", () => {
    expect(unstatedQuantities("The temperature rose to 50°C.", "The temperature rose to about 90°F.")).toHaveLength(1);
    expect(unstatedQuantities("The temperature rose to about 32°C.", "The temperature rose to about 89.6°F.")).toEqual([]);
    expect(unstatedQuantities("The fee rose to about 1.5%.", "The fee rose to about 150 bps.")).toEqual([]);
  });
});

// Codex on #254, sixth pass.
describe("a plus sign and the figure's own statement (v47 review follow-up)", () => {
  it("reads +10°C as a reading, while +12% in a table is still a rise", () => {
    expect(directionMismatch("The temperature was +10°C.", "The temperature fell to 10°C.")).toEqual([]);
    expect(directionMismatch("| Revenue | +12% |", "Revenue fell 12%.").length).toBeGreaterThan(0);
  });

  it("does not let another statement's change word make a reading a change", () => {
    expect(unstatedQuantities("The temperature was 50°C.", "The temperature was 90°F and pressure increased.")).toHaveLength(1);
    expect(unstatedQuantities("The temperature was 35°C.", "The temperature was 95°F and pressure increased.")).toEqual([]);
    expect(unstatedQuantities("The fee was 1.5%.", "The fee was 150 bps and volume increased.")).toEqual([]);
  });
});

// Codex on #254, seventh pass.
describe("thresholds are readings, and qualified dollars (v47 review follow-up)", () => {
  it("reads a °F threshold as a reading, and only an explicit change as a change", () => {
    expect(unstatedQuantities("The temperature rose above 50°C.", "The temperature rose above 90°F.")).toHaveLength(1);
    expect(unstatedQuantities("The temperature stayed below 35°C.", "The temperature stayed below 95°F.")).toEqual([]);
    expect(unstatedQuantities("Temperatures rose 10°C.", "Temperatures rose 18°F.")).toEqual([]);
    expect(unstatedQuantities("It was a 10°C increase.", "It was an 18°F increase.")).toEqual([]);
    expect(unstatedQuantities("The temperature decreased by 10°C.", "The temperature had a 50°F decrease.")).toHaveLength(1);
    expect(unstatedQuantities("The temperature decreased by 10°C.", "The temperature had an 18°F decrease.")).toEqual([]);
    expect(unstatedQuantities("The temperature fell by 10°C.", "The temperature saw an 18°F drop.")).toEqual([]);
    expect(unstatedQuantities("利润率下降了2个百分点。", "利润率有200个基点的降幅。")).toEqual([]);
    expect(unstatedQuantities("The fee was above 1.5%.", "The fee was above 150 bps.")).toEqual([]);
    expect(unstatedQuantities("Margins rose 1 to 2 percentage points.", "Margins rose 100 to 200 bps.")).toEqual([]);
  });

  it("knows Canadian, Australian and Singapore dollars from US dollars", () => {
    expect(unstatedQuantities("Revenue in Canadian dollars was 10 million.", "Revenue was CAD 10 million.")).toEqual([]);
    expect(unstatedQuantities("Revenue in Australian dollars was 10 million.", "Revenue was A$10 million.")).toEqual([]);
    expect(unstatedQuantities("Revenue in Canadian dollars was 10 million.", "Revenue was US$10 million.")).toHaveLength(1);
    expect(unstatedQuantities("Revenue in dollars was 10 million.", "Revenue was US$10 million.")).toEqual([]);
  });
});
