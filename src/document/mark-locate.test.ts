/** Marks in a new version of the file (55.0): on their own words, or said to be lost. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PdfRect, TextItemRect } from "../lib/types";

const pdf = vi.hoisted(() => ({ pages: [] as TextItemRect[][], reads: 0, view: [0, 0, 612, 792], pictures: new Map<number, string>(), drawn: 0, content: null as unknown }));
vi.mock("../lib/pdf", () => ({
  // What is drawn on a page, as one string; its place on the page makes a crop another.
  regionPicture: async (_path: string, page: number, r: PdfRect) => ((pdf.drawn += 1), pdf.pictures.has(page) ? `${pdf.pictures.get(page)} ${r.x} ${r.y}` : null),
  pageTextContent: async () => pdf.content,
  pageTextItems: async (_path: string, page: number) => ((pdf.reads += 1), pdf.pages[page - 1] ?? []),
  getPageGeometry: async () => ({
    view: pdf.view,
    viewportWidth: 612,
    viewportHeight: 792,
    toViewportPoint: (x: number, y: number) => [x, 792 - y],
    toPdfPoint: (x: number, y: number) => [x, 792 - y],
  }),
}));

const ocr = vi.hoisted(() => ({ pages: new Map<number, TextItemRect[]>() }));
vi.mock("../lib/ocr/ocr-service", async (original) => ({
  ...(await original<typeof import("../lib/ocr/ocr-service")>()),
  cachedOcrPage: (_path: string, page: number) => (ocr.pages.has(page) ? { text: "", items: ocr.pages.get(page) } : undefined),
}));

const figures = vi.hoisted(() => ({ pages: new Map<number, TextItemRect[]>() }));
vi.mock("../lib/ocr/figure-text", () => ({ figureRuns: (_path: string, page: number) => figures.pages.get(page) ?? [] }));

import { docCache } from "../lib/doc-cache";
import * as Marks from "../lib/mark-store";
import { useMemoryStoreBackend } from "../lib/store-testkit";
import { forgetBook, locateMarks, __resetMarkLocateForTests } from "./mark-locate";

const store = useMemoryStoreBackend();
const PATH = "/docs/agreement.pdf";
const [LINES, WIDTH, EM] = [40, 80, 5];

interface Sentence {
  id: number;
  text: string;
}
interface Placed {
  page: number;
  rects: PdfRect[];
}

/** Sentences set in lines on pages, and where each one is. */
function set(sentences: readonly Sentence[], cjk = false): { pages: TextItemRect[][]; at: Map<number, Placed> } {
  const lines: Array<{ text: string; parts: Array<{ id: number; from: number; to: number }> }> = [{ text: "", parts: [] }];
  const add = (id: number, word: string) => {
    let line = lines[lines.length - 1]!;
    const gap = line.text && !cjk ? " " : "";
    if (line.text.length + gap.length + word.length > (cjk ? 40 : WIDTH)) lines.push((line = { text: "", parts: [] }));
    const from = line.text ? line.text.length + gap.length : 0;
    line.text += (line.text ? gap : "") + word;
    const last = line.parts[line.parts.length - 1];
    if (last?.id === id) last.to = line.text.length;
    else line.parts.push({ id, from, to: line.text.length });
  };
  for (const s of sentences) for (const word of cjk ? [...s.text] : s.text.split(" ")) add(s.id, word);
  const pages: TextItemRect[][] = [];
  const at = new Map<number, Placed>();
  const em = cjk ? 11 : EM;
  lines.forEach((line, i) => {
    const page = Math.floor(i / LINES);
    const y = 740 - (i % LINES) * 16;
    (pages[page] ??= []).push({ text: line.text, rect: { x: 72, y, width: line.text.length * em, height: 11 } });
    for (const { id, from, to } of line.parts) {
      const rect = { x: 72 + from * em, y: 792 - y - 11, width: (to - from) * em, height: 11 };
      const known = at.get(id);
      if (!known) at.set(id, { page: page + 1, rects: [rect] });
      else if (known.page === page + 1) known.rects.push(rect);
      else at.set(id, { page: 0, rects: known.rects }); // over a page's end: no mark is on both
    }
  });
  return { pages, at };
}

let version = 0;
/** The file as it is now, opened: its marks read and brought to their words. */
async function open(sentences: readonly Sentence[], cjk = false, name = `v${(version += 1)}`) {
  const laid = set(sentences, cjk);
  pdf.pages = laid.pages;
  docCache.set({
    path: PATH, name: "agreement.pdf", kind: "pdf", totalPages: laid.pages.length, stamp: `s-${name}`, identity: `id-${name}`,
    pages: laid.pages.map((p, i) => ({ page: i + 1, text: p.map((l) => l.text).join("\n"), source: "native" as const })),
  });
  await Marks.loadMarks(PATH, `id-${name}`, `s-${name}`);
  await locateMarks(PATH);
  return { ...laid, stamp: `s-${name}`, name };
}
type Opened = Awaited<ReturnType<typeof open>>;

function mark(v: Opened, s: Sentence, note = ""): Marks.Mark {
  const at = v.at.get(s.id)!;
  return Marks.addMark(PATH, { ...at, text: s.text, note, stamp: v.stamp })!;
}
const now = (id: string) => Marks.getMarks(PATH).find((m) => m.id === id)!;
const lost = (v: Opened, id: string) => now(id).stamp !== v.stamp;
/** On this sentence: its page, a rectangle a line, each over the sentence's own part of that line. */
function isOn(m: Marks.Mark, at: Placed | undefined): boolean {
  return Boolean(at) && m.page === at!.page && m.rects.length === at!.rects.length &&
    m.rects.every((r, i) => Math.abs(r.y - at!.rects[i]!.y) < 2 && Math.abs(r.x - at!.rects[i]!.x) < 25 && Math.abs(r.width - at!.rects[i]!.width) < 30);
}

const WORDS = "the buyer seller shall pay deliver notice within thirty days of any breach under this agreement goods invoice late interest accrues monthly unless waived in writing by either party".split(" ");
function sentence(id: number): Sentence {
  let seed = id * 7919 + 13;
  const next = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  return { id, text: `Clause ${id} ${Array.from({ length: 9 + next(9) }, () => WORDS[next(WORDS.length)]).join(" ")}.` };
}
const contract = (n = 200) => Array.from({ length: n }, (_, i) => sentence(i + 1));

beforeEach(() => {
  store.reset();
  pdf.view = [0, 0, 612, 792];
  pdf.pictures.clear();
  pdf.content = null;
  Marks.__resetMarkStoreForTests();
  __resetMarkLocateForTests();
  docCache.clear();
});

describe("marks in a new version of the file", () => {
  it("follow their sentence down the page and to another, over the words and not the lines", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const [a, b] = [mark(v1, doc[10]!, "mine"), mark(v1, doc[150]!)];
    const v2 = await open([...contract(230).slice(200), ...doc]);
    expect(v2.at.get(doc[150]!.id)!.page).not.toBe(v1.at.get(doc[150]!.id)!.page);
    for (const m of [a, b]) {
      expect(lost(v2, m.id)).toBe(false);
      expect(isOn(now(m.id), v2.at.get(m === a ? 11 : 151))).toBe(true);
    }
    expect(now(a.id).note).toBe("mine");
  });

  it("stay as they are, and are said to be lost, when their sentence was edited or taken out", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const [edited, gone, kept] = [mark(v1, doc[20]!), mark(v1, doc[60]!), mark(v1, doc[61]!)];
    const v2 = await open(doc.filter((s) => s.id !== 61).map((s) => (s.id === 21 ? { ...s, text: s.text.replace("Clause 21", "Clause 21 always") } : s)));
    expect([lost(v2, edited.id), lost(v2, gone.id), lost(v2, kept.id)]).toEqual([true, true, false]);
    expect(now(edited.id)).toMatchObject({ page: edited.page, rects: edited.rects, text: edited.text });
    expect(isOn(now(kept.id), v2.at.get(62))).toBe(true);
  });

  it("are put back on their words where 55 read a page's words a line too low (56.0)", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const [moved, right] = [mark(v1, doc[10]!, "mine"), mark(v1, doc[20]!)];
    const v2 = await open([sentence(500), ...doc], false, "web");
    const words = v2.at.get(11)!.rects;
    // As 55 left them: the first a line's height under its words. So is one of the assistant's.
    const low = (rects: PdfRect[]) => rects.map((r) => ({ ...r, y: r.y + r.height }));
    Marks.redrawMarks(PATH, v2.stamp, new Map([[moved.id, low(now(moved.id).rects)]]));
    const shown = Marks.addMark(PATH, { ...v2.at.get(31)!, rects: low(v2.at.get(31)!.rects), text: doc[30]!.text, stamp: v2.stamp, origin: "assistant" })!;
    // And the reader's own, drawn where they said.
    const own = Marks.addMark(PATH, { ...v2.at.get(41)!, rects: low(v2.at.get(41)!.rects), text: doc[40]!.text, stamp: v2.stamp })!;
    await Marks.flushMarks();
    Marks.__resetMarkStoreForTests();
    __resetMarkLocateForTests();
    await open([sentence(500), ...doc], false, "web");
    expect(isOn(now(moved.id), { page: v2.at.get(11)!.page, rects: words })).toBe(true);
    expect(isOn(now(shown.id), v2.at.get(31))).toBe(true);
    expect(isOn(now(right.id), v2.at.get(21))).toBe(true);
    expect(now(own.id).rects).toEqual(own.rects);
    expect(now(moved.id)).toMatchObject({ note: "mine", stamp: v2.stamp });
  });

  it("made before 60.0 beside a word of a justified line, are found and put on its letters", async () => {
    const show = async (lines: string[], name: string) => {
      const items = lines.map((text, i) => ({ text, rect: { x: 72, y: 700 - i * 14, width: 200, height: 11 } }));
      pdf.pages = [items];
      // The last word is set at 56 to 66 hundredths of its line, and the even spread has it at the end.
      const at = [0, 100, 200, 300, 400, 5600, 5900, 6200, 6600];
      pdf.content = { styles: {}, lang: null, items: items.map(({ text: str, rect: r }) => ({ str, dir: "ltr", transform: [11, 0, 0, 11, r.x, r.y], width: 200, height: 11, fontName: "f", hasEOL: true, at })) };
      docCache.set({ path: PATH, name: "a.pdf", kind: "pdf", totalPages: 1, stamp: `s-${name}`, identity: `id-${name}`, pages: [{ page: 1, text: lines.join("\n"), source: "native" }] });
      await Marks.loadMarks(PATH, `id-${name}`, `s-${name}`);
      await locateMarks(PATH);
    };
    const beside = (text: string, line: number, stamp: string) => Marks.addMark(PATH, { page: 1, text, rects: [{ x: 197, y: 81 + line * 14, width: 75, height: 11 }], stamp })!;
    const lines = ["late fee", "paid sum", "each sum"];
    await show(lines, "j1");
    // One of a word that is there once, and nothing kept of where it stood; one of a word that is there twice, told by its place.
    const once = beside("fee", 0, "s-j1");
    await show(lines, "j2");
    expect(now(once.id)).toMatchObject({ stamp: "s-j2", rects: [{ x: 184, width: 20 }] });
    const twice = beside("sum", 2, "s-j2");
    await locateMarks(PATH);
    expect(now(twice.id).around).toMatchObject({ before: "latefeepaidsumeach", many: true });
  });

  it("follow their words when the page is cropped anew, though not a word of it moved", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const m = mark(v1, doc[10]!);
    // A figure's box, with no words to find it by.
    const box = Marks.addMark(PATH, { page: 1, rects: [{ x: 300, y: 500, width: 80, height: 60 }], text: "", note: "", stamp: v1.stamp, kind: "region" })!;
    await locateMarks(PATH);
    pdf.view = [36, 0, 612, 742];
    const v2 = await open(doc);
    const was = v2.at.get(11)!;
    expect(lost(v2, m.id)).toBe(false);
    expect(isOn(now(m.id), { ...was, rects: was.rects.map((r) => ({ ...r, x: r.x - 36, y: r.y - 50 })) })).toBe(true);
    expect(lost(v2, box.id)).toBe(true);
  });

  it("in columns read line across line, follow the column, and are lost when a line was put between", async () => {
    const left = ["The buyer shall settle every", "invoice within thirty days of", "the date on which it is sent."];
    const right = ["Goods remain with the seller", "until they are paid for, and", "the risk passes on delivery."];
    const show = async (rows: string[][], name: string) => {
      const items = rows.flatMap((row, i) => row.map((text, c) => ({ text, rect: { x: 72 + c * 250, y: 700 - i * 14, width: text.length * EM, height: 11 } })));
      pdf.pages = [items];
      docCache.set({ path: PATH, name: "a.pdf", kind: "pdf", totalPages: 1, stamp: `s-${name}`, identity: `id-${name}`, pages: [{ page: 1, text: items.map((i) => i.text).join("\n"), source: "native" }] });
      await Marks.loadMarks(PATH, `id-${name}`, `s-${name}`);
      await locateMarks(PATH);
    };
    const rows = left.map((l, i) => [l, right[i]!]);
    await show(rows, "c1");
    const m = Marks.addMark(PATH, { page: 1, text: left.join(" "), rects: left.map((l, i) => ({ x: 72, y: 81 + i * 14, width: l.length * EM, height: 11 })), stamp: "s-c1" })!;
    await show([["A new heading"], ...rows], "c2");
    expect(now(m.id)).toMatchObject({ stamp: "s-c2" });
    expect(now(m.id).rects.map((r) => r.y)).toEqual([95, 109, 123]);
    await show([rows[0]!, ["and pay or dispute each", "in every such case"], rows[1]!, rows[2]!], "c3");
    expect(now(m.id).stamp).toBe("s-c2");
  });

  it("in columns ten points apart follow their sentence, whichever order the file has the lines in (56.0)", async () => {
    const left = ["The buyer settles each", "invoice within thirty", "days of its date, and", "pays interest on what", "is late at the rate a", "bank of issue has set"];
    const right = ["The goods remain with", "the seller until they", "are paid for in whole", "and the risk of a loss", "passes to the buyer as", "they leave the store."];
    const show = async (name: string, dy: number, across: boolean) => {
      const run = (lines: string[], x: number) => lines.map((text, i) => ({ text, rect: { x, y: 700 - dy - i * 14, width: 230, height: 11 } }));
      const [l, r] = [run(left, 72), run(right, 312)];
      pdf.pages = [[...(dy ? [{ text: "A heading put in", rect: { x: 72, y: 740, width: 90, height: 11 } }] : []), ...(across ? l.flatMap((x, i) => [x, r[i]!]) : [...l, ...r])]];
      docCache.set({ path: PATH, name: "a.pdf", kind: "pdf", totalPages: 1, stamp: `s-${name}`, identity: `id-${name}`, pages: [{ page: 1, text: "", source: "native" }] });
      await Marks.loadMarks(PATH, `id-${name}`, `s-${name}`);
      await locateMarks(PATH);
    };
    for (const across of [true, false]) {
      await show(`n1 ${across}`, 0, across);
      const marks = [left, right].map((lines, c) => Marks.addMark(PATH, { page: 1, text: lines.slice(0, 4).join(" "), rects: lines.slice(0, 4).map((_, i) => ({ x: 72 + c * 240, y: 81 + i * 14, width: 230, height: 11 })), stamp: `s-n1 ${across}` })!);
      await locateMarks(PATH);
      await show(`n2 ${across}`, 20, across);
      expect(marks.map((m) => now(m.id).rects.map((r) => [r.x, r.y]))).toEqual([72, 312].map((x) => [101, 115, 129, 143].map((y) => [x, y])));
    }
  });

  it("with a box for each space of a justified line, know their page again (56.0)", async () => {
    const words = ["The", "deposit", "is", "returned", "when", "the", "lease", "ends", "and", "the", "keys", "are", "handed", "back", "to", "the", "landlord", "in", "person."];
    const runs = words.map((text, i) => ({ text, rect: { x: 72 + (i % 7) * 60, y: 700 - Math.floor(i / 7) * 14, width: 52, height: 11 } }));
    pdf.pages = [runs];
    docCache.set({ path: PATH, name: "a.pdf", kind: "pdf", totalPages: 1, stamp: "s-j", identity: "id-j", pages: [{ page: 1, text: "", source: "native" }] });
    await Marks.loadMarks(PATH, "id-j", "s-j");
    const boxes = runs.slice(0, 7).flatMap(({ rect: r }) => [{ x: r.x, y: 81, width: 52, height: 11 }, { x: r.x + 52, y: 81, width: 8, height: 11 }]);
    const m = Marks.addMark(PATH, { page: 1, text: words.slice(0, 7).join(" "), rects: boxes, stamp: "s-j" })!;
    await locateMarks(PATH);
    expect(now(m.id).around?.page).toBeTruthy();
  });

  it("of two parties signing side by side, never pass from one to the other (56.0)", async () => {
    const run = (text: string, x: number, y: number) => ({ text, rect: { x, y, width: text.length * EM, height: 11 } });
    const cells = [["Seller: Harbour Supply Ltd", "Buyer: Northfield Medical Devices Ltd"], ["Authorised by: ______", "Authorised by: ______"]];
    const show = async (name: string, byRow: boolean, y: number) => {
      const at = (r: number, c: number) => run(cells[r]![c]!, 72 + c * 230, y - r * 16);
      pdf.pages = [byRow ? [at(0, 0), at(0, 1), at(1, 0), at(1, 1)] : [at(0, 0), at(1, 0), at(0, 1), at(1, 1)]];
      docCache.set({ path: PATH, name: "a.pdf", kind: "pdf", totalPages: 1, stamp: `s-${name}`, identity: `id-${name}`, pages: [{ page: 1, text: "", source: "native" }] });
      await Marks.loadMarks(PATH, `id-${name}`, `s-${name}`);
      await locateMarks(PATH);
    };
    await show("g1", false, 700);
    const from = 302 + "Buyer: Northfield ".length * EM;
    const m = Marks.addMark(PATH, { page: 1, text: "Medical Devices Ltd Authorised by", rects: [{ x: from, y: 81, width: 95, height: 11 }, { x: 302, y: 97, width: 65, height: 11 }], stamp: "s-g1" })!;
    await locateMarks(PATH);
    await show("g2", true, 600);
    // Read row by row the seller's line comes next: lost, not on the seller's.
    expect(now(m.id).stamp).toBe("s-g1");
    await show("g3", false, 600);
    expect(now(m.id)).toMatchObject({ stamp: "s-g3", rects: [{ y: 181 }, { x: 302, y: 197 }] });
  });

  it("are lost when a word was put among their lines, wherever it is in the file", async () => {
    const lines = ["The buyer shall pay the full", "purchase price to the seller", "within thirty days of the sale."];
    const run = (text: string, x: number, y: number) => ({ text, rect: { x, y, width: text.length * EM, height: 11 } });
    const show = async (name: string, dy: number, extra: TextItemRect[]) => {
      pdf.pages = [[...(dy ? [run("A new heading over all of it", 72, 740)] : []), ...lines.map((l, i) => run(l, 100, 700 - dy - i * 20)), ...extra]];
      docCache.set({ path: PATH, name: "a.pdf", kind: "pdf", totalPages: 1, stamp: `s-${name}`, identity: `id-${name}`, pages: [{ page: 1, text: lines.join("\n"), source: "native" }] });
      await Marks.loadMarks(PATH, `id-${name}`, `s-${name}`);
      await locateMarks(PATH);
    };
    for (const [name, extra, gone] of [
      ["between two lines", run("not", 160, 670), true],
      ["at a line's end", run("not", 100 + lines[0]!.length * EM + 3, 680), true],
      ["before a line", run("not", 82, 660), true],
      ["in the next column", run("not", 330, 670), false],
      ["under them all", run("not", 100, 600), false],
    ] as const) {
      await show(`${name} 1`, 0, []);
      const m = Marks.addMark(PATH, { page: 1, text: lines.join(" "), rects: lines.map((l, i) => ({ x: 100, y: 81 + i * 20, width: l.length * EM, height: 11 })), stamp: `s-${name} 1` })!;
      await locateMarks(PATH);
      await show(`${name} 2`, 20, [extra]);
      expect([name, now(m.id).stamp !== `s-${name} 2`]).toEqual([name, gone]);
    }
  });

  it("are found where a word stood among their lines all along, and a dash before a number is no sign", async () => {
    const run = (text: string, x: number, y: number) => ({ text, rect: { x, y, width: text.length * EM, height: 11 } });
    // As some tools write a page: the words in bold after all the others.
    const page = (dy: number) => [run("7 A recipient", 100, 700 - dy), run("retry within 10", 210, 700 - dy), run("-", 290, 700 - dy), run("13 seconds of the failure.", 300, 700 - dy), run("MUST", 172, 700 - dy)];
    const show = async (name: string, items: TextItemRect[]) => {
      pdf.pages = [items];
      docCache.set({ path: PATH, name: "a.pdf", kind: "pdf", totalPages: 1, stamp: `s-${name}`, identity: `id-${name}`, pages: [{ page: 1, text: items.map((i) => i.text).join(" "), source: "native" }] });
      await Marks.loadMarks(PATH, `id-${name}`, `s-${name}`);
      await locateMarks(PATH);
    };
    await show("bold 1", page(0));
    const m = Marks.addMark(PATH, { page: 1, text: "\u2014 7 A recipient retry within 10 - 13 seconds of the failure.", rects: [{ x: 100, y: 81, width: 330, height: 11 }], stamp: "s-bold 1" })!;
    await locateMarks(PATH);
    await show("bold 2", page(40));
    expect(now(m.id).stamp).toBe("s-bold 2");
    await show("bold 3", page(60).map((i) => (i.text === "MUST" ? { ...i, text: "MAY" } : i)));
    expect(now(m.id).stamp).toBe("s-bold 2");
  });

  it("a mark longer than the words kept of it is not cut short: it stays whole, or is lost", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const lines = v1.pages[0]!.slice(2, 38);
    const text = lines.map((l) => l.text).join(" ");
    expect(text.length).toBeGreaterThan(Marks.MAX_MARK_TEXT);
    const rects = lines.map((l) => ({ x: 72, y: 792 - l.rect.y - 11, width: l.rect.width, height: 11 }));
    const m = Marks.addMark(PATH, { page: 1, text, rects, stamp: v1.stamp })!;
    await locateMarks(PATH);
    const v2 = await open([...doc, sentence(900)]);
    expect([lost(v2, m.id), now(m.id).rects.length]).toEqual([false, lines.length]);
    const v3 = await open([sentence(901), ...doc]);
    expect([lost(v3, m.id), now(m.id).rects.length]).toEqual([true, lines.length]);
  });

  it("tell a repeated sentence from the same one elsewhere, and are lost when it is the one taken out", async () => {
    const doc = contract();
    const twice = "The Supplier shall notify the Customer in writing without undue delay.";
    doc[30] = { id: 31, text: twice };
    doc[90] = { id: 91, text: twice };
    const v1 = await open(doc);
    const [first, second] = [mark(v1, doc[30]!), mark(v1, doc[90]!)];
    await locateMarks(PATH);
    const v2 = await open([sentence(500), ...doc]);
    expect(isOn(now(first.id), v2.at.get(31))).toBe(true);
    expect(isOn(now(second.id), v2.at.get(91))).toBe(true);
    const v3 = await open(doc.filter((s) => s.id !== 31));
    expect(lost(v3, first.id)).toBe(true);
    expect(isOn(now(second.id), v3.at.get(91))).toBe(true);
  });

  it("do not guess between repeated sentences when nothing was kept of where they stood", async () => {
    const doc = contract();
    doc[30] = { id: 31, text: "The Supplier shall notify the Customer in writing without undue delay." };
    doc[90] = { ...doc[30]!, id: 91 };
    const v1 = await open(doc);
    const m = mark(v1, doc[30]!);
    const v2 = await open([sentence(500), sentence(501), ...doc]);
    expect(lost(v2, m.id)).toBe(true);
    expect(now(m.id).rects).toEqual(m.rects);
  });

  it("a word or two moves only with what stood around it, never to the word elsewhere", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const at = v1.at.get(41)!;
    const add = (text: string, from: number) =>
      Marks.addMark(PATH, { page: at.page, rects: [{ ...at.rects[0]!, x: at.rects[0]!.x + from * EM, width: text.length * EM }], text, stamp: v1.stamp })!;
    const first = add("Clause 41", 0);
    await locateMarks(PATH);
    const unread = add("Clause 4", 0);
    const v2 = await open([sentence(500), ...doc]);
    expect(lost(v2, first.id)).toBe(false);
    expect(now(first.id).rects[0]!.y).toBeCloseTo(v2.at.get(41)!.rects[0]!.y, 0);
    expect(lost(v2, unread.id)).toBe(true);
    const v3 = await open(doc.filter((s) => s.id !== 41));
    expect(lost(v3, first.id)).toBe(true);
  });

  it("a number is not found in a longer one, nor without its sign", async () => {
    const doc = contract();
    doc[40] = { id: 41, text: "The margin for the second period of the term is -5" };
    doc[41] = { id: 42, text: "and nothing else applies to it." };
    const v1 = await open(doc);
    const m = mark(v1, doc[40]!);
    await locateMarks(PATH);
    for (const text of ["The margin for the second period of the term is -50", "The margin for the second period of the term is 5"]) {
      const v = await open(doc.map((s) => (s.id === 41 ? { ...s, text } : s)));
      expect(lost(v, m.id)).toBe(true);
    }
  });

  it("an amount that turned negative is not the one marked, and a negative one is found as it is", async () => {
    const say = (start: string) => ({ id: 41, text: `${start} percent of the purchase price is held back until the audit is done.` });
    const doc = contract();
    for (const [was, is, gone] of [["5", "-5", true], ["-5", "5", true], ["-5", "-5", false], ["$5", "-$5", true], ["5", "3-5", true], ["3-5", "3-5", false]] as const) {
      const before = doc.map((s) => (s.id === 41 ? say(was) : s));
      const m = mark(await open(before), before[40]!);
      await locateMarks(PATH);
      const v = await open([...contract(205).slice(200), ...doc.map((s) => (s.id === 41 ? say(is) : s))]);
      expect([was, is, lost(v, m.id)]).toEqual([was, is, gone]);
    }
  });

  it("a sign or a digit put against the words in a run of its own changes them, a footnote's number does not", async () => {
    const run = (text: string, x: number, y = 700, height = 11) => ({ text, rect: { x, y, width: text.length * EM, height } });
    const words = { id: 41, text: "5 percent of the purchase price is held back until the year 2020" };
    const doc = contract().map((s) => (s.id === 41 ? words : s));
    const end = 100 + words.text.length * EM;
    const versions: Array<[string, TextItemRect[], boolean]> = [
      ["sign", [run("-", 95), run(words.text, 100)], true],
      ["digit", [run("1", 95), run(words.text, 100)], true],
      ["digits and a point", [run("1", 90), run(".", 95), run(words.text, 100)], true],
      ["digit after", [run(words.text, 100), run("5", end)], true],
      ["digit, last in the file", [run(words.text, 100), run("Then:", 72, 600), run("1", 95)], true],
      ["another column", [run("1", 60), run(words.text, 100)], false],
      ["footnote", [run(words.text, 100), run("5", end, 704, 6)], false],
    ];
    for (const [name, runs, gone] of versions) {
      const m = mark(await open(doc), words);
      await locateMarks(PATH);
      pdf.pages = [[run("Now:", 72, 740), ...runs]];
      docCache.set({ path: PATH, name: "agreement.pdf", kind: "pdf", totalPages: 1, stamp: name, identity: name, pages: [{ page: 1, text: words.text, source: "native" }] });
      await Marks.loadMarks(PATH, name, name);
      await locateMarks(PATH);
      expect([name, now(m.id).stamp !== name]).toEqual([name, gone]);
    }
  });

  it("whatever is changed in the marked words or joined to them, they are not the same", async () => {
    const words = "eligible for 1.5 million dollars, or 20% of the sale, if notice (in writing) is given before 3/4/2024";
    const doc = contract().map((x) => (x.id === 41 ? { id: 41, text: words } : x));
    const kept: string[] = [];
    for (const [was, is] of [
      ["1.5", "15"], ["1.5", "1,5"], ["1.5", ".15"], ["1.5", "-1.5"], ["1.5", "$1.5"], ["20%", "20"], ["20%", "~20%"], ["20%", "<20%"], ["3/4/2024", "34/2024"],
      ["eligible", "ineligible"], ["eligible", "non-eligible"], ["2024", "2024b"], ["2024", "2024.5"], ["2024", "2024%"], ["2024", "2024 000"], ["2024", "2024-2025"],
    ] as const) {
      const m = mark(await open(doc), doc[40]!);
      await locateMarks(PATH);
      const v = await open([...contract(205).slice(200), ...doc.map((x) => (x.id === 41 ? { id: 41, text: words.replace(was, is) } : x))]);
      if (!lost(v, m.id)) kept.push(`${was} -> ${is}`);
    }
    expect(kept).toEqual([]);
  });

  it("a mark that began or ended inside a word is found by the rest of that word", async () => {
    const at = (text: string) => contract().map((x) => (x.id === 41 ? { id: 41, text } : x));
    for (const [text, now2, gone] of [
      ["ineligible for payment under the terms of this agreement", "ineligible for payment under the terms of this agreement", false],
      ["ineligible for payment under the terms of this agreement", "reeligible for payment under the terms of this agreement", true],
      ["terms\u2014eligible for payment under the terms of this agreement", "clauses\u2014eligible for payment under the terms of this agreement", false],
    ] as const) {
      const v1 = await open(at(text));
      const where = v1.at.get(41)!;
      const m = Marks.addMark(PATH, { ...where, text: text.slice(text.indexOf("eligible"), -4), note: "", stamp: v1.stamp })!;
      await locateMarks(PATH);
      const v2 = await open([...contract(205).slice(200), ...at(now2)]);
      expect([text, now2, lost(v2, m.id)]).toEqual([text, now2, gone]);
    }
  });

  it("are measured anew when the words are set wider in the same places", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const m = mark(v1, doc[10]!);
    await locateMarks(PATH);
    const wide = set(doc);
    pdf.pages = wide.pages.map((page) => page.map((l) => ({ ...l, rect: { ...l.rect, width: l.rect.width * 1.5 } })));
    docCache.set({ ...docCache.get(PATH)!, stamp: "s-wide", identity: "id-wide" });
    await Marks.loadMarks(PATH, "id-wide", "s-wide");
    await locateMarks(PATH);
    expect(now(m.id).stamp).toBe("s-wide");
    expect(now(m.id).rects[0]!.width).toBeGreaterThan(v1.at.get(11)!.rects[0]!.width * 1.3);
  });

  it("work in Chinese, where a line has no spaces", async () => {
    const zh = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, text: `第${i + 1}条乙方应当在收到通知后${(i * 7) % 60}日内向甲方支付相应的款项并承担由此产生的全部费用。` }));
    const v1 = await open(zh, true);
    const m = mark(v1, zh[50]!);
    const v2 = await open([{ id: 900, text: "本协议由双方于二〇二六年签订并自签字之日起生效。" }, ...zh], true);
    expect(isOn({ ...now(m.id), rects: now(m.id).rects }, v2.at.get(51))).toBe(true);
    const v3 = await open(zh.map((s) => (s.id === 51 ? { ...s, text: s.text.replace("支付", "退还") } : s)), true);
    expect(lost(v3, m.id)).toBe(true);
  });

  it("go back exactly where they were with the version they were drawn on, unplaced ones too", async () => {
    const doc = contract();
    const v1 = await open(doc, false, "one");
    const [a, b] = [mark(v1, doc[10]!), mark(v1, doc[190]!)];
    const box = Marks.addMark(PATH, { page: 2, rects: [{ x: 100, y: 100, width: 200, height: 150 }], text: "", kind: "region", stamp: v1.stamp })!;
    // The second loses its page as well as its words.
    const v2 = await open([sentence(500), ...doc.slice(0, 60)]);
    expect([lost(v2, a.id), lost(v2, b.id), lost(v2, box.id)]).toEqual([false, true, true]);
    expect(now(b.id).page).toBe(v2.pages.length);
    await Marks.flushMarks();
    Marks.__resetMarkStoreForTests();
    const back = await open(doc, false, "one");
    for (const m of [a, b, box]) expect(now(m.id)).toMatchObject({ page: m.page, rects: m.rects, stamp: back.stamp, identity: "id-one" });
  });

  it("are where they were on a copy of the older version kept under another name", async () => {
    const doc = contract();
    const v1 = await open(doc, false, "kept");
    const m = mark(v1, doc[10]!, "mine");
    const v2 = await open([sentence(500), ...doc]);
    await Marks.flushMarks();
    const copied = await Marks.loadMarks("/docs/agreement-v1.pdf", "id-kept", "s-copy");
    expect(copied).toMatchObject([{ note: "mine", page: m.page, rects: m.rects, stamp: "s-copy" }]);
    expect(now(m.id).stamp).toBe(v2.stamp);
  });

  it("Undo after a move takes back the edit, not the move", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const [a, b] = [mark(v1, doc[10]!), mark(v1, doc[20]!)];
    Marks.removeMark(PATH, b.id);
    const v2 = await open([sentence(500), sentence(501), ...doc]);
    Marks.setMarkNote(PATH, a.id, "said later");
    expect(Marks.undoMarkChange(PATH)).toBe(true);
    expect(now(a.id)).toMatchObject({ note: "", stamp: v2.stamp });
    expect(isOn(now(a.id), v2.at.get(11))).toBe(true);
    // The one deleted before the change comes back, and is looked for then.
    expect(Marks.undoMarkChange(PATH)).toBe(true);
    await locateMarks(PATH);
    expect(isOn(now(b.id), v2.at.get(21))).toBe(true);
  });

  it("the assistant's marks move too, and a box follows the words that fill it", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const at = v1.at.get(11)!;
    // `show` marks whole lines.
    const theirs = Marks.addMark(PATH, { page: at.page, rects: at.rects.map((r) => ({ ...r, x: 72, width: 400 })), text: doc[10]!.text, origin: "assistant", stamp: v1.stamp })!;
    const line = v1.pages[0]!.slice(20, 26);
    const box = Marks.addMark(PATH, { page: 1, rects: [{ x: 60, y: 792 - line[0]!.rect.y - 17, width: 440, height: 105 }], text: line.map((l) => l.text).join("\n"), kind: "region", stamp: v1.stamp })!;
    const v2 = await open([{ id: 900, text: Array.from({ length: 5 }, () => "x".repeat(80)).join(" ") }, ...doc]);
    // Lines break differently after an insertion that is no whole number of them; this one is.
    expect(isOn(now(theirs.id), v2.at.get(11))).toBe(true);
    expect(now(box.id)).toMatchObject({ stamp: v2.stamp, page: 1, rects: [{ x: 60, width: 440, height: 105 }] });
    expect(Math.abs(now(box.id).rects[0]!.y - box.rects[0]!.y - 80)).toBeLessThan(4);
  });

  describe("a box on a figure (57.0)", () => {
    const figure = (v: Opened, page = 1, text = "") =>
      Marks.addMark(PATH, { page, rects: [{ x: 60, y: 60, width: 440, height: 200 }], text, kind: "region", stamp: v.stamp })!;
    const bare = (n: number): TextItemRect[][] => Array.from({ length: n }, () => []);
    const openBare = async (n: number, picture: string) => {
      const name = `v${(version += 1)}`;
      pdf.pages = bare(n);
      pdf.pictures = new Map(Array.from({ length: n }, (_, i) => [i + 1, `${picture}${i + 1}`]));
      docCache.set({ path: PATH, name: "agreement.pdf", kind: "pdf", totalPages: n, stamp: `s-${name}`, identity: `id-${name}`, pages: bare(n).map((_, i) => ({ page: i + 1, text: "", source: "native" as const })) });
      await Marks.loadMarks(PATH, `id-${name}`, `s-${name}`);
      await locateMarks(PATH);
      return { pages: pdf.pages, at: new Map<number, Placed>(), stamp: `s-${name}`, name };
    };

    it("stays when its page is there and the figure looks the same, on another page too", async () => {
      const doc = contract();
      pdf.pictures.set(3, "a chart");
      const v1 = await open(doc);
      const m = figure(v1, 3);
      await locateMarks(PATH);
      const v2 = await open(doc);
      expect(now(m.id)).toMatchObject({ page: 3, rects: m.rects, stamp: v2.stamp, kind: "region" });
      // A page put in front, of the size of one: every page after it is there as it was.
      const first = Array.from({ length: 40 }, (_, i) => ({ id: 900 + i, text: `${String(900 + i)} ${"x".repeat(75)}` }));
      pdf.pictures = new Map([[3, "something else"], [4, "a chart"]]);
      const v3 = await open([...first, ...doc]);
      expect(now(m.id)).toMatchObject({ page: 4, rects: m.rects, stamp: v3.stamp });
    });

    it("is unplaced when the figure looks different, though the words around it are the same", async () => {
      const doc = contract();
      pdf.pictures.set(1, "a chart");
      const v1 = await open(doc);
      const m = figure(v1);
      await locateMarks(PATH);
      pdf.pictures.set(1, "a chart with the numbers put right");
      const v2 = await open(doc);
      expect(lost(v2, m.id)).toBe(true);
      expect(now(m.id)).toMatchObject({ page: 1, rects: m.rects });
      // And found again in the version that has it.
      pdf.pictures.set(1, "a chart");
      expect(lost(await open(doc), m.id)).toBe(false);
    });

    it("is unplaced when its page was rewritten around it", async () => {
      const doc = contract();
      pdf.pictures.set(1, "a chart");
      const v1 = await open(doc);
      const m = figure(v1);
      await locateMarks(PATH);
      expect(lost(await open([sentence(500), ...doc]), m.id)).toBe(true);
    });

    it("on a page without text stays only with the same picture at the same page of as many", async () => {
      const v1 = await openBare(3, "scan");
      const m = figure(v1, 2);
      await locateMarks(PATH);
      const v2 = await openBare(3, "scan");
      expect(lost(v2, m.id)).toBe(false);
      expect(lost(await openBare(4, "scan"), m.id)).toBe(true);
      expect(lost(await openBare(3, "other"), m.id)).toBe(true);
    });

    it("drawn before 57 is known by its picture from the next time its own version is open; each is drawn once", async () => {
      const doc = contract();
      const v1 = await open(doc);
      const m = figure(v1, 1, v1.pages[0]![0]!.text);
      await locateMarks(PATH); // no picture could be had
      expect(now(m.id).around?.picture).toBeUndefined();
      pdf.pictures.set(1, "a chart");
      __resetMarkLocateForTests();
      await locateMarks(PATH);
      expect(now(m.id).around?.picture).toBeTruthy();
      const drawn = pdf.drawn;
      await locateMarks(PATH);
      expect(pdf.drawn).toBe(drawn);
      expect(lost(await open(doc), m.id)).toBe(false);
    });
  });

  it("a box on a figure is unplaced in a new version when nothing says the figure is the same", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const box = (text: string) => Marks.addMark(PATH, { page: 1, rects: [{ x: 60, y: 60, width: 440, height: 200 }], text, kind: "region", stamp: v1.stamp })!;
    // With no words, and with one line of them above it.
    const [bare, titled] = [box(""), box(v1.pages[0]![0]!.text)];
    const m = mark(v1, doc[10]!);
    await locateMarks(PATH);
    const v2 = await open(doc);
    expect([lost(v2, bare.id), lost(v2, titled.id), lost(v2, m.id)]).toEqual([true, true, false]);
  });

  it("a mark on words read in a figure needs them there still, though the page's own have not changed", async () => {
    const doc = contract().slice(0, 40);
    const label = (text: string) => [{ text, rect: { x: 150, y: 60, width: text.length * EM, height: 11 } }];
    const said = "Tank pressure 40 bar at the inlet";
    const show = async (figure: TextItemRect[]) => {
      figures.pages = new Map([[1, figure]]);
      const v = await open(doc);
      forgetBook(PATH); // as when a figure has been read
      await locateMarks(PATH);
      return v;
    };
    try {
      const v1 = await show(label(said));
      const m = Marks.addMark(PATH, { page: 1, text: said, rects: [{ x: 150, y: 792 - 71, width: said.length * EM, height: 11 }], stamp: v1.stamp })!;
      const own = mark(v1, doc[3]!);
      await locateMarks(PATH);
      const v2 = await show(label(said));
      expect([lost(v2, m.id), lost(v2, own.id)]).toEqual([false, false]);
      const v3 = await show([]);
      expect([lost(v3, m.id), lost(v3, own.id)]).toEqual([true, false]);
      const v4 = await show(label("Tank pressure 90 bar at the inlet"));
      expect([lost(v4, m.id), lost(v4, own.id)]).toEqual([true, false]);
      const v5 = await show(label(said));
      expect(lost(v5, m.id)).toBe(false);
    } finally {
      figures.pages = new Map();
    }
  });

  it("a mark on a scan is found once OCR has read its page, and not before", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const m = mark(v1, doc[100]!);
    await locateMarks(PATH);
    const laid = set([sentence(500), ...doc]);
    pdf.pages = [];
    const scan = (read: number) =>
      docCache.set({
        path: PATH, name: "a.pdf", kind: "pdf", totalPages: laid.pages.length, stamp: "s-scan", identity: "id-scan",
        pages: laid.pages.map((p, i) => ({ page: i + 1, text: i < read ? p.map((l) => l.text).join("\n") : "", source: "ocr" as const })),
      });
    const target = laid.at.get(101)!;
    expect(target.page).toBeGreaterThan(1);
    ocr.pages.clear();
    scan(0);
    await Marks.loadMarks(PATH, "id-scan", "s-scan");
    await locateMarks(PATH);
    for (let page = 1; page <= target.page; page += 1) {
      expect(now(m.id)).toMatchObject({ stamp: v1.stamp, rects: m.rects });
      ocr.pages.set(page, laid.pages[page - 1]!);
      scan(page);
      await locateMarks(PATH);
    }
    expect(now(m.id).stamp).toBe("s-scan");
    expect(isOn(now(m.id), target)).toBe(true);
    ocr.pages.clear();
  });

  it("a long mark on a scan is found with a letter misread, on no other page than one OCR read, once all are read (56.0)", async () => {
    const clause = "The supplier credits the customer with 45 dollars for each full hour in which the service is not available to its users.";
    const other = "Notices are sent by courier to the address that each party has given on the first page of this agreement.";
    const line = (text: string, y: number) => ({ text, rect: { x: 72, y, width: text.length * EM, height: 11 } });
    let n = 0;
    const show = async (name: string, pages: Array<string | null>, scanned: boolean) => {
      const laid = pages.map((text) => (text === null ? null : [line(other, 700), line(text, 660)]));
      ocr.pages.clear();
      pdf.pages = scanned ? [] : laid.map((l) => l ?? []);
      if (scanned) laid.forEach((l, i) => l && ocr.pages.set(i + 1, l));
      docCache.set({ path: PATH, name: "a.pdf", kind: "pdf", totalPages: pages.length, stamp: `s-${name}`, identity: `id-${name}`, pages: pages.map((t, i) => ({ page: i + 1, text: t ?? "", source: scanned ? ("ocr" as const) : ("native" as const) })) });
      await Marks.loadMarks(PATH, `id-${name}`, `s-${name}`);
      await locateMarks(PATH);
    };
    const after = async (pages: Array<string | null>, scanned = true) => {
      n += 1;
      await show(`from${n}`, [clause], false);
      const m = Marks.addMark(PATH, { page: 1, text: clause, rects: [{ x: 72, y: 121, width: clause.length * EM, height: 11 }], stamp: `s-from${n}` })!;
      await locateMarks(PATH);
      await show(`to${n}`, pages, scanned);
      return now(m.id).stamp === `s-to${n}` ? now(m.id).page : null;
    };
    const read = clause.replace("available", "availahle").replace("supplier", "suppller");
    expect(read).not.toBe(clause);
    expect(await after(["A cover page.", read])).toBe(2);
    expect(await after(["A cover page.", read], false)).toBeNull(); // the file's own letters are what it says
    expect(await after(["A cover page.", read, null])).toBeNull();
    expect(await after([read, clause.replace("45", "46")])).toBeNull();
    expect(await after([read.replace("is not", "is now")])).toBeNull();
    ocr.pages.clear();
  });

  it("a mark with a paragraph's words finds them; what cannot be read beside a mark does not cost it", async () => {
    const doc = contract();
    const v1 = await open(doc);
    const m = mark(v1, doc[10]!);
    await Marks.flushMarks();
    const file = JSON.parse(await store.read("marks.json") as string);
    file.marks.docs[0].marks[0].places = [{ page: "two" }];
    file.marks.docs[0].marks[0].around = 7;
    expect(Marks.sanitizeStoredMarks(file.marks)[0]!.marks[0]).toMatchObject({ id: m.id, rects: m.rects });
    expect(Marks.sanitizeStoredMarks(file.marks)[0]!.marks[0]!.places).toBeUndefined();
    expect(Marks.MAX_MARK_TEXT).toBeGreaterThanOrEqual(2_000);
  });

  it("500 marks in 300 pages are found in a moment, each page read once", async () => {
    const doc = contract(10_000);
    const v1 = await open(doc);
    expect(v1.pages.length).toBeGreaterThan(280);
    const some = doc.filter((s, i) => i % 19 === 0 && v1.at.get(s.id)!.page > 0).slice(0, 500);
    Marks.addMarks(PATH, some.map((s) => ({ ...v1.at.get(s.id)!, text: s.text, stamp: v1.stamp })));
    await locateMarks(PATH);
    pdf.reads = 0;
    const from = performance.now();
    const v2 = await open([sentence(10_001), ...doc]);
    const took = performance.now() - from;
    expect(pdf.reads).toBeLessThanOrEqual(2 * v2.pages.length);
    expect(Marks.getMarks(PATH).filter((m) => m.stamp === v2.stamp).length).toBeGreaterThan(480);
    if (import.meta.env.MARKS_SAY) console.log(`${Math.round(took)} ms`);
    expect(took).toBeLessThan(5_000);
  });
});

/** A deterministic walk of random edits: a mark ends on its own sentence, or is said to be lost. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

it("whatever is edited, a mark is on its own sentence or lost", async () => {
  const runs = Number(import.meta.env.MARKS_FUZZ ?? 12);
  const first = Number(import.meta.env.MARKS_SEED ?? 1);
  let [on, off, away] = [0, 0, 0];
  for (let seed = first; seed < first + runs; seed += 1) {
    store.reset();
    Marks.__resetMarkStoreForTests();
    __resetMarkLocateForTests();
    docCache.clear();
    const r = rng(seed * 7919);
    const pick = (n: number) => Math.floor(r() * n);
    const cjk = seed % 4 === 0;
    let id = 0;
    const phrases = ["Not used.", "See Schedule 2.", "The parties agree as follows.", "The Supplier shall notify the Customer in writing without undue delay."];
    const fresh = (): Sentence => {
      id += 1;
      if (cjk) return { id, text: pick(5) === 0 ? "双方应当遵守。" : `第${pick(90)}条甲方应在${pick(30)}日内${["支付", "退还", "通知"][pick(3)]}乙方并提供${["发票", "清单", "证明"][pick(3)]}。` };
      return { id, text: pick(4) === 0 ? phrases[pick(phrases.length)]! : sentence(pick(3_000)).text };
    };
    let doc = Array.from({ length: 150 }, fresh);
    let v = await open(doc, cjk);
    const owner = new Map<string, Sentence>();
    /** The document each mark was last on its words in. */
    const seenIn = new Map<string, Sentence[]>();
    for (let round = 0; round < 6; round += 1) {
      for (let k = 0; k < 12; k += 1) {
        const s = doc[pick(doc.length)]!;
        if (v.at.get(s.id)!.page > 0) {
          const m = mark(v, s);
          owner.set(m.id, s);
          seenIn.set(m.id, doc);
        }
      }
      // Sometimes the file is written again before what stands around the marks was kept.
      if (pick(3) > 0) await locateMarks(PATH);
      const blind = Marks.getMarks(PATH).filter((m) => !m.around).map((m) => m.id);
      doc = [...doc];
      for (let k = 0; k < 1 + pick(12); k += 1) {
        const at = pick(doc.length);
        const kind = pick(6);
        if (kind === 0) doc.splice(at, 1 + pick(8));
        else if (kind === 1) doc.splice(at, 0, ...Array.from({ length: 1 + pick(20) }, fresh));
        else if (kind === 2) doc.splice(pick(doc.length), 0, ...doc.splice(at, 1 + pick(4)));
        else if (kind === 3) doc[at] = { ...doc[at]!, text: doc[at]!.text.replace(/\d+/, (n) => `${n}${pick(9)}`) };
        else if (kind === 4) doc[at] = { ...doc[at]!, text: cjk ? `${doc[at]!.text.slice(0, 2)}均${doc[at]!.text.slice(2)}` : doc[at]!.text.replace(" ", " not ") };
        else doc.splice(at, 0, { ...doc[pick(doc.length)]!, id: (id += 1) });
        if (doc.length < 40) doc.push(...Array.from({ length: 60 }, fresh));
      }
      v = await open(doc, cjk);
      const byId = new Map(doc.map((s) => [s.id, s]));
      for (const m of Marks.getMarks(PATH)) {
        const mine = owner.get(m.id)!;
        if (m.stamp !== v.stamp) {
          if (byId.get(mine.id)?.text === mine.text && v.at.get(mine.id)!.page > 0) off += 1;
          expect(m.text).toBe(mine.text);
          continue;
        }
        const own = byId.get(mine.id)?.text === mine.text && isOn(m, v.at.get(mine.id));
        const before = seenIn.get(m.id)!;
        seenIn.set(m.id, doc);
        if (own) on += 1;
        else {
          // With nothing kept of where it stood, the same words in the one place that has them are all there is to go by.
          const same = doc.find((s) => s.text.includes(mine.text) && v.at.get(s.id)!.rects.length === m.rects.length && v.at.get(s.id)!.page === m.page && Math.abs(v.at.get(s.id)!.rects[0]!.y - m.rects[0]!.y) < 2);
          // So is a sentence that was there once and is there once: taken out here and put in there, it moved.
          const once = [before, doc].every((d) => d.filter((s) => s.text === mine.text).length === 1);
          // And a copy between the neighbours the sentence had: nothing on the page tells them apart.
          const beside = (d: Sentence[], s: Sentence) => [-1, 1].map((k) => d[d.findIndex((o) => o.id === s.id) + k]?.text ?? "").join("|");
          const between = Boolean(same) && beside(doc, same!) === beside(before, mine);
          expect({ seed, round, same, unknown: once || between || blind.includes(m.id), text: mine.text }).toMatchObject({ same: { text: mine.text }, unknown: true });
          owner.set(m.id, same!);
          away += 1;
        }
      }
    }
  }
  if (import.meta.env.MARKS_SAY) console.log({ on, off, away });
  expect(on).toBeGreaterThan(off * 2);
}, 600_000);
