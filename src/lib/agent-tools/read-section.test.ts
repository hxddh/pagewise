import { beforeEach, describe, expect, it } from "vitest";
import { createDocumentTools, newReadBudget } from "./index";
import { docCache } from "../doc-cache";
import type { DocHeading } from "../types";

const PATH = "/docs/sections.pdf";
const options = { context: { defaultDocPath: PATH } } as never;
const pageText = (n: number, body?: string) =>
  body ?? `PAGE-${n} ` + "lorem ipsum dolor sit amet ".repeat(20);

function load(outline: DocHeading[], texts: Record<number, string> = {}, total = 10) {
  docCache.set({
    path: PATH,
    name: "sections.pdf",
    kind: "pdf",
    totalPages: total,
    stamp: "s",
    outline,
    pages: Array.from({ length: total }, (_, i) => ({
      page: i + 1,
      text: pageText(i + 1, texts[i + 1]),
      source: "native" as const,
    })),
  } as never);
}

type SectionOut = { section?: string; pages: Array<{ page: number; text?: string }> };
const readSection = async (args: Record<string, unknown>) => {
  const out = (await (createDocumentTools(newReadBudget()) as any).read.execute(args, options)) as SectionOut;
  return { ...out, startPage: out.pages[0]?.page, text: out.pages.map((p) => p.text ?? "").join("\n") };
};

beforeEach(() => docCache.clear());

describe("read by section", () => {
  it("reaches the second of two headings with the same title through pages", async () => {
    load([
      { title: "Chapter 1 Basics", page: 1, level: 1 },
      { title: "Exercises", page: 3, level: 2 },
      { title: "Chapter 2 Advanced", page: 5, level: 1 },
      { title: "Exercises", page: 8, level: 2 },
    ]);
    const out = await readSection({ section: "Exercises", pages: 8 });
    expect(out.startPage).toBe(8);
    expect(out.text).toContain("PAGE-8 ");
    expect(out.text).not.toContain("PAGE-3 ");
  });

  it("includes the tail of a section on the page where the next heading starts", async () => {
    load(
      [
        { title: "1 Introduction", page: 1, level: 1 },
        { title: "2 Methods", page: 2, level: 1 },
        { title: "3 Results", page: 4, level: 1 },
      ],
      { 4: "PAGE-4 We fit the model with METHODS-TAIL-SENTENCE.\n\n3 Results\nThe results show." },
    );
    const out = await readSection({ section: "2 Methods" });
    expect(out.text).toContain("METHODS-TAIL-SENTENCE");
  });

  it("resolves a loosely worded name to the longest heading it contains", async () => {
    load([
      { title: "Methods", page: 2, level: 1 },
      { title: "Statistical Methods", page: 6, level: 2 },
    ]);
    const out = await readSection({ section: "Statistical Methods section" });
    expect(out.section).toBe("Statistical Methods");
  });
});
