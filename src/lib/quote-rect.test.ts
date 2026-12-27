import { afterEach, expect, it, vi } from "vitest";
import { findingAnnotations, quotedAnchor } from "./export-annotated";
import * as pdf from "./pdf";
import { quotedPart } from "./quote-rect";
import type { QuoteRect } from "./types";

const text = "The Supplier shall deliver within thirty days of the order";
const rect: QuoteRect = { x: 72, y: 600, width: 400, height: 12, part: { text, from: 34, to: 45 } };

afterEach(() => vi.restoreAllMocks());

it("gives the words of a run and not the run (55.0)", () => {
  const r = quotedPart(rect);
  expect(r.width).toBeLessThan(110);
  expect(r.x).toBeGreaterThan(280);
  expect(r).not.toHaveProperty("part");
  expect(quotedPart({ x: 1, y: 2, width: 3, height: 4 })).toEqual({ x: 1, y: 2, width: 3, height: 4 });
});

it("stays inside the run, and leaves an end that is the run's own where it is", () => {
  const head = quotedPart({ ...rect, part: { text, from: 0, to: 12 } });
  expect(head.x).toBe(72);
  const tail = quotedPart({ ...rect, part: { text, from: 53, to: text.length } });
  expect(tail.x + tail.width).toBeCloseTo(472);
});

it("measures Hebrew and Arabic from the right, and keeps the run where both ways are in it", () => {
  const hebrew = "\u05d4\u05e1\u05e4\u05e7 \u05d9\u05e1\u05e4\u05e7 \u05d0\u05ea \u05d4\u05e1\u05d7\u05d5\u05e8\u05d4 \u05ea\u05d5\u05da 30 \u05d9\u05de\u05d9\u05dd";
  const head = quotedPart({ ...rect, part: { text: hebrew, from: 0, to: 9 } });
  expect(head.x + head.width).toBeCloseTo(472);
  expect(head.width).toBeLessThan(200);
  const tail = quotedPart({ ...rect, part: { text: hebrew, from: 25, to: hebrew.length } });
  expect(tail.x).toBeCloseTo(72);
  const both = `${hebrew} Supplier`;
  expect(quotedPart({ ...rect, part: { text: both, from: 0, to: 9 } })).toEqual({ x: 72, y: 600, width: 400, height: 12 });
});

it("reads a turned page's run from the end the reader reads it from", () => {
  const tall: QuoteRect = { x: 72, y: 100, width: 12, height: 400, part: { text, from: 0, to: 12 } };
  const turned = { toViewportPoint: (x: number, y: number) => [y, x] } as unknown as pdf.PageGeometry;
  expect(quotedPart(tall, turned).y).toBe(100);
  const down = quotedPart(tall);
  expect(down.y + down.height).toBe(500);
});

it("writes the quoted words into the exported copy, on both pages of a quote that crosses them", async () => {
  vi.spyOn(pdf, "getPageGeometry").mockResolvedValue({ toViewportPoint: (x: number, y: number) => [x, -y] } as unknown as pdf.PageGeometry);
  const anchor = await quotedAnchor("/a.pdf", { page: 3, rects: [rect], bounds: rect, secondPage: { page: 4, rects: [rect] } });
  const labels = { assistant: "a", reader: "r", finding: "f", mark: "m", foundOnPage: () => "on", confirmed: "ok" };
  const finding = { id: "f1", pages: [3], claim: "c", evidence: "e", createdAt: 0, stamp: "s" };
  const out = findingAnnotations([{ finding, trust: "located" }], new Map([["f1", { status: "located", anchor }]]), labels);
  expect(out.map((a) => a.rects[0]!.width < 110)).toEqual([true, true]);
});
