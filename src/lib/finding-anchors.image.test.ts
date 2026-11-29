import { describe, expect, it, vi } from "vitest";

const WORDS = [{ text: "Revenue fell", rect: { x: 10, y: 150, width: 90, height: 12 } }];

// What Rust answers for a page of a file that is not a PDF.
vi.mock("./pdf", () => ({ pageTextItems: async () => Promise.reject(new Error("not a PDF")) }));
vi.mock("./ocr/ocr-service", () => ({
  ocrEnabled: () => true,
  ocrPage: async () => ({ text: "Revenue fell", items: WORDS, confidence: 95 }),
}));

import { pageRuns } from "./finding-anchors";
import { docCache } from "./doc-cache";

describe("a standalone image's runs (v31.1)", () => {
  it("are the words OCR read on it, not a failed text-layer read", async () => {
    docCache.set({ path: "/scan.png", name: "scan.png", kind: "image", pages: [{ page: 1, text: "" }], totalPages: 1 });
    const runs = await pageRuns("/scan.png", 1);
    expect(runs.reason).toBe("ok");
    expect(runs.source).toBe("ocr");
    expect(runs.items).toEqual(WORDS);
  });
});
