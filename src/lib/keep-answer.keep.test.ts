import { beforeEach, describe, expect, it, vi } from "vitest";

const verified = vi.hoisted(() => ({ list: [] as Array<{ claim: string; page: number; quote: string }> }));
vi.mock("./answer-sentences", () => ({ verifiedSentences: () => verified.list }));
const checking = vi.hoisted(() => ({ during: () => {} }));
vi.mock("./citation-check", () => ({ checkAnswer: async () => (checking.during(), {}) }));

import { keepAnswer } from "./keep-answer";
import { __resetFindingStoreForTests, forgetFindings, getFindings, loadFindings } from "./finding-store";
import { useMemoryStoreBackend } from "./store-testkit";

const PATH = "/docs/a.pdf";
const store = useMemoryStoreBackend();
beforeEach(async () => {
  store.reset();
  __resetFindingStoreForTests();
  verified.list = [];
  checking.during = () => {};
  await loadFindings(PATH);
});

describe("one Keep (v32)", () => {
  it("keeps the verified sentences, each with its page's words, as the reader's", async () => {
    verified.list = [{ claim: "Rent is 5,000.", page: 2, quote: "rent of 5,000" }];
    expect(await keepAnswer(PATH, 9, "m1", 'Rent is 5,000.〔p2 "rent of 5,000"〕')).toBe(1);
    const [f] = getFindings(PATH);
    expect(f).toMatchObject({ pages: [2], evidence: "rent of 5,000", author: "reader", source: { messageId: "m1" } });
  });

  it("else keeps the whole answer on the pages it cites", async () => {
    const md = 'The lease runs two years〔p3 "two years"〕 and renews〔p5 "renews"〕.';
    expect(await keepAnswer(PATH, 9, "m2", md)).toBe(1);
    const [f] = getFindings(PATH);
    expect(f!.pages).toEqual([3, 5]);
    expect(f!.body).toBe(md);
    expect(f!.claim).not.toContain("〔");
  });

  it("keeps nothing from an answer that cites no page", async () => {
    expect(await keepAnswer(PATH, 9, "m3", "No idea.")).toBe(0);
    expect(getFindings(PATH)).toHaveLength(0);
  });
});

describe("Keep while the document closes (Codex on #208)", () => {
  it("writes nothing once the document's record has left memory", async () => {
    verified.list = [{ claim: "Rent is 5,000.", page: 2, quote: "rent of 5,000" }];
    checking.during = () => forgetFindings(PATH);
    expect(await keepAnswer(PATH, 9, "m1", 'Rent is 5,000.〔p2 "rent of 5,000"〕')).toBe(0);
    expect(getFindings(PATH)).toHaveLength(0);
  });
});
