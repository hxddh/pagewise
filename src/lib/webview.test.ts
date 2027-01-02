// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { isWebKit, isWebKitGtk, pageContext } from "./webview";

const GTK = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const as = (agent: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("which engine shows the app (61.0)", () => {
  it("tells WebKit from Chromium, and Linux from macOS", () => {
    const seen = [GTK, MAC, WIN].map((agent) => {
      as(agent);
      return [isWebKit(), isWebKitGtk()];
    });
    expect(seen).toEqual([[true, true], [true, false], [false, false]]);
  });

  it("keeps a page's canvas out of a layer of its own in WebKit, so a highlight blends with the words", () => {
    const canvas = document.createElement("canvas");
    const made = vi.spyOn(canvas, "getContext").mockReturnValue(null);
    for (const agent of [MAC, WIN]) {
      as(agent);
      pageContext(canvas);
    }
    expect(made.mock.calls).toEqual([["2d", { alpha: false, willReadFrequently: true }], ["2d", { alpha: false }]]);
  });

  it("draws on the main thread on Linux, where the drawing worker loses pictures", async () => {
    const renderers: unknown[] = [];
    for (const agent of [GTK, MAC]) {
      as(agent);
      vi.resetModules();
      const pdfjs = await (await import("./pdf-loader")).getPdfJs();
      renderers.push((pdfjs.GlobalWorkerOptions as { rendererSrc?: string }).rendererSrc ? "worker" : "main");
    }
    expect(renderers).toEqual(["main", "worker"]);
  });
});
