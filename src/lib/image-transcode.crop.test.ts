// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cropImageToJpeg } from "./image-transcode";

/** A region cut from an image (v34): JPEG has no alpha, so the ground is white, not black. */
describe("cropImageToJpeg", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("paints white under a transparent image, then draws only the region", async () => {
    const calls: string[] = [];
    const ctx = {
      fillStyle: "",
      fillRect: vi.fn(() => calls.push(`fill:${ctx.fillStyle}`)),
      drawImage: vi.fn((..._a: unknown[]) => calls.push("draw")),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb) {
      cb(new Blob([new Uint8Array([1, 2])], { type: "image/jpeg" }));
    });
    vi.stubGlobal("createImageBitmap", async () => ({ width: 800, height: 600, close: () => {} }));
    const out = await cropImageToJpeg(new Uint8Array([0]), "image/png", { x: 100, y: 50, width: 200, height: 100 });
    expect(calls).toEqual(["fill:#ffffff", "draw"]);
    // Bottom-left frame: the region's top is 600 - 50 - 100 = 450 from the top.
    expect(ctx.drawImage.mock.calls[0]!.slice(1, 5)).toEqual([100, 450, 200, 100]);
    expect(out.mediaType).toBe("image/jpeg");
  });
});
