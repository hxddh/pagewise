import { describe, expect, it } from "vitest";
import { createDocumentTools, newReadBudget } from "./index";
import { docCache } from "../doc-cache";

/** read_pdf_page({ label }) (v31.3): a label is a page, or the model is told it is not. */
const PATH = "/docs/e.pdf";
const options = { context: { defaultDocPath: PATH } } as never;
const load = (pageLabels?: string[]) => {
  docCache.clear();
  docCache.set({ path: PATH, name: "e.pdf", kind: "pdf", totalPages: 20, stamp: "s", ...(pageLabels ? { pageLabels } : {}),
    pages: Array.from({ length: 20 }, (_, i) => ({ page: i + 1, text: `PAGE-${i + 1} ` + "lorem ipsum ".repeat(30), source: "ocr" as const })) } as never);
};
type Read = { pages: Array<{ page: number; text?: string }> };

describe("read_pdf_page by label", () => {
  it("reads sheet 12 for label 12 in a document that prints no labels, not page 1", async () => {
    load();
    const out = (await (createDocumentTools(newReadBudget()) as any).read.execute({ label: "12" }, options)) as Read;
    expect(out.pages[0]!.page).toBe(12);
  });
  it("an unmatched label is an error, not page 1", async () => {
    load(Array.from({ length: 20 }, (_, i) => ["i", "ii", "iii"][i] ?? String(i - 2)));
    await expect((createDocumentTools(newReadBudget()) as any).read.execute({ label: "xiv" }, options)).rejects.toThrow(/No page is printed as "xiv"/);
  });
});
