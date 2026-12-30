import { beforeEach, describe, expect, it, vi } from "vitest";

// Placement reads text positions from Rust; here a quote is "on the page" when the page's text has it.
vi.mock("../finding-anchors", async (orig) => {
  const real = await orig<typeof import("../finding-anchors")>();
  const { docCache } = await import("../doc-cache");
  return {
    ...real,
    resolvePlacement: vi.fn(async (path: string, f: { pages: number[]; evidence: string }) => {
      const text = docCache.getPages(path).filter((p) => f.pages.includes(p.page)).map((p) => p.text).join(" ");
      if (!text.trim()) return { status: "unreadable" };
      return text.includes(f.evidence)
        ? { status: "located", anchor: { page: f.pages[0], rects: [], bounds: { x: 0, y: 0, width: 1, height: 1 } } }
        : { status: "absent" };
    }),
  };
});

import { createDocumentTools, newReadBudget } from "./index";
import { docCache } from "../doc-cache";
import { __resetFindingStoreForTests, addFinding, confirmFinding, getFindings } from "../finding-store";
import { __resetMarkStoreForTests, addMark } from "../mark-store";
import { useMemoryStoreBackend } from "../store-testkit";

const PATH = "/docs/lease.pdf";
const store = useMemoryStoreBackend();
type Tool = { execute: (i: unknown, o: unknown) => Promise<Record<string, unknown>> };
const tools = () => createDocumentTools(newReadBudget()) as never as Record<string, Tool>;
const options = { context: { defaultDocPath: PATH }, toolCallId: "t", messages: [] } as never;

beforeEach(async () => {
  store.reset();
  __resetFindingStoreForTests();
  __resetMarkStoreForTests();
  // An open document's record is in memory, as the workbench loads it on open.
  await (await import("../finding-store")).loadFindings(PATH);
  docCache.clear();
  docCache.set({
    path: PATH,
    name: "lease.pdf",
    kind: "pdf",
    page_count: 3,
    stamp: "s",
    pages: [
      { page: 1, text: "The Tenant shall pay rent of 5,000 per month, due on the first day." },
      { page: 2, text: "" }, // a scan page not read yet
      { page: 3, text: "Either party may terminate on ninety days' written notice to the other." },
    ],
    outline: [],
    links: [],
    figures: [],
  } as never);
});

describe("the assistant's record stays traceable to the page (v32)", () => {
  it("refuses a claim on a page with text but no quoted wording", async () => {
    const out = await tools().record!.execute({ pages: [1], claim: "Rent is 5,000 a month." }, options);
    expect(out.recorded).toBe(false);
    expect(String(out.reason)).toMatch(/evidence/);
    expect(getFindings(PATH)).toHaveLength(0);
  });

  it("refuses evidence the page does not carry, so the model re-quotes", async () => {
    const out = await tools().record!.execute({ pages: [1], claim: "Rent is 6,000.", evidence: "rent of 6,000" }, options);
    expect(out.recorded).toBe(false);
    expect(getFindings(PATH)).toHaveLength(0);
  });

  it("names the page that has the evidence, and takes the answer's markers out of it (58.0)", async () => {
    const entry = { claim: "Rent is due on the first day.", evidence: "due on the first day〔p1 2.1〕" };
    const wrong = await tools().record!.execute({ pages: [3], ...entry }, options);
    expect(wrong).toMatchObject({ recorded: false, reason: expect.stringContaining("on page 1") });
    expect(await tools().record!.execute({ pages: [1], ...entry }, options)).toMatchObject({ recorded: true });
    expect(getFindings(PATH)[0]!.evidence).toBe("due on the first day");
    await tools().record!.execute({ pages: [1], claim: "Rent is 5,000.", evidence: "〔p1 “rent of 5,000 per month”〕" }, options);
    expect(getFindings(PATH)[1]!.evidence).toBe("rent of 5,000 per month");
  });

  it("keeps the longest stretch of evidence joined over a clause number, and refuses one with a sentence of its own (58.0)", async () => {
    docCache.clear();
    docCache.set({
      path: PATH, name: "lease.pdf", kind: "pdf", page_count: 1, stamp: "s", outline: [], links: [], figures: [],
      pages: [{ page: 1, text: "6.2 质保期为最终验收合格之日起三十六个月。质保期内的故障，乙方负责免费维修。 6.3 累计维修三次仍不能使用的，乙方应免费更换设备。" }],
    } as never);
    const two = "质保期为最终验收合格之日起三十六个月。质保期内的故障，乙方负责免费维修。";
    const entry = { pages: [1], claim: "质保期为三十六个月。" };
    expect(await tools().record!.execute({ ...entry, evidence: `${two}累计维修三次仍不能使用的，甲方可以退货。` }, options)).toMatchObject({ recorded: false });
    expect(await tools().record!.execute({ ...entry, evidence: `${two}累计维修三次仍不能使用的，乙方应免费更换设备。` }, options)).toMatchObject({ recorded: true });
    expect(getFindings(PATH)[0]!.evidence).toBe(two);
  });

  it("records a claim whose wording is on its page", async () => {
    const out = await tools().record!.execute({ pages: [1], claim: "Rent is 5,000 a month.", evidence: "rent of 5,000 per month" }, options);
    expect(out.recorded).toBe(true);
    expect(getFindings(PATH)).toHaveLength(1);
  });

  it("still keeps a claim on a page with no text layer, as unverified", async () => {
    const out = await tools().record!.execute({ pages: [2], claim: "The scan shows a signature." }, options);
    expect(out.recorded).toBe(true);
  });

  it("does not let the assistant overrule what the reader wrote or confirmed", async () => {
    const mine = addFinding(PATH, { pages: [3], claim: "90 days' notice.", evidence: "ninety days' written notice", stamp: "s", author: "reader" })!;
    const theirs = addFinding(PATH, { pages: [1], claim: "Rent due on the first.", evidence: "due on the first day", stamp: "s" })!;
    confirmFinding(PATH, theirs.id, true, "s");
    for (const id of [mine.id, theirs.id]) {
      const out = await tools().record!.execute(
        { op: "replace", id: id, pages: [3], claim: "Notice is ninety days.", evidence: "ninety days' written notice" },
        options,
      );
      expect(out.recorded).toBe(false);
      expect(String(out.reason)).toMatch(/reader/);
    }
    expect(getFindings(PATH).every((f) => !f.supersedes)).toBe(true);
  });

  it("searches the reader's marks and the record, not only the pages", async () => {
    addMark(PATH, { page: 3, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "written notice", note: "check the courier clause", stamp: "s" });
    addFinding(PATH, { pages: [1], claim: "Late fees apply after five days.", evidence: "due on the first day", stamp: "s" });
    const t = tools();
    const marks = await t.search!.execute({ query: "courier" }, options);
    expect((marks.hits as Array<{ in: string }>).map((h) => h.in)).toContain("mark");
    const record = await t.search!.execute({ query: "late fees" }, options);
    expect((record.hits as Array<{ in: string }>).map((h) => h.in)).toContain("record");
  });
});

describe("a document closed while the assistant's evidence was checked (Codex on #208)", () => {
  it("records nothing, so the stored record is never replaced by one entry", async () => {
    const anchors = await import("../finding-anchors");
    const { forgetFindings } = await import("../finding-store");
    const { loadFindings } = await import("../finding-store");
    await loadFindings(PATH);
    vi.mocked(anchors.resolvePlacement).mockImplementationOnce(async () => {
      forgetFindings(PATH);
      return { status: "located", anchor: { page: 1, rects: [], bounds: { x: 0, y: 0, width: 1, height: 1 } } } as never;
    });
    const out = await tools().record!.execute(
      { pages: [1], claim: "Rent is 5,000 a month.", evidence: "rent of 5,000 per month" },
      options,
    );
    expect(out.recorded).toBe(false);
    expect(String(out.reason)).toMatch(/closed/);
  });
});

describe("a confirmation that lands while the assistant's evidence is read (Codex on #208)", () => {
  it("still holds", async () => {
    const anchors = await import("../finding-anchors");
    const theirs = addFinding(PATH, { pages: [1], claim: "Rent due on the first.", evidence: "due on the first day", stamp: "s" })!;
    vi.mocked(anchors.resolvePlacement).mockImplementationOnce(async () => {
      confirmFinding(PATH, theirs.id, true, "s");
      return { status: "located", anchor: { page: 1, rects: [], bounds: { x: 0, y: 0, width: 1, height: 1 } } } as never;
    });
    const out = await tools().record!.execute(
      { op: "replace", id: theirs.id, pages: [1], claim: "Rent is due on the first day.", evidence: "due on the first day" },
      options,
    );
    expect(out.recorded).toBe(false);
    expect(getFindings(PATH).every((f) => !f.supersedes)).toBe(true);
  });
});
