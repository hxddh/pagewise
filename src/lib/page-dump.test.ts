import { describe, expect, it } from "vitest";
import { bracketCitations, pageDumps } from "./page-dump";
import { applyCitationMoves } from "./answer-markdown";
import { isUncitedFactualAnswer } from "./run-citation-check";

const paras = Array.from({ length: 8 }, (_, i) => `Paragraph ${i} of the licence gives every recipient the same freedoms, sets out the duty to pass on source code number ${i}, and explains why.`);
const page = { page: 4, text: paras.join("\n") };

describe("a page copied into an answer (50.0)", () => {
  it("becomes the page's citation, and what the model said stays", () => {
    const answer = `The terms are defined on page 4.\n\nHere is the page:\n\n${paras.join("\n\n")}\n\nAsk for more if you need it.`;
    const moves = pageDumps(answer, [{ page: 1, text: "x".repeat(900) }, page], "Which terms does it define?");
    expect(applyCitationMoves(answer, moves)).toBe("The terms are defined on page 4.\n\nHere is the page:\n\n〔p4〕\n\nAsk for more if you need it.");
  });

  it("is left alone when asked for, when short, when quoted, and when it is the model's own words", () => {
    const dump = paras.join("\n\n");
    for (const q of ["把第4页原文给我", "Translate page 4", "Quote the clause in full"]) expect(pageDumps(dump, [page], q)).toEqual([]);
    expect(pageDumps(paras.slice(0, 2).join("\n\n"), [page], "What is it?")).toEqual([]);
    expect(pageDumps(paras.map((p) => `> ${p}`).join("\n\n"), [page], "What is it?")).toEqual([]);
    expect(pageDumps(paras.map((p) => `${p} 〔p4 "same freedoms"〕`).join("\n\n"), [page], "What is it?")).toEqual([]);
    expect(pageDumps("The licence is generous. ".repeat(60), [page], "What is it?")).toEqual([]);
  });

  it("leaves a table, a quotation or code alone, however it is written", () => {
    const rows = paras.map((p, i) => `Freedom ${i} | ${p}`);
    const whole = { page: 4, text: rows.join("\n") };
    const table = ["Term | Definition", "--- | ---", ...rows].join("\n");
    expect(pageDumps(`The terms are these:\n${table}`, [whole], "Which terms does it define?")).toEqual([]);
    expect(pageDumps(["~~~", ...rows, "~~~"].join("\n"), [whole], "Which terms does it define?")).toEqual([]);
    expect(pageDumps(`- one:\n\n  > ${rows.join("\n  ")}`, [whole], "Which terms does it define?")).toEqual([]);
    expect(pageDumps(`It runs \`${rows.join(" ")}\` at start.`, [whole], "Which terms does it define?")).toEqual([]);
    expect(pageDumps(rows.join("\n\n"), [whole], "Which terms does it define?")).toHaveLength(1);
  });

  it("leaves a list, part of a page, and what a cited line introduces", () => {
    const q = "What conditions must be met?";
    const list = paras.map((p) => `- ${p}`).join("\n");
    expect(pageDumps(`These are the conditions:\n\n${list}\n\nAll apply.`, [page], q)).toEqual([]);
    const longer = { page: 4, text: [...paras, ...paras.map((p) => p.replace("licence", "warranty"))].join("\n") };
    expect(pageDumps(paras.join("\n\n"), [longer], q)).toEqual([]);
    for (const lead of ['The conditions 〔p4 "same freedoms"〕:', "**规定如下**〔p4〕："]) expect(pageDumps(`${lead}\n\n${paras.join("\n\n")}`, [page], q)).toEqual([]);
    expect(pageDumps(`Page 4 says more 〔p4〕.\n\n${paras.join("\n\n")}`, [page], q)).toHaveLength(1);
  });

  it("reads a citation written in square brackets", () => {
    const moves = bracketCitations('It is 16 KiB [p3 "Memory use is fixed."] and [p3 "x"](y).');
    expect(applyCitationMoves('It is 16 KiB [p3 "Memory use is fixed."].', moves)).toBe('It is 16 KiB 〔p3 "Memory use is fixed."〕.');
    expect(moves).toHaveLength(1);
  });

  it("is read in the other brackets a model writes, and with curly quotation marks (58.0)", () => {
    const fixed = (answer: string) => applyCitationMoves(answer, bracketCitations(answer));
    expect(fixed('三十六个月【p3 "质保期为三十六个月"】。')).toBe('三十六个月〔p3 "质保期为三十六个月"〕。');
    expect(fixed('五日内验收（p2 "五个工作日内组织最终验收"）。')).toBe('五日内验收〔p2 "五个工作日内组织最终验收"〕。');
    expect(fixed("It is fixed [p3 “Memory use is fixed.”] (p. 4: \"by design\").")).toBe('It is fixed 〔p3 “Memory use is fixed.”〕 〔p. 4: "by design"〕.');
    expect(fixed('见【第3页 "质保期为三十六个月"】')).toBe('见〔第3页 "质保期为三十六个月"〕');
    for (const left of ['(p3 is where "it" says so)', '[p3](p4 "a title here")', "（第3页）", '(paragraph 3 "or so it says")']) expect(bracketCitations(left), left).toEqual([]);
  });
});

it("changes nothing inside code, even where the same words stand outside it (50.0)", () => {
  const cite = '[p3 "Memory use is fixed."]';
  const answer = `It is fixed ${cite}.\n\n~~~python\nref = '${cite}'\n~~~\n\nIn \`${cite}\` and\n\n    ${cite}\n\n- so ${cite}`;
  const fixed = '〔p3 "Memory use is fixed."〕';
  expect(applyCitationMoves(answer, bracketCitations(answer))).toBe(
    `It is fixed ${fixed}.\n\n~~~python\nref = '${cite}'\n~~~\n\nIn \`${cite}\` and\n\n    ${cite}\n\n- so ${fixed}`,
  );
});

describe("an answer that should cite (50.0)", () => {
  it("is not excused by one sentence about what the document leaves out", () => {
    expect(isUncitedFactualAnswer("The filter uses 16 KiB of metadata. The histograms take 8 KiB and the table 8 KiB. The document does not provide the exact breakdown.")).toBe(true);
  });
  it("is not excused by its opening when a table or list of facts follows", () => {
    const opening = "The provided text does not contain any additional details about section 6. The clauses are:";
    const rows = ["a", "b", "c"].map((c) => `| ${c}) | Convey the object code in a physical product, accompanied by its source. |`);
    expect(isUncitedFactualAnswer([opening, "", "| Clause | Description |", "|---|---|", ...rows].join("\n"))).toBe(true);
    expect(isUncitedFactualAnswer([opening, "", "| Clause | Description |", "|---|---|", ...rows.slice(0, 2)].join("\n"))).toBe(false);
    expect(isUncitedFactualAnswer("文档中没有提及违约金。相关章节有：\n- 第三条 付款\n- 第五条 交付\n- 第八条 争议")).toBe(false);
  });
  it("reads long rows of mixed scripts at once", () => {
    const row = `| ${"一".repeat(15)}${"a".repeat(4000)}一`;
    const start = performance.now();
    isUncitedFactualAnswer(`文档中没有提及。\n${Array(20).fill(row).join("\n")}`);
    expect(performance.now() - start).toBeLessThan(500);
  });
  it("is still a refusal when it opens by saying so", () => {
    expect(isUncitedFactualAnswer("The document does not state the court. Section 15 covers warranty and section 16 covers liability. Pages 7 and 8 were read.")).toBe(false);
  });
});
