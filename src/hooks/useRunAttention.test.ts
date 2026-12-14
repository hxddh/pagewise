import { describe, expect, it } from "vitest";
import { LONG_RUN_MS, shouldAskForAttention } from "./useRunAttention";

describe("a run's attention request (46.0)", () => {
  it("asks only for a long run that ends in the background", () => {
    expect(shouldAskForAttention(0, LONG_RUN_MS, false)).toBe(true);
    expect(shouldAskForAttention(0, LONG_RUN_MS, true)).toBe(false);
    expect(shouldAskForAttention(0, LONG_RUN_MS - 1, false)).toBe(false);
  });
});
