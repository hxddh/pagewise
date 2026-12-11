import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("warmPdfJs", () => {
  it("waits for idle time, then loads pdf.js once", async () => {
    const idle: Array<() => void> = [];
    vi.stubGlobal("requestIdleCallback", (fn: () => void) => {
      idle.push(fn);
      return idle.length;
    });
    const { warmPdfJs, getPdfJs } = await import("./pdf-loader");
    warmPdfJs();
    // Nothing is fetched until the browser reports idle time.
    expect(idle).toHaveLength(1);
    idle[0]?.();
    const mod = await getPdfJs();
    expect(typeof mod.getDocument).toBe("function");
    expect(await getPdfJs()).toBe(mod);
    vi.unstubAllGlobals();
  });
});
