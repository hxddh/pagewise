/** "Restore the last good copy": what is in this window's memory only is saved before it reloads (57.0). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerExitFlush } from "./exit-flush";
import { __resetMarkStoreForTests, addMark, flushMarks, loadMarks } from "./mark-store";
import { __resetStoreHealthForTests, unsavedWrites } from "./store-health";
import { restoreAndReload } from "./store-restore";
import { useMemoryStoreBackend } from "./store-testkit";

const disk = useMemoryStoreBackend();
const PATH = "/a.pdf";
const RECT = { x: 1, y: 1, width: 5, height: 5 };
const good = { marks: { version: 2, docs: [{ path: PATH, marks: [{ id: "old", page: 1, rects: [RECT], text: "old", note: "", createdAt: 1, stamp: "s" }] }] } };
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, { name }: { name: string }) => {
    if (cmd !== "store_restore_cmd") throw new Error(cmd);
    disk.seed(name, good);
    return true;
  },
}));

beforeEach(async () => {
  disk.reset();
  __resetMarkStoreForTests();
  __resetStoreHealthForTests();
  registerExitFlush(async () => {
    await flushMarks();
    return unsavedWrites().length === 0;
  });
  disk.seed("marks.json", "{ half a fi");
  await loadMarks(PATH);
  addMark(PATH, { page: 1, rects: [RECT], text: "new", stamp: "s" });
});
const texts = () => disk.peek<typeof good>("marks.json")?.marks.docs[0]!.marks.map((m) => m.text);

describe("restoring a damaged store", () => {
  it("puts what was made since beside the restored copy, then reloads", async () => {
    const reload = vi.fn(() => expect(texts()).toEqual(["old", "new"]));
    expect(await restoreAndReload("marks.json", reload)).toBe("reloading");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not reload over work the disk will not take", async () => {
    disk.failWrites();
    const reload = vi.fn();
    expect(await restoreAndReload("marks.json", reload)).toBe("unsaved");
    expect(reload).not.toHaveBeenCalled();
  });
});
