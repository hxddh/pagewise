import { describe, expect, it, vi } from "vitest";

const verdict = vi.hoisted(() => ({ byText: new Map<string, unknown[]>(), calls: 0 }));
vi.mock("./run-citation-check", async (orig) => ({
  ...(await orig<object>()),
  citationProblems: async (_p: string, _n: number, text: string) => (verdict.calls++, verdict.byText.get(text) ?? []),
}));
vi.mock("./doc-cache", async (orig) => {
  const actual = await orig<typeof import("./doc-cache")>();
  return { docCache: Object.assign(Object.create(actual.docCache), { get: () => ({ kind: "pdf", totalPages: 5, path: "/d.pdf" }) }) };
});

const moves = vi.hoisted(() => ({ byText: new Map<string, unknown[]>() }));
vi.mock("./citation-moves", () => ({ citationMoves: async (_p: string, _n: number, text: string) => moves.byText.get(text) ?? [] }));

import { takeCitationMoves } from "./citation-fixes";
import { allowCorrectionReads, CORRECTION_READ_TOKENS, SYSTEM_INSTRUCTIONS } from "./agent";
import { checkCitationsOnce } from "./pagewise-chat-transport";
import { __resetRunSteeringForTests, correctionStepsGranted } from "./agent-steering";

describe("a correction after the budget is spent (v34)", () => {
  it("answers without tools when nothing asked for a correction", () => {
    const budget = { used: 50_000, max: 50_000 };
    expect(allowCorrectionReads(budget, 0)).toBe(false);
    // A remainder no page fits in is spent too (56.0): each read of it came back empty, to the last step.
    expect(allowCorrectionReads({ used: 17_599.6, max: 17_600 }, 0)).toBe(false);
    expect(allowCorrectionReads({ used: 17_300, max: 17_600 }, 0)).toBe(false);
    expect(allowCorrectionReads({ used: 17_000, max: 17_600 }, 0)).toBe(true);
    expect(allowCorrectionReads({ used: 3_300, max: 3_600 }, 0)).toBe(false);
    expect(allowCorrectionReads({ used: 3_200, max: 3_600 }, 0)).toBe(true);
    expect(budget.max).toBe(50_000);
  });

  it("gets a bounded read allowance when a steer or citation check arrives", () => {
    const budget = { used: 51_200, max: 50_000 };
    expect(allowCorrectionReads(budget, 1)).toBe(true);
    expect(budget.max).toBe(51_200 + CORRECTION_READ_TOKENS);
  });

  it("leaves a budget with room alone", () => {
    const budget = { used: 10, max: 50_000 };
    expect(allowCorrectionReads(budget, 1)).toBe(true);
    expect(budget.max).toBe(50_000);
  });
});

describe("citation check across a run (v34)", () => {
  it("a clean answer does not stop a later steered answer from being checked", async () => {
    __resetRunSteeringForTests();
    verdict.calls = 0;
    verdict.byText = new Map([['Then $500.〔p3 "x"〕', [{ raw: '〔p3 "x"〕', why: "not on the page" }]]]);
    const queue = vi.fn();
    const hook = checkCitationsOnce({ queue }, "/d.pdf");
    await hook({ text: 'Fee is $350.〔p3 "y"〕' });
    expect(queue).not.toHaveBeenCalled();
    await hook({ text: 'Then $500.〔p3 "x"〕' });
    expect(verdict.calls).toBe(2);
    expect(queue).toHaveBeenCalledTimes(1);
    expect(correctionStepsGranted()).toBeGreaterThan(0);
    // At most one correction per run.
    await hook({ text: 'Still $500.〔p3 "x"〕' });
    expect(queue).toHaveBeenCalledTimes(1);
    expect(verdict.calls).toBe(2);
  });

  it("puts a wrong page number right without asking the model (48.0)", async () => {
    const move = { raw: '〔p9 "y"〕', fixed: '〔p3 "y"〕', page: 3 };
    moves.byText = new Map([['Fee is $350.〔p9 "y"〕', [move]]]);
    // What the check would say of the answer as written; it reads the one put right.
    verdict.byText = new Map([['Fee is $350.〔p9 "y"〕', [{ raw: move.raw, why: "page out of range" }]]]);
    const queue = vi.fn();
    const hook = checkCitationsOnce({ queue }, "/d.pdf");
    await hook({ text: 'Fee is $350.〔p9 "y"〕' });
    expect(queue).not.toHaveBeenCalled();
    expect(takeCitationMoves()).toEqual([move]);
    // An earlier run's are not this one's.
    await hook({ text: 'Fee is $350.〔p9 "y"〕 ' });
    checkCitationsOnce({ queue }, "/d.pdf");
    expect(takeCitationMoves()).toEqual([]);
  });

  it("skips tool steps and answers with no citations", async () => {
    verdict.calls = 0;
    const hook = checkCitationsOnce({ queue: vi.fn() }, "/d.pdf");
    await hook({ text: "x 〔p1〕", toolCalls: [{}] });
    await hook({ text: "no markers" });
    expect(verdict.calls).toBe(0);
  });

  it("nudges uncited factual answers even when they contain ordinary non-citation 〔2024〕 brackets", async () => {
    verdict.calls = 0;
    verdict.byText = new Map();
    const queue = vi.fn();
    const hook = checkCitationsOnce({ queue }, "/d.pdf");
    await hook({ text: "该项目依据财税〔2024〕12号执行，合同金额为500万元，付款期限为30个工作日。" });
    expect(queue).toHaveBeenCalledTimes(1);
    expect(queue.mock.calls[0]?.[1]?.id).toMatch(/^citation-check:missing:/);
  });
});

describe("the scan-limit hint names real controls", () => {
  it("does not point at a palette command that does not exist", () => {
    expect(SYSTEM_INSTRUCTIONS).not.toContain("command palette");
    expect(SYSTEM_INSTRUCTIONS).toContain("Read pages with no text");
  });
});
