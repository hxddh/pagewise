import { afterEach, describe, expect, it, vi } from "vitest";
import { afterFirstPaint } from "./after-first-paint";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("afterFirstPaint", () => {
  it("runs in a task after the first frame, once", () => {
    vi.useFakeTimers();
    let frame: (() => void) | undefined;
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => ((frame = fn), 1));
    const run = vi.fn();
    afterFirstPaint(run);
    frame!();
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not wait for ever in a window that gets no frames", () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", () => 1);
    const run = vi.fn();
    afterFirstPaint(run);
    vi.advanceTimersByTime(1500);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
