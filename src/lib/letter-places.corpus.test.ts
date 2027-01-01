// @isolate: pdf.js reads with the worker as it is built, set for the whole process.
// @ts-expect-error -- the app's tsconfig has no node types; the test runner has node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error -- the app's tsconfig has no node types; the test runner has node
import { tmpdir } from "node:os";
// @ts-expect-error -- the app's tsconfig has no node types; the test runner has node
import { join } from "node:path";
// @ts-expect-error -- the app's tsconfig has no node types; the test runner has node
import { pathToFileURL } from "node:url";
import { getDocument, OPS, Util, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error a script, without types
import { withPlaces } from "../../scripts/pdf-worker.mjs";
import { placedItems, type PlacedItem } from "./letter-places";
import { squeezed } from "./quote-rect";
import type { PdfRect } from "./types";

const DIST = "node_modules/pdfjs-dist";
const FIXTURES = "src-tauri/tests/fixtures";
const FILES = [
  ...["paper-en", "gpl-3.0", "mpl-2.0", "contract-zh", "contract-zh-rl"].map((f) => `eval/corpus/${f}.pdf`),
  ...["text-simple", "latex-twocol", "rotated", "sideways-text", "sideways-text-right", "named-cmaps", "cjk-table", "cropped"].map((f) => `${FIXTURES}/${f}.pdf`),
  "src-tauri/resources/sample.pdf",
];
/** Three pixels on a page shown at two to the point. */
const OFF = 1.5;

type Worker = { WorkerMessageHandler: unknown };
const workers = globalThis as { pdfjsWorker?: Worker };
let plain: Worker;
let placed: Worker;
const dir = mkdtempSync(join(tmpdir(), "pw-worker-"));

beforeAll(async () => {
  const source = readFileSync(`${DIST}/legacy/build/pdf.worker.min.mjs`, "utf8");
  const load = async (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    return (await import(/* @vite-ignore */ pathToFileURL(join(dir, name)).href)) as Worker;
  };
  plain = await load("plain.mjs", source);
  placed = await load("placed.mjs", withPlaces(source));
});
afterAll(() => {
  delete workers.pdfjsWorker;
  rmSync(dir, { recursive: true, force: true });
});

async function pagesOf<T>(file: string, worker: Worker, read: (page: PDFPageProxy) => Promise<T>): Promise<T[]> {
  workers.pdfjsWorker = worker;
  const task = getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0, cMapUrl: `${DIST}/cmaps/`, cMapPacked: true, standardFontDataUrl: `${DIST}/standard_fonts/` });
  const doc = await task.promise;
  const out: T[] = [];
  for (let n = 1; n <= doc.numPages; n += 1) out.push(await read(await doc.getPage(n)));
  await task.destroy();
  return out;
}

type Matrix = [number, number, number, number, number, number];
interface Letter {
  unit: string;
  from: readonly [number, number];
  to: readonly [number, number];
}

/** Where each letter is drawn, from what the page tells the canvas to draw, and not from the text pdf.js makes of it. */
async function drawn(page: PDFPageProxy): Promise<Letter[]> {
  const { fnArray, argsArray } = await page.getOperatorList();
  const out: Letter[] = [];
  const fresh = { ctm: [1, 0, 0, 1, 0, 0] as Matrix, size: 0, font: null as null | { vertical: boolean; fontMatrix?: number[] }, char: 0, word: 0, wide: 1, rise: 0, leading: 0 };
  let s = { ...fresh };
  const saved: Array<typeof s> = [];
  let [text, line]: Matrix[] = [fresh.ctm, fresh.ctm] as [Matrix, Matrix];
  const mul = (a: Matrix, b: ArrayLike<number>) => Util.transform(a, Array.from(b)) as Matrix;
  const move = (x: number, y: number) => (text = line = mul(line!, [1, 0, 0, 1, x, y]));
  fnArray.forEach((fn, i) => {
    const args = (argsArray[i] ?? []) as unknown as [number, number, ...unknown[]];
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) saved.push({ ...s });
    if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) s = saved.pop() ?? s;
    if (fn === OPS.transform) s.ctm = mul(s.ctm, args as unknown as number[]);
    if (fn === OPS.paintFormXObjectBegin && args[0]) s.ctm = mul(s.ctm, args[0] as unknown as number[]);
    if (fn === OPS.beginText) text = line = [1, 0, 0, 1, 0, 0];
    if (fn === OPS.setFont) [s.font, s.size] = [page.commonObjs.get(args[0] as unknown as string), args[1]];
    if (fn === OPS.setTextMatrix) text = line = Array.from(args[0] as unknown as number[]) as Matrix;
    if (fn === OPS.moveText) move(args[0], args[1]);
    if (fn === OPS.setLeadingMoveText) [s.leading] = [args[1], move(args[0], args[1])];
    if (fn === OPS.nextLine) move(0, s.leading);
    if (fn === OPS.setLeading) s.leading = -args[0];
    if (fn === OPS.setCharSpacing) s.char = args[0];
    if (fn === OPS.setWordSpacing) s.word = args[0];
    if (fn === OPS.setHScale) s.wide = args[0] / 100;
    if (fn === OPS.setTextRise) s.rise = args[0];
    if (fn !== OPS.showText) return;
    const down = s.font!.vertical;
    const step = (by: number) => (text = mul(text!, down ? [1, 0, 0, 1, 0, by] : [1, 0, 0, 1, by * s.wide, 0]));
    const here = () => mul(mul(s.ctm, text!), [1, 0, 0, 1, 0, s.rise]).slice(4) as unknown as readonly [number, number];
    for (const glyph of args[0] as unknown as Array<number | { unicode: string; width: number; isSpace: boolean; vmetric?: number[] }>) {
      if (typeof glyph === "number") {
        step(((down ? 1 : -1) * glyph * s.size) / 1000);
        continue;
      }
      const from = here();
      step((down ? glyph.vmetric![0]! : glyph.width) * (s.font!.fontMatrix?.[0] ?? 0.001) * s.size);
      const to = here();
      const units = squeezed(glyph.unicode);
      const at = (k: number) => [from[0] + ((to[0] - from[0]) * k) / units.length, from[1] + ((to[1] - from[1]) * k) / units.length] as const;
      [...units].forEach((unit, k) => out.push({ unit, from: at(k), to: at(k + 1) }));
      step((down ? -1 : 1) * (s.char + (glyph.isSpace ? s.word : 0)));
    }
  });
  return out;
}

/** How far a word's ends lie from its first and last letters, where the app boxes it and as the text layer spreads it. */
function offsets(item: PlacedItem, boxOf: (first: number, end: number) => PdfRect | null, vertical: boolean, letters: readonly Letter[], page: string, start: number): Array<{ placed: number; even: number }> {
  const [a, b, c, d, x, y] = item.transform as Matrix;
  const [p, q, length] = vertical ? [-c, -d, item.height] : [a, b, item.width];
  const axis = Math.abs(p) > Math.abs(q) ? 0 : 1;
  const sign = Math.sign(axis === 0 ? p : q);
  const words = [...item.str.matchAll(/[\u2e80-\u9fff\uff00-\uffef]|[^\s\u2e80-\u9fff\uff00-\uffef]+/g)];
  return words.map((w) => {
    const first = start + squeezed(item.str.slice(0, w.index)).length;
    const last = first + squeezed(w[0]).length - 1;
    expect(page.slice(first, last + 1)).toBe(squeezed(w[0]));
    const truth = [letters[first]!.from[axis]!, letters[last]!.to[axis]!].sort((m, n) => m - n);
    const worst = (ends: number[]) => Math.max(...ends.sort((m, n) => m - n).map((e, k) => Math.abs(e - truth[k]!)));
    const box = boxOf(w.index, w.index + w[0].length)!;
    const placed = axis === 0 ? [box.x, box.x + box.width] : [box.y, box.y + box.height];
    return { placed: worst(placed), even: worst([w.index, w.index + w[0].length].map((at) => (axis === 0 ? x : y) + (sign * length * at) / item.str.length)) };
  });
}

describe("where the letters are (60.0)", () => {
  it.each(FILES)("%s: fewer than one word in a hundred is more than 3 px out", async (file) => {
    const pages = await pagesOf(file, placed, async (page) => ({ letters: await drawn(page), content: await page.getTextContent() }));
    const all: Array<{ placed: number; even: number }> = [];
    let missed = 0;
    for (const { letters, content } of pages) {
      const text = letters.map((l) => l.unit).join("");
      let from = 0;
      placedItems(content).forEach(([boxOf], i) => {
        const item = content.items[i] as PlacedItem;
        const needle = squeezed(item.str);
        if (!needle) return;
        const start = text.indexOf(needle, from);
        if (start < 0 || !item.at) {
          missed += 1;
          return;
        }
        all.push(...offsets(item, boxOf, content.styles[item.fontName]!.vertical, letters, text, start));
        from = start + needle.length;
      });
    }
    const share = (of: "placed" | "even") => all.filter((w) => w[of] > OFF).length / all.length;
    expect(all.length).toBeGreaterThan(0);
    expect(missed / all.length).toBeLessThan(0.01);
    expect(share("placed")).toBeLessThan(0.01);
    // What the criterion is for: without the places this paper does not meet it.
    if (file.endsWith("paper-en.pdf")) expect(share("even")).toBeGreaterThan(0.05);
  });

  it.each(FILES)("%s: the words themselves are pdf.js's own, in its order", async (file) => {
    const read = (worker: Worker) => pagesOf(file, worker, async (page) => {
      const { items, ...rest } = await page.getTextContent();
      // A font is named after how many documents were opened before.
      return JSON.stringify({ ...rest, items: items.map((i) => ({ ...i, at: undefined })) }).replace(/g_d\d+_/g, "g_");
    });
    expect(await read(placed)).toEqual(await read(plain));
  });
});
