import { afterEach, beforeEach, expect, it, vi } from "vitest";

const made = vi.hoisted(() => [] as unknown[]);
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  GlobalWorkerOptions: {},
  PDFWorker: class {
    destroyed = false;
    promise = Promise.resolve();
    constructor(params?: unknown) {
      made.push(params);
    }
  },
}));

const started: EventTarget[] = [];
class FakeWorker extends EventTarget {
  constructor() {
    super();
    started.push(this);
  }
}

beforeEach(() => {
  made.length = 0;
  started.length = 0;
  vi.resetModules();
});
afterEach(() => vi.unstubAllGlobals());

it("starts the worker at once and hands it to pdf.js when it has answered, once", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  const { warmPdfJs, getPdfJs, getSharedPdfWorker } = await import("./pdf-loader");
  warmPdfJs();
  expect(started).toHaveLength(1);
  const opened = getPdfJs().then(() => getSharedPdfWorker());
  await new Promise((r) => setTimeout(r, 20));
  expect(made).toHaveLength(0);
  started[0]!.dispatchEvent(new Event("message"));
  const first = await opened;
  expect(made).toEqual([{ port: started[0] }]);
  await getPdfJs();
  expect(getSharedPdfWorker()).toBe(first);
  (first as unknown as { destroyed: boolean }).destroyed = true;
  getSharedPdfWorker();
  expect(made[1]).toBeUndefined();
});

it.each([
  ["fails to load", FakeWorker],
  ["cannot be made", class { constructor() { throw new Error("blocked"); } }],
])("leaves the start to pdf.js when the worker %s", async (_, Made) => {
  vi.stubGlobal("Worker", Made);
  const { warmPdfJs, getPdfJs, getSharedPdfWorker } = await import("./pdf-loader");
  warmPdfJs();
  started[0]?.dispatchEvent(new Event("error"));
  await getPdfJs();
  expect(getSharedPdfWorker()).toBeDefined();
  expect(made).toEqual([undefined]);
});
