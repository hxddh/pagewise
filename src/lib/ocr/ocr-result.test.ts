import { describe, expect, it } from "vitest";
import { flatPixelToPdf, ocrDpiFor, ocrPageFrom, type OcrWordIn } from "./ocr-result";
import { locateQuote } from "../quote-locate";
import { hasMarkdownTable } from "../doc-cache";

const word = (text: string, x0: number, y0: number, x1: number, y1: number, confidence = 90): OcrWordIn => ({
  text,
  confidence,
  bbox: { x0, y0, x1, y1 },
});

// A Letter page rendered at 200 dpi: scale 200/72, 792pt high.
const SCALE = 200 / 72;
const toPdf = flatPixelToPdf(SCALE, 792);

describe("ocrPageFrom", () => {
  it("emits one run per word in PDF points, bottom-left origin", () => {
    const page = ocrPageFrom(
      { blocks: [{ paragraphs: [{ lines: [{ words: [word("Revenue", 200, 278, 400, 311)] }] }] }] },
      toPdf,
    );
    expect(page.items).toHaveLength(1);
    const r = page.items[0]!.rect;
    expect(r.x).toBeCloseTo(72, 0);
    // Top of the word at 278px from the top is 792 - 100 = 692pt from the bottom.
    expect(r.y + r.height).toBeCloseTo(692, 0);
    expect(r.width).toBeCloseTo(72, 0);
  });

  it("joins lines into a paragraph, rejoining a hyphenated word", () => {
    const page = ocrPageFrom(
      {
        blocks: [
          {
            paragraphs: [
              { lines: [{ words: [word("it", 0, 0, 10, 10), word("became", 12, 0, 40, 10), word("dan-", 42, 0, 60, 10)] }, { words: [word("gerous", 0, 20, 30, 30), word("today.", 32, 20, 60, 30)] }] },
              { lines: [{ words: [word("Next", 0, 50, 20, 60)] }] },
            ],
          },
        ],
      },
      toPdf,
    );
    expect(page.text).toBe("it became dangerous today.\n\nNext");
  });

  it("sets CJK without spaces, as it was printed", () => {
    const page = ocrPageFrom(
      { blocks: [{ paragraphs: [{ lines: [{ words: ["甲", "方", "有", "权", "PW-1"].map((c, i) => word(c, i * 20, 0, i * 20 + 18, 20)) }] }] }] },
      toPdf,
    );
    expect(page.text).toBe("甲方有权 PW-1");
  });

  it("drops low-confidence noise, but keeps a real word tesseract doubted", () => {
    const page = ocrPageFrom(
      {
        blocks: [
          {
            paragraphs: [
              {
                lines: [
                  {
                    words: [
                      word("real", 0, 0, 30, 10, 95),
                      word("~,", 40, 0, 45, 10, 12),
                      // Read correctly, scored 0: tesseract on a curly apostrophe.
                      word("developers’", 50, 0, 120, 10, 0),
                      word("存储、", 130, 0, 160, 10, 0),
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      toPdf,
    );
    expect(page.items.map((i) => i.text)).toEqual(["real", "developers’", "存储、"]);
  });

  it("reads Chinese at a higher resolution than English", () => {
    expect(ocrDpiFor("eng")).toBe(200);
    expect(ocrDpiFor("chi_sim+eng")).toBe(300);
  });

  it("yields runs a citation can be located among", () => {
    const words = "The filter admits a newcomer only if it is popular".split(" ");
    let x = 100;
    const page = ocrPageFrom(
      { blocks: [{ paragraphs: [{ lines: [{ words: words.map((w) => { const b = word(w, x, 300, x + w.length * 14, 330); x += w.length * 14 + 12; return b; }) }] }] }] },
      toPdf,
    );
    expect(locateQuote(page.items, "admits a newcomer only if it is popular").status).toBe("located");
    expect(locateQuote(page.items, "admits a newcomer if only it is popular").status).toBe("absent");
  });

  it("reads a /Rotate 90, 180 or 270 scan in upright order, with its runs in PDF space (30.1)", () => {
    // Rendered upright by the viewport, so tesseract's lines are horizontal in
    // pixels — and vertical (90/270) or upside down (180) in PDF user space.
    const line = (y: number, ...ws: string[]) => ({
      words: ws.map((w, i) => word(w, 100 + i * 160, y, 250 + i * 160, y + 30)),
    });
    const scan = {
      blocks: [
        {
          paragraphs: [
            { lines: [line(100, "The", "tenant", "shall"), line(140, "pay", "rent", "inter-"), line(180, "est", "monthly", "now.")] },
            { lines: [line(300, "Second", "clause", "here.")] },
          ],
        },
      ],
    };
    const W = 612;
    const H = 792;
    const rotations: Record<string, (x: number, y: number) => [number, number]> = {
      90: (x, y) => [y / SCALE, x / SCALE],
      180: (x, y) => [W - x / SCALE, y / SCALE],
      270: (x, y) => [W - y / SCALE, H - x / SCALE],
    };
    const upright = ocrPageFrom(scan, toPdf).text;
    expect(upright).toBe("The tenant shall pay rent interest monthly now.\n\nSecond clause here.");
    for (const [deg, map] of Object.entries(rotations)) {
      const page = ocrPageFrom(scan, map);
      expect(page.text, `/Rotate ${deg}`).toBe(upright);
      const [ax, ay] = map(100, 100);
      const [bx, by] = map(250, 130);
      expect(page.items[0]!.rect).toEqual({
        x: Math.min(ax, bx),
        y: Math.min(ay, by),
        width: Math.abs(bx - ax),
        height: Math.abs(by - ay),
      });
    }
  });

  it("keeps two columns in column order when a page number sits in the gutter (v31 A6)", () => {
    // Rows come back interleaved (left, right, left, right…) as a line-level
    // recogniser returns them; a centred page number at the foot crosses the gutter.
    const lines = [];
    for (let i = 0; i < 6; i++) {
      const y = 100 + i * 40;
      lines.push({ words: [word(`L${i}`, 100, y, 150, y + 30), word("left", 160, y, 790, y + 30)] });
      lines.push({ words: [word(`R${i}`, 830, y, 880, y + 30), word("right", 890, y, 1500, y + 30)] });
    }
    // A narrow gutter, as on mpl-2.0 (about 14 pt), and the page number centred in it.
    lines.push({ words: [word("7", 798, 2100, 822, 2130)] });
    const page = ocrPageFrom({ blocks: [{ paragraphs: lines.map((l) => ({ lines: [l] })) }] }, toPdf);
    const order = page.text.match(/[LR]\d/g)!.join(" ");
    expect(order).toBe("L0 L1 L2 L3 L4 L5 R0 R1 R2 R3 R4 R5");
    expect(page.text).not.toContain(" | ");
  });

  it("sets a scanned table as a Markdown table, apart from the paragraph above it (v31 A3)", () => {
    const cells = (y: number, texts: string[]) =>
      texts.map((t, i) => ({ lines: [{ words: [word(t, 100 + i * 400, y, 100 + i * 400 + 30 * t.length, y + 30)] }] }));
    const paragraphs = [
      { lines: [{ words: [word("Equipment", 100, 100, 330, 130), word("list", 340, 100, 420, 130)] }] },
      ...cells(160, ["Item", "Qty", "Price"]),
      ...cells(210, ["Pump", "2", "1,284"]),
      ...cells(260, ["Valve", "10", "96"]),
      { lines: [{ words: [word("Total", 100, 400, 230, 430), word("due", 240, 400, 320, 430)] }] },
    ];
    const page = ocrPageFrom({ blocks: [{ paragraphs }] }, toPdf);
    expect(page.text).toBe(
      "Equipment list\n\n| Item | Qty | Price |\n| --- | --- | --- |\n| Pump | 2 | 1,284 |\n| Valve | 10 | 96 |\n\nTotal due",
    );
    expect(hasMarkdownTable(page.text)).toBe(true);
    // The runs a citation is located among are the words, as before.
    expect(page.items.map((i) => i.text)).toContain("1,284");
  });

  it("is empty, not broken, on a blank page", () => {
    expect(ocrPageFrom({ blocks: null }, toPdf)).toEqual({ items: [], text: "", confidence: 0 });
  });
});
