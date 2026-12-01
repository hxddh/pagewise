import { describe, expect, it, vi } from "vitest";

const QUOTE_WORDS = "The tenant shall pay rent on the first day of each month".split(" ");

vi.mock("./pdf", () => ({
  // A scanned page whose only text layer is the scanner's footer stamp.
  pageTextItems: vi.fn(async () => [{ text: "Page 3 of 10", rect: { x: 280, y: 20, width: 50, height: 9 } }]),
}));
vi.mock("./ocr/ocr-service", () => ({
  ocrEnabled: () => true,
  ocrPage: vi.fn(async (_p: string, page: number) => ({
    page,
    confidence: 95,
    ms: 1,
    text: QUOTE_WORDS.join(" "),
    items: QUOTE_WORDS.map((w, i) => ({ text: w, rect: { x: 72 + i * 40, y: 600, width: 36, height: 12 } })),
  })),
}));
vi.mock("./doc-cache", () => ({
  docCache: {
    get: () => ({
      path: "/lease.pdf",
      kind: "pdf",
      stamp: "s",
      pages: [1, 2, 3].map((page) => ({
        page,
        // Index: footer (<20 chars) lost to OCR, so the page's text is what OCR read.
        text: page === 3 ? QUOTE_WORDS.join(" ") : "",
        source: page === 3 ? "ocr" : "native",
      })),
    }),
  },
}));

const { placeFinding } = await import("./finding-anchors");
const { ocrStandsInForTextLayer } = await import("./doc-text");

describe("citation on a scan page that carries a tiny text layer (page-number stamp)", () => {
  it("is checked against the OCR words the page's text came from, not the stamp", async () => {
    const placement = await placeFinding("/lease.pdf", {
      id: "f1",
      claim: "Rent is due on the first of the month.",
      evidence: "The tenant shall pay rent on the first day of each month",
      pages: [3],
    } as never);
    // Judged against the stamp this was "absent" — the one verdict that must never be wrong.
    expect(placement.status).toBe("located");
  });

  it("lets the OCR words stand in for the stamp in the page's selectable layer too", () => {
    expect(ocrStandsInForTextLayer("/lease.pdf", 3)).toBe(true);
  });
});
