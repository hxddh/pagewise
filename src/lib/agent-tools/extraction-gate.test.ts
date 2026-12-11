import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * v34: every tool that touches the page waits for the document's first full
 * extraction — `record` and `show` included, so the finding gate never checks
 * evidence against a page whose text has not arrived; and `look` at a region
 * boxed on an image sends that region, not the whole image.
 */
const order = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("../load-document", () => ({
  waitForDocumentExtraction: vi.fn(async () => {
    order.calls.push("wait");
  }),
}));
vi.mock("../read-figure", async (orig) => ({
  ...(await orig<typeof import("../read-figure")>()),
  lookImage: vi.fn(async () => ({ bytes: new Uint8Array([1]), mediaType: "image/jpeg" })),
}));
vi.mock("../pdf", async (orig) => ({
  ...(await orig<object>()),
  getPageGeometry: vi.fn(async () => ({ view: [0, 0, 800, 600] })),
}));
vi.mock("../../model/roles", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureRole: vi.fn(async () => ({ capabilities: { vision: true, tools: true } })),
}));
vi.mock("../../model/vision", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  visionAvailable: vi.fn(async () => true),
}));
vi.mock("../preview-actions", () => ({ previewReveal: () => (order.calls.push("reveal"), true) }));
vi.mock("../citation-check", () => ({
  checkCitation: async () => ({ status: "located", page: 1, rects: [{ x: 1, y: 2, width: 3, height: 4 }] }),
}));

import { createDocumentTools, newReadBudget } from "./index";
import { docCache } from "../doc-cache";
import { lookImage } from "../read-figure";
import { waitForDocumentExtraction } from "../load-document";
import { setActiveReaderSelection } from "../active-selection";

const options = (path: string) => ({ context: { defaultDocPath: path }, toolCallId: "c1" }) as never;

function load(path: string, kind: "pdf" | "image") {
  docCache.clear();
  docCache.set({
    path, name: path.slice(1), kind, page_count: 1, totalPages: 1, stamp: "s",
    pages: [{ page: 1, text: "Notice by courier within ten days.", needs_vision: false, has_table: false }],
    outline: [], links: [], figures: [],
  } as never);
}

type Tool = { execute: (input: unknown, options: unknown) => Promise<Record<string, unknown>> };
let tools: Record<string, Tool>;

beforeEach(() => {
  tools = createDocumentTools(newReadBudget()) as never;
  order.calls = [];
  vi.mocked(waitForDocumentExtraction).mockClear();
  vi.mocked(lookImage).mockClear();
});

describe("record and show wait for extraction (v34)", () => {
  it("show waits before it reveals", async () => {
    load("/a.pdf", "pdf");
    await tools.show!.execute({ page: 1, quote: "notice by courier" }, options("/a.pdf"));
    expect(waitForDocumentExtraction).toHaveBeenCalledWith("/a.pdf");
    expect(order.calls[0]).toBe("wait");
  });

  it("record waits before the gate checks its evidence", async () => {
    load("/b.pdf", "pdf");
    await tools.record!.execute({ pages: [1], claim: "Notice goes by courier.", evidence: "Notice by courier" }, options("/b.pdf"));
    expect(waitForDocumentExtraction).toHaveBeenCalledWith("/b.pdf");
  });
});

describe("look at a region boxed on an image (v34)", () => {
  it("sends the region, in the image's bottom-left frame", async () => {
    load("/scan.png", "image");
    setActiveReaderSelection({ kind: "region", path: "/scan.png", page: 1, text: "", pdfRect: { x: 100, y: 50, width: 200, height: 100 } } as never);
    await tools.look!.execute({ page: 1, selection: true }, options("/scan.png"));
    const rect = vi.mocked(lookImage).mock.calls[0]![3];
    expect(rect).toEqual({ x: 100, y: 600 - 50 - 100, width: 200, height: 100 });
  });
});
