import { afterEach, expect, it, vi } from "vitest";
import { placementsRevision, storePlacement, subscribePlacements } from "./finding-anchor-cache";

afterEach(() => vi.useRealTimers());

it("tells the panel of a run of placements once (61.0)", () => {
  vi.useFakeTimers();
  const told = vi.fn();
  const off = subscribePlacements(told);
  const before = placementsRevision();
  for (let i = 0; i < 500; i++) storePlacement("/d.pdf", `f${i}`, { status: "absent" }, []);
  expect(placementsRevision()).toBe(before);
  vi.runAllTimers();
  expect(told).toHaveBeenCalledTimes(1);
  expect(placementsRevision()).toBe(before + 1);
  off();
});
