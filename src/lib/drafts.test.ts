// @vitest-environment jsdom
/** What the reader has typed and not sent or saved yet, kept with its document (57.0). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as D from "./drafts";
import { __resetStoreHealthForTests, unsavedWrites } from "./store-health";
import { useMemoryStoreBackend } from "./store-testkit";

const there = vi.hoisted(() => ({ paths: new Set<string>() }));
vi.mock("./file-identity", () => ({ stillThere: async (p: string) => there.paths.has(p) }));

const disk = useMemoryStoreBackend();
const A = "/docs/a.pdf";
const B = "/docs/b.pdf";
/** The app is started again. */
const restart = () => D.__resetDraftsForTests();
const stored = () => disk.peek<{ docs: { path: string }[] }>("drafts.json")?.docs ?? [];

beforeEach(() => {
  disk.reset();
  there.paths = new Set([A, B]);
  restart();
  __resetStoreHealthForTests();
});
afterEach(() => vi.useRealTimers());

describe("unsent words", () => {
  it("come back to the document they were typed in, each where it was, after a restart", async () => {
    await D.loadDrafts(A, "id-a");
    D.setDraft(A, "ask", "half a question");
    D.setDraft(A, "question", "what about page 3", "m1");
    D.setDraft(A, "claim", "revenue fell, but", "f1");
    await D.flushDrafts();
    restart();
    await D.loadDrafts(B, "id-b");
    expect(D.draftOf(B, "ask")).toBeUndefined();
    await D.loadDrafts(A, "id-a");
    expect([D.draftOf(A, "ask"), D.draftOf(A, "question", "m1"), D.draftOf(A, "claim", "f1")]).toEqual(["half a question", "what about page 3", "revenue fell, but"]);
  });

  it("are gone from the file once sent, saved or cancelled", async () => {
    await D.loadDrafts(A, "id-a");
    D.setDraft(A, "ask", "x");
    await D.flushDrafts();
    expect(stored()).toHaveLength(1);
    D.setDraft(A, "ask", "");
    await D.flushDrafts();
    expect(stored()).toHaveLength(0);
  });

  it("are written a moment after typing begins and as it goes on, not for each letter", async () => {
    await D.loadDrafts(A);
    vi.useFakeTimers();
    for (let i = 1; i <= 50; i += 1) {
      D.setDraft(A, "ask", "x".repeat(i));
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(disk.writes.length).toBeGreaterThanOrEqual(1);
    expect(disk.writes.length).toBeLessThanOrEqual(3);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("do not count a passage taken with nothing said about it", async () => {
    await D.loadDrafts(A);
    D.setDraft(A, "ask", "> the passage selected\n\n");
    D.leaveDrafts(A);
    await D.flushDrafts();
    expect(D.draftOf(A, "ask")).toBeUndefined();
    expect(stored()).toHaveLength(0);
    D.setDraft(A, "ask", "> the passage selected\n\nis it so?");
    D.leaveDrafts(A);
    expect(D.draftOf(A, "ask")).toBe("> the passage selected\n\nis it so?");
  });

  it("follow a document that was renamed, and not a copy of it", async () => {
    await D.loadDrafts(A, "id-a");
    D.setDraft(A, "ask", "half");
    await D.flushDrafts();
    restart();
    await D.loadDrafts("/docs/copy.pdf", "id-a");
    expect(D.draftOf("/docs/copy.pdf", "ask")).toBeUndefined();
    there.paths.delete(A);
    await D.loadDrafts("/docs/renamed.pdf", "id-a");
    expect(D.draftOf("/docs/renamed.pdf", "ask")).toBe("half");
    await D.flushDrafts();
    expect(stored().map((d) => d.path)).toEqual(["/docs/renamed.pdf"]);
  });

  it.each([["while it was open", false], ["since", true]])("follow a document saved again %s, and then renamed (60.0)", async (_when, closed) => {
    await D.loadDrafts(A, "before");
    D.setDraft(A, "ask", "half");
    await D.flushDrafts();
    if (closed) restart();
    await D.loadDrafts(A, "after");
    await D.flushDrafts();
    restart();
    there.paths.delete(A);
    await D.loadDrafts("/docs/renamed.pdf", "after");
    expect(D.draftOf("/docs/renamed.pdf", "ask")).toBe("half");
  });

  it("typed before the stored ones were read are put after them", async () => {
    await D.loadDrafts(A);
    D.setDraft(A, "ask", "earlier");
    await D.flushDrafts();
    restart();
    D.setDraft(A, "ask", "later");
    await D.flushDrafts();
    expect(D.draftOf(A, "ask")).toBe("earlier\nlater");
  });

  it("of a question no longer in the conversation go to the ask box; those of a cleared one go with it", async () => {
    await D.loadDrafts(A);
    D.setDraft(A, "question", "rewritten", "gone");
    D.setDraft(A, "question", "still there", "m1");
    D.keepQuestionDrafts(A, []); // a conversation that could not be read says nothing
    expect(D.draftOf(A, "question", "gone")).toBe("rewritten");
    D.keepQuestionDrafts(A, ["m1"]);
    expect([D.draftOf(A, "ask"), D.draftOf(A, "question", "gone"), D.draftOf(A, "question", "m1")]).toEqual(["rewritten", undefined, "still there"]);
    D.clearQuestionDrafts(A);
    expect([D.draftOf(A, "ask"), D.draftOf(A, "question", "m1")]).toEqual(["rewritten", undefined]);
  });

  it("the disk would not take are tried again, and said to be unsaved until then", async () => {
    await D.loadDrafts(A);
    vi.useFakeTimers();
    disk.failWrites();
    D.setDraft(A, "ask", "x");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(unsavedWrites()).toEqual(["conversation"]);
    disk.allowWrites();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(10);
    expect(stored()).toHaveLength(1);
    expect(unsavedWrites()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("typed under the old name while the file opens under its new one go there too (59.0)", async () => {
    await D.loadDrafts(A, "id");
    D.setDraft(A, "ask", "before");
    there.paths.delete(A);
    await D.loadDrafts(B, "id");
    await D.flushDrafts();
    D.setDraft(A, "ask", "after");
    D.leaveDrafts(A);
    expect(D.draftOf(B, "ask")).toBe("before\nafter");
    await D.flushDrafts();
    expect(stored()).toEqual([{ path: B, identity: "id", text: { ask: "before\nafter" } }]);
  });

  it("start a new file when theirs is damaged", async () => {
    disk.seed("drafts.json", "{ half");
    await D.loadDrafts(A);
    D.setDraft(A, "ask", "x");
    await D.flushDrafts();
    expect(stored()).toHaveLength(1);
    expect(unsavedWrites()).toEqual([]);
  });
});
