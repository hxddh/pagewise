import { beforeEach, describe, expect, it } from "vitest";
import { __resetMarkStoreForTests, addMark, flushMarks, forgetMarks, loadMarks, marksAreStale, removeMark, restoreMark } from "./mark-store";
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

describe("a chat saved while web search existed (removed in 32.0)", () => {
  it("exports its answer and leaves the stored web sources out", () => {
    const md = chatToMarkdown([{ id: "a", role: "assistant", parts: [
      { type: "text", text: "The answer." },
      { type: "source-url", sourceId: "s1", url: "https://example.com/x", title: "X" },
    ] }] as never, "a.pdf");
    expect(md).toContain("The answer.");
    expect(md).not.toContain("example.com");
  });
});

describe("marks from before the file's contents changed (Codex on #203)", () => {
  it("stay stale when the document's identity has moved on", async () => {
    await loadMarks("/d/b.pdf", "sha:old", "100:1");
    addMark("/d/b.pdf", { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "old", note: "", stamp: "100:1" });
    await flushMarks();
    __resetMarkStoreForTests();
    // The contents changed: a new mark is drawn on them, and the document is written with the new identity.
    await loadMarks("/d/b.pdf", "sha:new", "200:2");
    addMark("/d/b.pdf", { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "new", note: "", stamp: "200:2" });
    await flushMarks();
    __resetMarkStoreForTests();
    // Touched only: the new mark takes the new stamp; the old one is still stale.
    const loaded = await loadMarks("/d/b.pdf", "sha:new", "300:2");
    expect(loaded.find((m) => m.text === "new")?.stamp).toBe("300:2");
    expect(loaded.find((m) => m.text === "old")?.stamp).toBe("100:1");
  });
});

describe("Undo of a deletion after its document closed (Codex on #203)", () => {
  it("leaves the stored marks alone", async () => {
    await loadMarks("/d/c.pdf", "sha:c", "1:1");
    const a = addMark("/d/c.pdf", { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "a", note: "", stamp: "1:1" })!;
    addMark("/d/c.pdf", { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "b", note: "", stamp: "1:1" });
    removeMark("/d/c.pdf", a.id);
    forgetMarks("/d/c.pdf");
    await flushMarks();
    restoreMark("/d/c.pdf", a);
    await flushMarks();
    __resetMarkStoreForTests();
    expect((await loadMarks("/d/c.pdf", "sha:c", "1:1")).map((m) => m.text)).toEqual(["b"]);
  });
});

describe("a mark drawn after a reload while marks were unsaved (Codex on #203)", () => {
  it("records the content it was drawn on", async () => {
    await loadMarks("/d/e.pdf", "sha:A", "1:1");
    addMark("/d/e.pdf", { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "on A", note: "", stamp: "1:1" });
    await loadMarks("/d/e.pdf", "sha:B", "2:2"); // reopened before the write landed
    const b = addMark("/d/e.pdf", { page: 1, rects: [{ x: 1, y: 1, width: 5, height: 5 }], text: "on B", note: "", stamp: "2:2" })!;
    expect(b.identity).toBe("sha:B");
  });
});

describe("a correction given mid-run, exported (Codex on #210)", () => {
  it("is the reader's turn, before the answer it shaped", async () => {
    const { chatToMarkdown } = await import("./export-markdown");
    const md = chatToMarkdown([
      { id: "u1", role: "user", parts: [{ type: "text", text: "What does page 4 say?" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "steering-message", id: "s1", parts: [{ type: "text", text: "page 40, not 4" }] },
          { type: "text", text: "Page 40 says the fee is 5%." },
        ],
      },
    ] as never);
    const at = (s: string) => md.indexOf(s);
    expect(at("page 40, not 4")).toBeGreaterThan(at("What does page 4 say?"));
    expect(at("page 40, not 4")).toBeLessThan(at("Page 40 says"));
    expect(md.slice(0, at("page 40, not 4"))).toMatch(/## You\s*$/);
  });
});
