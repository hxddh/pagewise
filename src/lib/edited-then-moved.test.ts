/** A file edited while what was added to it is still unsaved, and then moved, keeps its marks and findings (55.0). */
// @isolate
import { expect, it, vi } from "vitest";
const files = vi.hoisted(() => new Map<string, string>());
vi.mock("./file-identity", async (original) => ({
  ...(await original<object>()),
  stillThere: async (path: string, identity?: string) => files.has(path) && (!identity || files.get(path) === identity),
}));
import { __resetFindingStoreForTests, addFinding, flushFindings, getFindings, loadFindings } from "./finding-store";
import { __resetMarkStoreForTests, addMark, flushMarks, getMarks, loadMarks } from "./mark-store";
import { useMemoryStoreBackend } from "./store-testkit";

const store = useMemoryStoreBackend();
const open = (path: string, stamp: string) => Promise.all([loadMarks(path, files.get(path)!, stamp), loadFindings(path, files.get(path)!, stamp)]);
const quit = async () => {
  await Promise.all([flushMarks(), flushFindings()]);
  __resetMarkStoreForTests();
  __resetFindingStoreForTests();
};

it("is known by its new words when it is moved", async () => {
  store.reset();
  files.set("/a.pdf", "first");
  await open("/a.pdf", "s1");
  addMark("/a.pdf", { page: 1, rects: [{ x: 1, y: 2, width: 3, height: 4 }], text: "kept", stamp: "s1" });
  addFinding("/a.pdf", { pages: [1], claim: "kept", body: "answer", stamp: "s1", author: "reader" });
  // Saved again before either is on disk.
  files.set("/a.pdf", "second");
  await open("/a.pdf", "s2");
  await quit();
  files.delete("/a.pdf");
  files.set("/moved.pdf", "second");
  await open("/moved.pdf", "s3");
  expect(getMarks("/moved.pdf").map((m) => m.text)).toEqual(["kept"]);
  expect(getFindings("/moved.pdf").map((f) => f.claim)).toEqual(["kept"]);
});

it("is known by its new words when it was saved again while its record was being written (60.0)", async () => {
  store.reset();
  files.clear();
  files.set("/b.pdf", "b first");
  await open("/b.pdf", "s1");
  addMark("/b.pdf", { page: 1, rects: [{ x: 1, y: 2, width: 3, height: 4 }], text: "kept", stamp: "s1" });
  addFinding("/b.pdf", { pages: [1], claim: "kept", stamp: "s1", author: "reader" });
  const { write } = store;
  let go = () => {};
  const held = new Promise<void>((resolve) => (go = resolve));
  store.write = async (name, text) => (await held, write(name, text));
  const writing = Promise.all([flushMarks(), flushFindings()]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  files.set("/b.pdf", "b second");
  const opened = open("/b.pdf", "s2");
  go();
  await Promise.all([writing, opened]);
  store.write = write;
  await quit();
  files.delete("/b.pdf");
  files.set("/c.pdf", "b second");
  await open("/c.pdf", "s3");
  expect(getMarks("/c.pdf").map((m) => m.text)).toEqual(["kept"]);
  expect(getFindings("/c.pdf").map((f) => f.claim)).toEqual(["kept"]);
});
