// @vitest-environment jsdom
/** A disk that would not take a write is tried again until it does (57.0). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetMarkStoreForTests, addMark, loadMarks } from "./mark-store";
import { __resetStoreHealthForTests, unsavedWrites } from "./store-health";
import { useMemoryStoreBackend } from "./store-testkit";

const disk = useMemoryStoreBackend();
const PATH = "/docs/paper.pdf";
const RECT = { x: 0, y: 0, width: 10, height: 10 };
const mark = (text: string) => addMark(PATH, { page: 1, rects: [RECT], text, stamp: "s" });
const stored = () => disk.peek<{ marks: { docs: Array<{ marks: unknown[] }> } }>("marks.json")?.marks.docs[0]?.marks.length ?? 0;
let tries = 0;

beforeEach(async () => {
  disk.reset();
  __resetMarkStoreForTests();
  __resetStoreHealthForTests();
  await loadMarks(PATH);
  vi.useFakeTimers();
  tries = 0;
  const write = disk.write;
  vi.spyOn(disk, "write").mockImplementation(async (...args) => {
    tries += 1;
    return write(...args);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  __resetMarkStoreForTests();
});

describe("marks a disk would not take", () => {
  it("are saved once it does, however long it took, and the notice goes", async () => {
    disk.failWrites();
    mark("one");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(unsavedWrites()).toEqual(["annotations"]);
    disk.allowWrites();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(stored()).toBe(1);
    expect(unsavedWrites()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("are tried less and less often, about once a minute at the end", async () => {
    disk.failWrites();
    mark("one");
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    const early = tries;
    expect(early).toBeLessThan(14);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(tries - early).toBeGreaterThanOrEqual(9);
    expect(tries - early).toBeLessThanOrEqual(11);
  });

  it("are tried at once when the reader comes back to the window, or keeps something else", async () => {
    disk.failWrites();
    mark("one");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    disk.allowWrites();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(10);
    expect(stored()).toBe(1);

    disk.failWrites();
    mark("two");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    disk.allowWrites();
    mark("three");
    await vi.advanceTimersByTimeAsync(500);
    expect(stored()).toBe(3);
  });

  it("a window coming to the front writes nothing when nothing waits", async () => {
    mark("one");
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(10);
    expect(tries).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(tries).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
