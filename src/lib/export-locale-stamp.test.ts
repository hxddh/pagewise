import { beforeEach, describe, expect, it } from "vitest";
import { __resetMarkStoreForTests, addMark, flushMarks, loadMarks, marksAreStale } from "./mark-store";
import { useMemoryStoreBackend } from "./store-testkit";
import { markAnnotations } from "./export-annotated";
import { chatToMarkdown } from "./export-markdown";
const labels = { assistant: "PageWise", reader: "读者", finding: "发现", mark: "批注", foundOnPage: (p: number) => `p${p}`, confirmed: "ok" };
const store = useMemoryStoreBackend();
beforeEach(() => { store.reset(); __resetMarkStoreForTests(); });
describe("annotated export after an mtime-only change (same content identity)", () => {
  it("keeps the reader's marks", async () => {
    await loadMarks("/d/a.pdf", "sha:same", "1700000000:1234");
    addMark("/d/a.pdf", { page: 1, rects: [{ x: 10, y: 10, width: 50, height: 12 }], text: "t", note: "my note", stamp: "1700000000:1234" });
    await flushMarks();
    __resetMarkStoreForTests();
    // The same bytes, touched or copied: only the mtime in the stamp differs.
    const loaded = await loadMarks("/d/a.pdf", "sha:same", "1700009999:1234");
    expect(markAnnotations(loaded, "1700009999:1234", labels)).toHaveLength(1);
    expect(marksAreStale("/d/a.pdf", "1700009999:1234")).toBe(false);
  });
});
describe("chat export in zh-CN", () => {
  it("has no English headings", () => {
    const md = chatToMarkdown([{ id: "1", role: "user", parts: [{ type: "text", text: "你好" }] }] as never, "a.pdf", "zh-CN");
    expect(md).not.toMatch(/Chat Export|## You|\*\*Document:\*\*/);
  });
});
