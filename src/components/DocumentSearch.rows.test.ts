import { describe, expect, it } from "vitest";
import { hitRows } from "./DocumentSearch";
import { searchDocumentPages } from "../lib/document-search";

/** 51.0: a word three times in a sentence gave three rows of nearly the same words, each naming the page. */
describe("the rows of a search", () => {
  const far = "x".repeat(400);
  const pages = [
    { page: 1, text: `设备验收后，设备交付前，设备检查。${far}设备` },
    { page: 2, text: "设备清单" },
  ] as never;

  it("are passages: a match already shown is in the row that shows it", () => {
    const hits = searchDocumentPages(pages, "设备");
    expect(hits).toHaveLength(5);
    expect(hitRows(hits).map((r) => [r.hit.page, r.from, r.to, r.first])).toEqual([
      [1, 0, 3, true],
      [1, 3, 4, false],
      [2, 4, 5, true],
    ]);
  });

  it("read Chinese without the space where a line wrapped, and keep a heading's", () => {
    const [hit] = searchDocumentPages([{ page: 1, text: "第七条 维护服务 响应时间不超 过两小时，到场 时间不超过 6 小时" }] as never, "响应时间");
    expect(hit!.snippet).toBe("第七条 维护服务响应时间不超过两小时，到场时间不超过 6 小时");
  });
});
