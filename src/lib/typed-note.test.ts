// @vitest-environment jsdom
/** A note still being typed when its window or its document goes away (56.0). */
import { beforeEach, expect, it } from "vitest";
import { useMemoryStoreBackend } from "./store-testkit";
import { createDocumentScope } from "./document-scope";
import { onTakeTyped } from "./exit-flush";
import { __resetMarkStoreForTests, addMark, flushMarkStore, loadMarks, setMarkNote, undoMarkChange } from "./mark-store";

const store = useMemoryStoreBackend();
const PATH = "/docs/contract.pdf";

/** A mark on disk, and a card open on it with words the store does not have. */
async function typing() {
  await loadMarks(PATH);
  const mark = addMark(PATH, { page: 1, rects: [{ x: 0, y: 0, width: 10, height: 10 }], text: "words", stamp: "s" })!;
  await flushMarkStore();
  return onTakeTyped(() => setMarkNote(PATH, mark.id, "my important thought"));
}
const stored = async () => {
  await new Promise((resolve) => setTimeout(resolve, 20)); // less than the store waits for more edits
  __resetMarkStoreForTests();
  return (await loadMarks(PATH)).map((m) => m.note);
};

beforeEach(() => {
  store.reset();
  __resetMarkStoreForTests();
});

it.each(["pagehide", "beforeunload"])("is saved on %s", async (event) => {
  const stop = await typing();
  window.dispatchEvent(new Event(event));
  stop();
  expect(await stored()).toEqual(["my important thought"]);
});

it("is saved when another document takes the place of its own", async () => {
  createDocumentScope(PATH);
  const stop = await typing();
  createDocumentScope("/docs/other.pdf");
  stop();
  expect(await stored()).toEqual(["my important thought"]);
});

it("is one step for Undo", async () => {
  const stop = await typing();
  for (const event of ["beforeunload", "pagehide"]) window.dispatchEvent(new Event(event));
  stop();
  undoMarkChange(PATH);
  expect(await stored()).toEqual([""]);
});
