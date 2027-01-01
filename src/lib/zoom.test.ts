import { describe, expect, it } from "vitest";
import { formatZoomLabel, isSameZoom, parseStoredZoom, stepZoom, wheelZoomFactor } from "./zoom";

describe("zoom", () => {
  it("steps monotonically from the resolved scale when in fit-width or fit-page", () => {
    // At 1.55x resolved fit-width, zooming out steps to 1.5 (never dead) and
    // zooming in steps to 1.75 (never shrinking back to 1.0).
    expect(stepZoom("fit-width", -1, 1.55)).toBe(1.5);
    expect(stepZoom("fit-width", 1, 1.55)).toBe(1.75);
    expect(stepZoom("fit-page", 1, 0.82)).toBe(0.9);
  });

  it("steps monotonically across numeric zoom levels and clamps at bounds", () => {
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(0.5, -1)).toBe(0.5);
    expect(stepZoom(3, 1)).toBe(3);
  });

  it("reads out a percentage for every mode — a fit shows the scale it resolved to (39.0)", () => {
    expect(formatZoomLabel("fit-width", 1.534)).toBe("153%");
    expect(formatZoomLabel("fit-page", 0.82)).toBe("82%");
    expect(formatZoomLabel("fit-width")).toBe("100%");
    expect(formatZoomLabel(1.25)).toBe("125%");
    expect(isSameZoom(1.25, 1.2504)).toBe(true);
    expect(isSameZoom("fit-width", "fit-page")).toBe(false);
  });

  it("reads a stored Comfortable as fit-width, which absorbed it (39.0)", () => {
    expect(parseStoredZoom("comfortable", 0.25, 4)).toBe("fit-width");
    expect(parseStoredZoom("fit-page", 0.25, 4)).toBe("fit-page");
    expect(parseStoredZoom("9", 0.25, 4)).toBe(4);
    expect(parseStoredZoom("1.25", 0.25, 4)).toBe(1.25);
    expect(parseStoredZoom("bogus", 0.25, 4)).toBeNull();
    expect(parseStoredZoom(undefined, 0.25, 4)).toBeNull();
  });
});

describe("the wheel with Ctrl or ⌘ (60.0)", () => {
  const by = (deltaY: number, deltaMode = 0) => wheelZoomFactor({ deltaY, deltaMode });

  it("is a step of 12% a notch, in pixels, lines or pages, and as far back", () => {
    for (const [deltaY, mode] of [[-100, 0], [-120, 0], [-66.7, 0], [-3, 1], [-1, 2]] as const) {
      expect(by(deltaY, mode)).toBeCloseTo(1.12, 5);
      expect(by(deltaY, mode) * by(-deltaY, mode)).toBeCloseTo(1, 10);
    }
    expect(by(-200), "two notches in one event").toBeCloseTo(1.12 ** 2, 5);
  });

  it("follows a pinch's small moves as before", () => {
    for (const d of [-30, -8, -0.5, 0, 2, 12.5, 30]) expect(by(d)).toBe(Math.exp(-d * 0.0045));
  });
});
