import { describe, expect, it } from "vitest";
import { unionRect, locateQuote } from "../quote-locate";
import { linesInside, nativeLayout, type NativeLine } from "./ocr-native";
import { flatPixelToPdf, ocrPageFrom } from "./ocr-result";
import { searchDocumentPages } from "../document-search";

/** The engine's lines laid out as the app does, at 300 dpi on a Letter page. */
const toPdf = flatPixelToPdf(300 / 72, 792);
const line = (text: string, x0: number, x1: number, y0 = 300, h = 40): NativeLine => ({
  text,
  confidence: 0.98,
  quad: [[x0, y0], [x1, y0], [x1, y0 + h], [x0, y0 + h]],
});
const layOut = (lines: NativeLine[]) => ocrPageFrom(nativeLayout(lines), toPdf);

describe("a Chinese scan line (v31.1)", () => {
  // 35 characters, no spaces, 40 px a character.
  const zh = "本合同自双方签字盖章之日起生效，有效期为三年，期满后如双方无异议则自动续展一年";
  const text = zh.slice(0, 35);

  it("highlights the quoted characters, not the whole line", () => {
    const page = layOut([line(text, 200, 200 + 35 * 40)]);
    expect(page.text).toBe(text);
    const quote = text.slice(13, 19); // 有效期为三年
    const hit = locateQuote(page.items, quote);
    expect(hit.status).toBe("located");
    const box = unionRect(hit.status === "located" ? hit.rects : [])!;
    const lineWidth = (35 * 40 * 72) / 300;
    expect(box.width).toBeLessThan(lineWidth * 0.25);
    expect(box.x).toBeCloseTo(((200 + 13 * 40) * 72) / 300, 0);
  });

  it("lights all of a long quote that wraps onto the next line", () => {
    const next = "，期满后如双方无异议则自动续展一年，续展次数不限，任何一方可提前九十日书面通知终止本合";
    const page = layOut([line(text, 200, 200 + 35 * 40), line(next.slice(0, 35), 200, 200 + 35 * 40, 360)]);
    const quote = text.slice(5) + next.slice(0, 30); // 60 characters, 60 runs
    const hit = locateQuote(page.items, quote);
    expect(hit.status === "located" && hit.items.map((i) => i.text).join("")).toBe(quote);
  });

  it("keeps Latin words in a Chinese line whole", () => {
    const page = layOut([line("使用PDF文件", 200, 200 + 7 * 40)]);
    expect(page.items.map((i) => i.text)).toEqual(["使", "用", "PDF", "文", "件"]);
    expect(page.text.replace(/\s/g, "")).toBe("使用PDF文件");
  });

  it("keeps a mixed Chinese/English line as printed, so a search for what is printed finds it", () => {
    const page = layOut([line("使用API接口调用模型 and more", 200, 200 + 24 * 40)]);
    // One box per piece still; the text has no space at a CJK/Latin seam the engine did not see.
    expect(page.items.map((i) => i.text)).toEqual(["使", "用", "API", "接", "口", "调", "用", "模", "型", "and", "more"]);
    expect(page.text).toBe("使用API接口调用模型 and more");
    const hits = searchDocumentPages([{ page: 1, text: page.text, source: "ocr" }], "使用API接口", 10);
    expect(hits).toHaveLength(1);
  });

  it("keeps the space between two engine boxes on one row", () => {
    const page = layOut([line("使用", 200, 280), line("API", 290, 410)]);
    expect(page.text).toBe("使用 API");
  });
});

describe("a scanned table with narrow columns (v31.1)", () => {
  // paper-en's Table 1 as the engine boxed it: 0.7–0.8 of a text height between two columns.
  it("keeps each narrow column its own cell", () => {
    const page = layOut([
      line("Trace", 1000, 1131, 300, 54),
      line("LRU", 1226, 1335, 300, 54),
      line("ARC", 1375, 1485, 300, 54),
      line("WEB", 1000, 1111, 380, 58),
      line("41.2", 1233, 1336, 380, 58),
      line("38.9", 1382, 1486, 380, 58),
    ]);
    expect(page.text).toBe(["| Trace | LRU | ARC |", "| --- | --- | --- |", "| WEB | 41.2 | 38.9 |"].join("\n"));
  });

  it("still reads a widely spaced heading, one box per word, as one line", () => {
    const page = layOut([line("TERMS", 400, 600, 300, 60), line("AND", 625, 745, 300, 60), line("CONDITIONS", 770, 1150, 300, 60)]);
    expect(page.text).toBe("TERMS AND CONDITIONS");
  });
});

describe("text in a figure the page's text layer already has (D3)", () => {
  const all = [{ x: 0, y: 0, width: 612, height: 792 }];
  const read = (texts: string[], pageText: string) =>
    linesInside(texts.map((t, i) => line(t, 100, 400, 300 + i * 60)), toPdf, all, pageText).map((l) => l.text);
  it("keeps a word or figure that only stands inside a longer one", () => {
    expect(read(["API", "5%", "Net", "2024"], "Working capital rose 25% on the network in 20245")).toEqual(["API", "5%", "Net", "2024"]);
  });
  it("keeps a chart figure that stands only inside a decimal, a thousands figure or a signed one (v34)", () => {
    expect(read(["5%", "500", "10%", "2"], "Margin 2.5% on 1,500 units; down -10% and 2.5 again")).toEqual(["5%", "500", "10%", "2"]);
    expect(read(["5%", "1,500"], "Margin 5% on 1,500 units")).toEqual([]);
  });
  it("drops a caption the text layer carries, whatever its spacing", () => {
    expect(read(["Revenue 2024", "图1 收入"], "Figure: Revenue  2024 as reported.\n图 1收入")).toEqual([]);
  });
});
