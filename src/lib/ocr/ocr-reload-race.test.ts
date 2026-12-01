import { beforeEach, describe, expect, it, vi } from "vitest";

/** IPC as Tauri does it: every invoke is a round trip (a macrotask), not a microtask. */
const disk = new Map<string, string>();
vi.mock("../invoke-cmd", () => ({
  invokeCmd: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    await new Promise((r) => setTimeout(r, 1));
    if (cmd === "ocr_cache_read") return disk.get(args.identity as string) ?? null;
    if (cmd === "ocr_cache_write") {
      disk.set(args.identity as string, args.json as string);
      return null;
    }
    if (cmd === "ocr_native_status") return { available: true, revision: "x" };
    if (cmd === "ocr_native_page") {
      const s = 72 / 300;
      return {
        page: args.page, width: 2550, height: 3300, toPdf: [s, 0, 0, -s, 0, 792],
        lines: [{ text: `Page ${args.page} reading here and more`, confidence: 0.98, quad: [[200, 300], [1400, 300], [1400, 360], [200, 360]] }],
        confidence: 0.98, ms: 5,
      };
    }
    return null;
  }),
}));
vi.mock("../runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("../doc-cache", () => ({ docCache: { get: () => ({ kind: "pdf", stamp: "s1" }) } }));

const { __resetOcrServiceForTests, configureOcr, flushOcr, forgetOcr, ocrPage, restoreOcr, getCachedOcrWords } = await import("./ocr-service");
const { flushOcrStoreWrites, decodeOcrDoc, NATIVE_SECTION } = await import("./ocr-store");

const PATH = "/scan.pdf";
const ID = "fnv1a64:abc:1";

beforeEach(async () => {
  await flushOcrStoreWrites();
  await new Promise((r) => setTimeout(r, 20));
  disk.clear();
  __resetOcrServiceForTests();
  configureOcr({ enabled: true });
});

describe("reload of the same file (Reload button / unlock / touched file)", () => {
  it("restores a page read just before the reload (within the 4s flush delay)", async () => {
    await restoreOcr(PATH, ID, "s1");
    await ocrPage(PATH, 1);
    await flushOcr(PATH);
    // Page 5 is read on demand (reader scrolled there); its flush is still pending.
    await ocrPage(PATH, 5);
    // useWorkbench's reload teardown, then loadDocument's restore — same file, same identity.
    forgetOcr(PATH);
    const restored = await restoreOcr(PATH, ID, "s1");
    expect(restored.map((p) => p.page)).toContain(5);
    expect(getCachedOcrWords(PATH, 5).length).toBeGreaterThan(0);
  });

  it("does not drop the page from the cache file on the next flush", async () => {
    await restoreOcr(PATH, ID, "s1");
    await ocrPage(PATH, 5);
    forgetOcr(PATH);
    await restoreOcr(PATH, ID, "s1");
    await ocrPage(PATH, 7);
    await flushOcr(PATH);
    await flushOcrStoreWrites();
    const onDisk = decodeOcrDoc(disk.get(ID)!, NATIVE_SECTION).map((p) => p.page);
    expect(onDisk).toEqual([5, 7]);
  });
});
