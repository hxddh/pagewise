import { describe, expect, it } from "vitest";
import { LONG_RUN_MS, shouldAskForAttention, showsBusyBar } from "./useRunAttention";

describe("a run's attention request (46.0)", () => {
  it("asks only for a long run that ends in the background", () => {
    expect(shouldAskForAttention(0, LONG_RUN_MS, false)).toBe(true);
    expect(shouldAskForAttention(0, LONG_RUN_MS, true)).toBe(false);
    expect(shouldAskForAttention(0, LONG_RUN_MS - 1, false)).toBe(false);
  });
});

describe("the busy bar (#243)", () => {
  it("is drawn only where the platform has one", () => {
    expect(showsBusyBar("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(true);
    expect(showsBusyBar("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe(false);
    expect(showsBusyBar("Mozilla/5.0 (X11; Linux x86_64)")).toBe(false);
  });
});
