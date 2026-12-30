/** Fonts that name their CMap (58.0): what pdf.js reads of them is the page's text, runs and all. */
// @ts-expect-error -- the app's tsconfig has no node types; the test runner has node
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LoadedDocument } from "./types";

const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
const PDFJS = "node_modules/pdfjs-dist";
const FIXTURES = "src-tauri/tests/fixtures";
const open = (name: string) =>
  getDocument({ data: new Uint8Array(readFileSync(`${FIXTURES}/${name}`)), cMapUrl: `${PDFJS}/cmaps/`, cMapPacked: true, standardFontDataUrl: `${PDFJS}/standard_fonts/`, verbosity: 0 }).promise;

const pdf = await open("named-cmaps.pdf");
const invoke = vi.fn(async (..._: unknown[]): Promise<unknown> => []);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a), convertFileSrc: (p: string) => p, Channel: class {} }));
let read = 0;
const asked: number[] = [];
/** A page with only this on it. */
let stamped: string | null = null;
vi.mock("./pdf", async (original) => ({
  ...(await original<typeof import("./pdf")>()),
  getPageGeometry: async () => ({ view: [0, 0, 612, 842], toViewportPoint: (x: number, y: number) => [x, 842 - y] }),
  getPdfDocument: async () => ({
    getPage: async (n: number) => {
      asked.push(n);
      read += 1;
      if (stamped === null) return pdf.getPage(n);
      return { getTextContent: async () => ({ items: [{ str: stamped, dir: "ltr", transform: [12, 0, 0, 12, 60, 700], width: 24, height: 12, fontName: "f", hasEOL: true }], styles: {}, lang: null }) };
    },
  }),
}));
const ocrPage = vi.fn(async () => null);
vi.mock("./ocr/ocr-service", async (original) => ({ ...(await original<typeof import("./ocr/ocr-service")>()), ocrPage, ocrEnabled: () => true }));
vi.mock("../model/vision", () => ({ visionRole: async () => null }));

const { readViewerText, wordsOf } = await import("./viewer-text");
const { docCache } = await import("./doc-cache");
const { pageRuns } = await import("./finding-anchors");
const { locateQuote } = await import("./quote-locate");
const { searchDocumentPages } = await import("./document-search");
const { documentPlainText } = await import("./document-plain-text");
const { commitLoadedDocument, waitForDocumentExtraction } = await import("./load-document");

const words = JSON.parse(readFileSync(`${FIXTURES}/named-cmaps.json`, "utf8")) as string[][];
/** What `inspect.rs` says of the fixture (its own test pins it). */
const VIEWER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14];
const bare = (s: string) => s.replace(/\s/g, "");
const opened = (path: string, over: Partial<LoadedDocument> = {}): LoadedDocument => ({
  path,
  name: "a.pdf",
  kind: "pdf",
  stamp: "s1",
  totalPages: words.length,
  pages: words.map((lines, i) => ({ page: i + 1, text: i === 11 ? lines.join(" ") : "", source: "native" as const })),
  viewerTextPages: VIEWER,
  ...over,
});

afterEach(() => {
  docCache.clear();
  ocrPage.mockClear();
  invoke.mockClear();
  asked.length = 0;
  stamped = null;
});

describe("the words pdf.js reads", () => {
  it.each(VIEWER)("page %i: every line, in the order it is read, across or down", async (page) => {
    const got = wordsOf(await (await pdf.getPage(page)).getTextContent())!;
    expect(bare(got.text)).toBe(bare(words[page - 1]!.join("")));
    expect(got.items.map((i) => bare(i.text)).join("")).toBe(bare(words[page - 1]!.join("")));
  });

  it("stand where the words are: a line on its baseline, a vertical one under its origin", async () => {
    const [across, down] = await Promise.all([1, 9].map(async (p) => wordsOf(await (await pdf.getPage(p)).getTextContent())!.items[0]!));
    expect(across!.rect).toEqual({ x: 60, y: 780, width: 12 * words[0]![0]!.length, height: 12 });
    expect(across!.layout).toBeUndefined();
    const long = 12 * words[8]![0]!.length;
    expect(down!.rect).toEqual({ x: 494, y: 780 - long, width: 12, height: long });
    // Read as a line across: the next column, further left, is the line below.
    expect(down!.layout).toEqual({ x: -780, y: 494, width: long, height: 12 });
  });

  it("agree with the extractor's boxes on a page both read", async () => {
    // `inspect.rs`: text runs of cropped.pdf leave it at (150, 600) in absolute user space.
    const page = await (await open("cropped.pdf")).getPage(1);
    const { items } = wordsOf(await page.getTextContent())!;
    expect(items[0]!.rect.x).toBeCloseTo(150, 0);
    expect(items[0]!.rect.y).toBeCloseTo(600, 0);
  });

  it("have their whole extent when set aslant", () => {
    const turn = Math.PI / 4;
    const [cos, sin] = [12 * Math.cos(turn), 12 * Math.sin(turn)];
    const item = { str: "密", dir: "ltr", transform: [cos, sin, -sin, cos, 100, 100], width: 12, height: 12, fontName: "f", hasEOL: true };
    const got = wordsOf({ items: [item], styles: {}, lang: null } as never);
    expect(got?.text).toBe("密");
    const { x, y, width, height } = got!.items[0]!.rect;
    expect([x, y, width, height].map((n) => Math.round(n * 100) / 100)).toEqual([91.51, 100, 16.97, 16.97]);
  });

  it("are none when a font has no table: bare codes are not words", () => {
    const item = (str: string) => ({ str, dir: "ltr", transform: [12, 0, 0, 12, 60, 700], width: 60, height: 12, fontName: "f", hasEOL: true });
    const content = (...lines: string[]) => ({ items: lines.map(item), styles: {}, lang: null }) as never;
    expect(wordsOf(content("\u0003\u0014\u0011", "合同"))).toBeNull();
    expect(wordsOf(content("\uFFFD\uFFFD\uFFFD\uFFFD"))).toBeNull();
    expect(wordsOf(content())).toBeNull();
    expect(wordsOf(content("本合同的期限为两年", "解除合同应提前通知"))).not.toBeNull();
  });
});

describe("a document with such pages", () => {
  it("is searched, copied and cited in them, with no page recognised from its picture", async () => {
    docCache.set(opened("/a.pdf"));
    await readViewerText("/a.pdf");
    const pages = docCache.getPages("/a.pdf");
    expect(searchDocumentPages(pages, "提前三十日书面", 50).map((h) => h.page)).toEqual(expect.arrayContaining([1, 2, 3, 4, 9, 11]));
    expect(searchDocumentPages(pages, "三十日前に書面", 50).map((h) => h.page)).toEqual(expect.arrayContaining([5, 6, 10]));
    expect(documentPlainText("/a.pdf").text).toContain("解除合同应提前三十日书面通知对方");
    for (const page of [3, 9, 11]) {
      const runs = await pageRuns("/a.pdf", page);
      expect(runs).toMatchObject({ reason: "ok", source: "text" });
      expect(locateQuote(runs.items, "应提前三十日书面通知对方").status).toBe("located");
    }
    expect(ocrPage).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalledWith("page_text_items_cmd", expect.anything());
    // Another page's runs are the extractor's, as ever.
    await pageRuns("/a.pdf", 12);
    expect(invoke).toHaveBeenCalledWith("page_text_items_cmd", expect.objectContaining({ page: 12 }));
    expect(asked).not.toContain(12);
  });

  it("gives a box drawn on it the words under it, and never the extractor's", async () => {
    docCache.set(opened("/g.pdf"));
    const { extractRegion } = await import("./pdf");
    // The page is 842 high, its first line stands at 780: seven characters of it, then all of two lines.
    expect(await extractRegion("/g.pdf", 3, { x: 60, y: 49, width: 84, height: 14 })).toEqual({ text: words[2]![0]!.slice(0, 7), table: null });
    expect((await extractRegion("/g.pdf", 3, { x: 50, y: 49, width: 500, height: 35 })).text).toBe(words[2]![0]! + words[2]![1]!);
    expect((await extractRegion("/g.pdf", 9, { x: 490, y: 61, width: 20, height: 60 })).text).toBe(words[8]![0]!.slice(0, 5));
    expect(invoke).not.toHaveBeenCalledWith("extract_region_cmd", expect.anything());
  });

  it("opens before they are read, tells its readers once for many, and makes the assistant wait for them", async () => {
    let notices = 0;
    commitLoadedDocument(opened("/b.pdf"), { deferScheduleIndex: true });
    const off = docCache.subscribe(() => (notices += 1));
    expect(docCache.getPages("/b.pdf")[0]!.text).toBe("");
    await waitForDocumentExtraction("/b.pdf");
    off();
    expect(docCache.getPages("/b.pdf")[0]!.text).toContain("本合同");
    expect(notices).toBeLessThan(VIEWER.length / 2);
  });

  it("stops at once when another document takes its place", async () => {
    docCache.set(opened("/c.pdf"));
    read = 0;
    const reading = readViewerText("/c.pdf");
    docCache.set(opened("/d.pdf", { viewerTextPages: [] }));
    await reading;
    expect(read).toBeLessThanOrEqual(1);
  });

  it("has a scan recognised whose only words are a stamp's", async () => {
    const { ensurePageIndexed } = await import("../document/index-queue");
    docCache.set(opened("/h.pdf"));
    stamped = "发票";
    await ensurePageIndexed("/h.pdf", 1);
    expect(docCache.getPages("/h.pdf")[0]!.text).toBe("发票");
    expect(ocrPage).toHaveBeenCalledTimes(1);
    stamped = "本合同自双方签字盖章之日起生效，有效期为两年，期满自动终止。";
    await ensurePageIndexed("/h.pdf", 2);
    expect(ocrPage).toHaveBeenCalledTimes(1);
  });

  it("is swept for what is left only after them, and a page pdf.js has no words for is recognised", async () => {
    const { scheduleIndex } = await import("../document/index-queue");
    commitLoadedDocument(opened("/e.pdf", { viewerTextPages: [...VIEWER, 13] }), { deferScheduleIndex: true });
    const { items } = await import("./viewer-text").then((m) => m.viewerText("/e.pdf", 13)).then((v) => v ?? { items: [] });
    scheduleIndex(docCache.get("/e.pdf")!);
    expect(ocrPage).not.toHaveBeenCalled();
    await waitForDocumentExtraction("/e.pdf");
    expect(items.length).toBeGreaterThan(0);
    // Page 13 is not one `inspect.rs` names: left out of the list, it goes to OCR and only it.
    docCache.clear();
    commitLoadedDocument(opened("/f.pdf"), {});
    await waitForDocumentExtraction("/f.pdf");
    await vi.waitFor(() => expect(ocrPage).toHaveBeenCalled());
    expect(ocrPage.mock.calls.map((c) => (c as unknown[])[1])).toEqual([13]);
  });
});
