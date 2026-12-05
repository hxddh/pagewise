import { describe, expect, it, vi } from "vitest";
import { withDeadline } from "./abort-utils";
import { classifyOpenError } from "./open-error";

describe("withDeadline (38.0)", () => {
  it("passes a timely result through, and gives up with a coded error after the deadline", async () => {
    await expect(withDeadline(Promise.resolve(3), 1000, "open-timeout")).resolves.toBe(3);
    vi.useFakeTimers();
    try {
      const never = withDeadline(new Promise(() => {}), 180_000, "open-timeout");
      vi.advanceTimersByTime(180_000);
      const err = await never.catch((e: unknown) => e);
      expect(classifyOpenError(err)).toEqual({ kind: "timeout" });
    } finally {
      vi.useRealTimers();
    }
  });
});
