import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMemoryStoreBackend } from "../lib/store-testkit";
import { cleanSummary, MAX_SECTIONS, pageSpan, planSections, sectionText } from "./section-map";
import { MockLanguageModelV4 } from "ai/test";
import { __resetMapAttemptsForTests, sectionMap } from "../lib/section-map-build";
import { getIndexUsageSnapshot, resetIndexUsageTracker } from "../lib/usage-tracker";
import { __resetSectionMapsForTests, getSectionMapCount, loadSectionMap, sectionMapFor } from "../lib/section-map-store";

const store = useMemoryStoreBackend();

const h = (title: string, page: number, level = 1) => ({ title, page, level });

describe("planSections", () => {
  it("covers every page once, from the shallowest level that gives enough sections", () => {
    const headings = [h("Part I", 3), h("1", 3, 2), h("2", 10, 2), h("Part II", 20), h("3", 20, 2), h("4", 30, 2), h("5", 40, 2), h("Part III", 50)];
    const plan = planSections(headings, 60);
    // Three parts are too few, so chapters are used; an untitled run holds the pages before the first.
    expect(plan.map((s) => [s.title, s.from, s.to])).toEqual([
      ["", 1, 2],
      ["Part I", 3, 9],
      ["2", 10, 19],
      ["Part II", 20, 29],
      ["4", 30, 39],
      ["5", 40, 49],
      ["Part III", 50, 60],
    ]);
  });

  it("cuts a document with no usable headings into runs of pages", () => {
    const plan = planSections([h("only one", 2)], 100);
    expect(plan[0]).toEqual({ title: "", from: 1, to: 12 });
    expect(plan[plan.length - 1]!.to).toBe(100);
    expect(plan.every((s, i) => i === 0 || s.from === plan[i - 1]!.to + 1)).toBe(true);
  });

  it("keeps at most MAX_SECTIONS from a long flat list", () => {
    const flat = Array.from({ length: 300 }, (_, i) => h(`§${i}`, i + 1));
    expect(planSections(flat, 300).length).toBeLessThanOrEqual(MAX_SECTIONS + 1);
    expect(planSections(Array.from({ length: 2000 }, (_, i) => h(`p${i}`, i + 1)), 2000).length).toBeLessThanOrEqual(MAX_SECTIONS + 1);
  });
});

describe("sectionText", () => {
  const pages = Array.from({ length: 10 }, (_, i) => ({ page: i + 1, text: `Page ${i + 1} opens here. ${"x".repeat(3000)}` }));

  it("sends the start of every page when the whole does not fit", () => {
    const text = sectionText(pages, { title: "", from: 1, to: 10 }, 4000);
    expect(text.length).toBeLessThanOrEqual(4000);
    for (let p = 1; p <= 10; p += 1) expect(text).toContain(`Page ${p} opens here.`);
  });

  it("samples a very long section from first page to last", () => {
    const long = Array.from({ length: 100 }, (_, i) => ({ page: i + 1, text: `Page ${i + 1} opens here. ${"y".repeat(2000)}` }));
    const text = sectionText(long, { title: "", from: 1, to: 100 });
    expect(text.length).toBeLessThanOrEqual(12_000);
    expect(text).toContain("[p1]\nPage 1 opens");
    expect(text).toContain("[p100]\nPage 100 opens");
    const sampled = [...text.matchAll(/\[p(\d+)\]/g)].map((m) => Number(m[1]));
    expect(sampled.length).toBeGreaterThanOrEqual(40);
    expect(sampled.some((p) => p >= 45 && p <= 55)).toBe(true);
  });

  it("sends a short section whole", () => {
    expect(sectionText(pages, { title: "", from: 2, to: 2 }, 50_000)).toContain("x".repeat(3000));
  });
});

describe("cleanSummary and pageSpan", () => {
  it("keeps one bounded line", () => {
    expect(cleanSummary(' "Covers  the\nterms." ')).toBe("Covers the terms.");
    expect(cleanSummary("a".repeat(1000)).length).toBe(320);
    expect(pageSpan({ title: "", from: 4, to: 4 })).toBe("4");
    expect(pageSpan({ title: "", from: 4, to: 9 })).toBe("4–9");
  });
});

describe("sectionMap", () => {
  beforeEach(() => {
    store.reset();
    __resetSectionMapsForTests();
    __resetMapAttemptsForTests();
  });

  const pages = Array.from({ length: 40 }, (_, i) => ({ page: i + 1, text: `Text of page ${i + 1}.` }));
  const source = { path: "/b.pdf", identity: "id-1", stamp: "s1", totalPages: 40, pages, headings: [10, 20, 30, 35].map((p) => h(`Ch ${p}`, p)) };
  const model = async () => ({ model: {} as never });

  it("summarises every section once, keeps the map, and reuses it", async () => {
    const summarise = vi.fn(async (_m: unknown, text: string) => `About ${text.match(/\[p(\d+)\]/)![1]}.`);
    const first = await sectionMap(source, model, undefined, summarise);
    expect(first.built).toBe(true);
    expect(first.sections.map((s) => [s.from, s.summary])).toEqual([[1, "About 1."], [10, "About 10."], [20, "About 20."], [30, "About 30."], [35, "About 35."]]);
    expect(summarise).toHaveBeenCalledTimes(5);

    const again = await sectionMap(source, model, undefined, summarise);
    expect(again.built).toBe(false);
    expect(summarise).toHaveBeenCalledTimes(5);

    // A new session reads it back by fingerprint, even from another path.
    __resetSectionMapsForTests();
    expect(sectionMapFor("/moved.pdf")).toBeNull();
    expect((await loadSectionMap("/moved.pdf", "id-1", "other"))?.length).toBe(5);
    expect(sectionMapFor("/moved.pdf")?.[1]?.summary).toBe("About 10.");
  });

  it("does not hand out a held map once the file has changed", async () => {
    const summarise = vi.fn(async () => "z");
    await sectionMap(source, model, undefined, summarise);
    expect(await getSectionMapCount()).toBe(1);
    expect(sectionMapFor("/b.pdf", "id-1", "s1")).not.toBeNull();
    // Rewritten in place: same path, new content.
    expect(sectionMapFor("/b.pdf", "id-2", "s2")).toBeNull();
    expect(await loadSectionMap("/b.pdf", "id-2", "s2")).toBeNull();
    expect(sectionMapFor("/b.pdf")).toBeNull();
  });

  it("summarises a section whose pages have been read since, and keeps the rest", async () => {
    const blank = { ...source, pages: pages.map((p) => (p.page < 10 ? { ...p, text: "" } : p)) };
    const summarise = vi.fn(async (_m: unknown, text: string) => `About ${text.match(/\[p(\d+)\]/)![1]}.`);
    await sectionMap(blank, model, undefined, summarise);
    expect(summarise).toHaveBeenCalledTimes(4);
    // OCR has since read pages 1–9.
    const again = await sectionMap(source, model, undefined, summarise);
    expect(again.built).toBe(true);
    expect(summarise).toHaveBeenCalledTimes(5);
    expect(again.sections[0]!.summary).toBe("About 1.");
    expect(again.sections[1]!.summary).toBe("About 10.");
    expect((await sectionMap(source, model, undefined, summarise)).built).toBe(false);
  });

  it("counts the summary calls in the run's usage", async () => {
    resetIndexUsageTracker();
    const mock = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: "A summary." }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 7, text: 7, reasoning: 0 },
        },
        warnings: [],
      }),
    } as never);
    const got = await sectionMap(source, async () => ({ model: mock }));
    expect(got.sections[0]!.summary).toBe("A summary.");
    expect(getIndexUsageSnapshot()).toMatchObject({ inputTokens: 500, outputTokens: 35 });
  });

  it("stops the other calls when one fails, keeps what finished, and finishes the rest next time", async () => {
    let calls = 0;
    const summarise = vi.fn(async (_m: unknown, text: string, sig?: AbortSignal) => {
      calls += 1;
      const n = calls;
      if (n === 2) throw new Error("HTTP 429");
      await new Promise((r) => setTimeout(r, 5));
      // The first had its reply before the failure; the third is cut off by it.
      if (n !== 1) sig?.throwIfAborted();
      return `About ${text.match(/\[p(\d+)\]/)![1]}.`;
    });
    const got = await sectionMap(source, model, undefined, summarise);
    expect(got.error).toBe("HTTP 429");
    expect(got.sections[0]!.summary).toBe("About 1.");
    expect(got.missing).toBe(4);
    await new Promise((r) => setTimeout(r, 50));
    // Three started together; none was started after the failure.
    expect(summarise.mock.calls.length).toBeLessThanOrEqual(3);
    // Kept: the paid-for summary survives a new session, and the next call does only the rest.
    __resetSectionMapsForTests();
    expect((await loadSectionMap("/b.pdf", "id-1", "s1"))?.[0]?.summary).toBe("About 1.");
    const done = await sectionMap(source, model, undefined, async (_m, text) => `About ${text.match(/\[p(\d+)\]/)![1]}.`);
    expect(done.calls).toBe(4);
    expect(done.missing).toBe(0);
    expect(done.sections.map((s) => s.summary)).toEqual(["About 1.", "About 10.", "About 20.", "About 30.", "About 35."]);
  });

  it("stops at its time budget and says how many sections are left", async () => {
    const summarise = vi.fn(async (_m: unknown, _t: string, sig?: AbortSignal) => {
      await new Promise((r) => setTimeout(r, 30));
      sig?.throwIfAborted();
      return "ok";
    });
    const got = await sectionMap(source, model, undefined, summarise, 45);
    expect(got.error).toBe("time ran out");
    expect(got.missing).toBeGreaterThan(0);
    expect(got.sections.filter((s) => s.summary).length).toBe(5 - got.missing);
  });

  it("keeps what finished when the run is stopped partway, and still stops", async () => {
    const ctl = new AbortController();
    const summarise = vi.fn(async () => {
      ctl.abort();
      return "x";
    });
    await expect(sectionMap(source, model, ctl.signal, summarise)).rejects.toThrow();
    __resetSectionMapsForTests();
    expect((await loadSectionMap("/b.pdf", "id-1", "s1"))?.filter((s) => s.summary).length).toBeGreaterThan(0);
  });

  it("does not ask again, in one session, for a section the model left empty", async () => {
    const summarise = vi.fn(async (_m: unknown, text: string) => (text.includes("[p10]") ? "" : "ok"));
    await sectionMap(source, model, undefined, summarise);
    expect(summarise).toHaveBeenCalledTimes(5);
    expect((await sectionMap(source, model, undefined, summarise)).built).toBe(false);
    expect(summarise).toHaveBeenCalledTimes(5);
  });

  it("does not send a section with no text", async () => {
    const blank = { ...source, pages: pages.map((p) => (p.page < 10 ? { ...p, text: "" } : p)) };
    const summarise = vi.fn(async () => "y");
    const got = await sectionMap(blank, model, undefined, summarise);
    expect(got.sections[0]).toMatchObject({ from: 1, to: 9, summary: "" });
    expect(summarise).toHaveBeenCalledTimes(4);
  });
});
