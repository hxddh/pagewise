/** When marks are looked for in a new version of the file (55.0). */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const locate = vi.hoisted(() => ({ locateMarks: vi.fn(async () => {}), forgetBook: vi.fn() }));
vi.mock("./mark-locate", () => locate);

import { docCache } from "../lib/doc-cache";
import { __resetMarkStoreForTests, addMark, loadMarks, noteContexts } from "../lib/mark-store";
import { useMemoryStoreBackend } from "../lib/store-testkit";
import { followMarks } from "./mark-moves";

const store = useMemoryStoreBackend();
const PATH = "/a.pdf";
const show = (stamp: string, extracting = false, text = "words") =>
  docCache.set({ path: PATH, name: "a.pdf", kind: "pdf", totalPages: 1, stamp, identity: `id-${stamp}`, extracting, pages: [{ page: 1, text }] });
let stop: () => void;

beforeEach(() => {
  store.reset();
  __resetMarkStoreForTests();
  docCache.clear();
  locate.locateMarks.mockClear();
  vi.useFakeTimers();
  stop = followMarks();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

it("waits for the document's text, and then for no more than a moment", async () => {
  await loadMarks(PATH, "id-1", "1");
  const m = addMark(PATH, { page: 1, rects: [{ x: 1, y: 1, width: 9, height: 9 }], text: "words", stamp: "1" })!;
  noteContexts(PATH, "1", new Map([[m.id, { before: "", after: "" }]]));
  show("2", true);
  await loadMarks(PATH, "id-2", "2");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(locate.locateMarks).not.toHaveBeenCalled();
  show("2");
  await vi.advanceTimersByTimeAsync(200);
  expect(locate.locateMarks).toHaveBeenCalledTimes(1);
  // A scan's pages come in one by one: not a search for each.
  for (let i = 0; i < 40; i += 1) {
    show("2", false, `words ${i}`);
    await vi.advanceTimersByTimeAsync(200);
  }
  expect(locate.locateMarks.mock.calls.length).toBeLessThanOrEqual(3);
});

it("does nothing for a document whose marks are all in place", async () => {
  await loadMarks(PATH, "id-1", "1");
  show("1");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(locate.locateMarks).not.toHaveBeenCalled();
  addMark(PATH, { page: 1, rects: [{ x: 1, y: 1, width: 9, height: 9 }], text: "words", stamp: "1" });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(locate.locateMarks).toHaveBeenCalledTimes(1);
});
