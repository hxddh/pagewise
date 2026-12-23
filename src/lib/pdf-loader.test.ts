import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("warmPdfJs", () => {
  it("waits for the first frame, then loads pdf.js once", async () => {
    const frames: Array<() => void> = [];
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => {
      frames.push(fn);
      return frames.length;
    });
    const { warmPdfJs, getPdfJs } = await import("./pdf-loader");
    warmPdfJs();
    // Nothing is fetched until the window has drawn once.
    expect(frames).toHaveLength(1);
    frames[0]?.();
    const mod = await getPdfJs();
    expect(typeof mod.getDocument).toBe("function");
    expect(await getPdfJs()).toBe(mod);
    vi.unstubAllGlobals();
  });
});
