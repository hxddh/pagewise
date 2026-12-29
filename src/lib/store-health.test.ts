import { afterEach, describe, expect, it } from "vitest";
import { __resetStoreHealthForTests, reportStoreProblem, subscribeStoreProblem } from "./store-health";

afterEach(() => __resetStoreHealthForTests());

describe("store problems", () => {
  it("says a later version's file once", () => {
    const seen: string[] = [];
    subscribeStoreProblem((r) => seen.push(r.problem));
    reportStoreProblem("marks.json", "newer");
    reportStoreProblem("marks.json", "newer");
    expect(seen).toEqual(["newer"]);
  });
});
