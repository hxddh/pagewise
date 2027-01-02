import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __resetStoreHealthForTests, clearStoreUnreadable, dismissStoreState, noteStoreState, storeStates } from "./store-health";

// Other files of this worker leave what they found.
beforeEach(() => __resetStoreHealthForTests());
afterEach(() => __resetStoreHealthForTests());

describe("store problems", () => {
  it("says a later version's file once, though every read finds it again", () => {
    const newer = { file: "marks.json", problem: "newer" } as const;
    noteStoreState(newer);
    noteStoreState(newer);
    expect(storeStates()).toEqual([newer]);
    dismissStoreState(newer.file);
    noteStoreState(newer);
    expect(storeStates()).toEqual([]);
    clearStoreUnreadable(newer.file);
    noteStoreState(newer);
    expect(storeStates()).toEqual([newer]);
  });
});
