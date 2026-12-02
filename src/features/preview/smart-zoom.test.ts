// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (p: string) => p }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const { wantsSmartZoom } = await import("./PreviewPane");

/** Double-click zoom (v34): never on a word, never on a control. */
describe("smart zoom's double-click", () => {
  const page = () => {
    document.body.innerHTML =
      '<div class="pdf-page-slot"><canvas></canvas><div class="pdf-text-layer"><span>word</span></div><button>mark</button></div>';
    return document.body;
  };

  it("zooms on the canvas or the text layer's gaps", () => {
    const root = page();
    expect(wantsSmartZoom({ altKey: false, target: root.querySelector("canvas") })).toBe(true);
    expect(wantsSmartZoom({ altKey: false, target: root.querySelector(".pdf-text-layer") })).toBe(true);
  });

  it("leaves a word to be selected, unless Alt is held", () => {
    const root = page();
    const word = root.querySelector(".pdf-text-layer span");
    expect(wantsSmartZoom({ altKey: false, target: word })).toBe(false);
    expect(wantsSmartZoom({ altKey: true, target: word })).toBe(true);
  });

  it("never zooms for a double-click on a control", () => {
    const root = page();
    expect(wantsSmartZoom({ altKey: true, target: root.querySelector("button") })).toBe(false);
  });
});
