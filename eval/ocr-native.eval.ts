/**
 * Native OCR spike (v31 evaluation §4.3): pdf-inspector's PP-OCRv6 Small
 * against the tesseract.js build the app ships, on identical pixels.
 *
 * Both engines read the page images `ocr.eval.ts` renders (200 dpi English,
 * 300 dpi Chinese, as `ocrDpiFor` chooses). PP-OCR's results come from
 * `eval/ocr-native` (Rust, `cargo run --release`), cached under
 * eval/out/ocr-native*; tesseract's from the cache `ocr.eval.ts` writes. Both
 * go through the app's own `ocrPageFrom` (column order, run mapping), and
 * both are scored with the same quotes, the same `locateQuote` and the same
 * altered-quote negatives, so the only difference is the recogniser.
 *
 * PP-OCR detects text lines, not words. A line is split into word boxes in
 * proportion to character count, which is what `ocrPageFrom` and the
 * reading-order matcher expect (14.0: word runs locate more than line runs).
 *
 * Reported, not gated: it decides whether native OCR is worth a v32 theme.
 * Skips itself when the native results have not been produced.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { locateQuote } from "../src/lib/quote-locate";
import { flatPixelToPdf, ocrPageFrom, type OcrPage, type OcrPageIn, type OcrWordIn } from "../src/lib/ocr/ocr-result";
import { corpusFiles, CORPUS, loadDoc, OUT, type DumpDoc } from "./lib/corpus";
import { NEGATIVES, quotesFor, rng, type Quote } from "./lib/quotes";

const CJK = /[㐀-鿿豈-﫿]/;
const isZh = (id: string) => id.startsWith("contract-zh");
const dpiOf = (id: string) => (isZh(id) ? 300 : 200);
const scans = (id: string) => join(OUT, dpiOf(id) === 200 ? "scans" : "scans-300");
const tessDir = (id: string) => join(OUT, dpiOf(id) === 200 ? "ocr" : "ocr-300");
const nativeDir = (id: string) => join(OUT, dpiOf(id) === 200 ? "ocr-native" : "ocr-native-300");
const langs = (id: string) => (isZh(id) ? "chi_sim+eng" : "eng");

interface ScanPage { page: number; image: string; origin: [number, number]; height: number; rotation: number }
interface NativeSpan { text: string; confidence: number; quad: Array<[number, number]> }
interface NativeRead { ms: number; spans: NativeSpan[] }

/** Split a detected line into word boxes, in proportion to character count. */
function wordsOf(span: NativeSpan): OcrWordIn[] {
  const xs = span.quad.map((p) => p[0]);
  const ys = span.quad.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const text = span.text.trim();
  if (!text) return [];
  // Latin words split at spaces; a run of CJK stays one word, as tesseract groups it.
  const tokens = [...text.matchAll(/\S+/g)];
  const perChar = (x1 - x0) / Math.max(1, [...text].length);
  // Boxes touch (each runs to the next word's start): PP-OCR has already split
  // lines at column gutters, so no gap inside one of its lines may read as one.
  const starts = tokens.map((m) => [...text.slice(0, m.index)].length);
  return tokens.map((m, i) => ({
    text: m[0],
    confidence: span.confidence * 100,
    bbox: { x0: x0 + starts[i]! * perChar, x1: i + 1 < tokens.length ? x0 + starts[i + 1]! * perChar : x1, y0, y1 },
  }));
}

/**
 * Line assembly: PP-OCR detects a widely spaced heading as one box per word.
 * Boxes on the same row whose gap is under one text height belong to one line
 * (a column gutter is wider than that relative to body text). Without this, the
 * word boxes of a centred title straddle the gutter and `ocrPageFrom` refuses
 * the page's two-column order. An integration needs the same step.
 */
function assembleLines(spans: NativeSpan[]): NativeSpan[][] {
  const box = (s: NativeSpan) => {
    const xs = s.quad.map((p) => p[0]);
    const ys = s.quad.map((p) => p[1]);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  };
  const lines: NativeSpan[][] = [];
  for (const s of spans) {
    const b = box(s);
    const h = b.y1 - b.y0;
    const line = lines.find((l) => {
      const last = box(l[l.length - 1]!);
      const lh = last.y1 - last.y0;
      const sameRow = Math.abs((last.y0 + last.y1) / 2 - (b.y0 + b.y1) / 2) < Math.min(h, lh) * 0.5;
      const gap = b.x0 - last.x1;
      return sameRow && gap >= 0 && gap < Math.max(h, lh);
    });
    if (line) line.push(s);
    else lines.push([s]);
  }
  return lines;
}

function nativePage(read: NativeRead): OcrPageIn {
  return {
    blocks: [
      { paragraphs: assembleLines(read.spans).map((line) => ({ lines: [{ words: line.flatMap(wordsOf) }] })) },
    ],
  };
}

type Category = "proseEn" | "proseZh" | "twoColumn" | "table" | "fetched";
function categoryOf(doc: DumpDoc, q: Quote, fetched: boolean): Category {
  if (fetched) return "fetched";
  const page = doc.pages.find((p) => p.page === q.page)!;
  const hasTable = page.text.split("\n").some((l) => l.trim().startsWith("|"));
  if (q.kind === "cell" || hasTable) return "table";
  if (doc.id === "paper-en" || doc.id === "mpl-2.0") return "twoColumn";
  if (isZh(doc.id)) return "proseZh";
  return "proseEn";
}

const pct = (a: number, b: number) => (b === 0 ? "—" : `${((100 * a) / b).toFixed(1)}%`);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

type Engine = "tesseract" | "native";
interface Score {
  tally: Record<Category, [number, number]>;
  neg: [number, number];
  ms: number[];
  /** Quotes one engine located and the other did not. */
  only: string[];
  perDoc: Record<string, [number, number]>;
}
const emptyScore = (): Score => ({
  tally: { proseEn: [0, 0], proseZh: [0, 0], twoColumn: [0, 0], table: [0, 0], fetched: [0, 0] },
  neg: [0, 0],
  ms: [],
  only: [],
  perDoc: {},
});

const haveNative = existsSync(join(OUT, "ocr-native")) && existsSync(join(OUT, "ocr-native-300"));

describe.skipIf(!haveNative)("native OCR spike: PP-OCRv6 Small vs tesseract.js (reported)", () => {
  it("scores both engines on identical pixels and quotes", () => {
    const score: Record<Engine, Score> = { tesseract: emptyScore(), native: emptyScore() };
    const stale: string[] = [];
    const manifests = new Map<string, Record<string, { pages: ScanPage[] }>>();
    const manifestFor = (id: string) => {
      const dir = scans(id);
      if (!manifests.has(dir)) manifests.set(dir, JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")));
      return manifests.get(dir)![id];
    };

    for (const file of corpusFiles()) {
      const doc = loadDoc(file);
      const fetched = dirname(file) === join(CORPUS, "fetched");
      const reads = new Map<number, Record<Engine, OcrPage>>();
      for (const scan of (manifestFor(doc.id)?.pages ?? []).filter((s) => s.rotation === 0)) {
        const toPdf = flatPixelToPdf(dpiOf(doc.id) / 72, scan.height, scan.origin[0], scan.origin[1]);
        const tessFile = join(tessDir(doc.id), doc.id, `p${scan.page}.${langs(doc.id)}.json`);
        const natFile = join(nativeDir(doc.id), doc.id, `p${scan.page}.json`);
        if (!existsSync(tessFile) || !existsSync(natFile)) continue;
        // Identical pixels or nothing: a result older than its page image is stale.
        const image = join(scans(doc.id), scan.image);
        if (statSync(natFile).mtimeMs < statSync(image).mtimeMs || statSync(tessFile).mtimeMs < statSync(image).mtimeMs) {
          stale.push(`${doc.id} p${scan.page}`);
          continue;
        }
        const tess = JSON.parse(readFileSync(tessFile, "utf8")) as { ms: number; raw: OcrPageIn };
        const nat = JSON.parse(readFileSync(natFile, "utf8")) as NativeRead;
        score.tesseract.ms.push(tess.ms);
        score.native.ms.push(nat.ms);
        reads.set(scan.page, { tesseract: ocrPageFrom(tess.raw, toPdf), native: ocrPageFrom(nativePage(nat), toPdf) });
      }

      const next = rng(doc.page_count * 104729 + 17);
      for (const q of quotesFor(doc)) {
        const read = reads.get(q.page);
        if (!read) continue;
        const cat = categoryOf(doc, q, fetched);
        const located = {} as Record<Engine, boolean>;
        for (const engine of ["tesseract", "native"] as const) {
          const outcome = locateQuote(read[engine].items, q.text);
          if (outcome.status === "uncheckable") continue;
          score[engine].tally[cat][1] += 1;
          located[engine] = outcome.status === "located";
          if (located[engine]) score[engine].tally[cat][0] += 1;
          const d = (score[engine].perDoc[doc.id] ??= [0, 0]);
          d[1] += 1;
          if (located[engine]) d[0] += 1;
        }
        for (const [a, b] of [["tesseract", "native"], ["native", "tesseract"]] as const) {
          if (located[a] && located[b] === false && score[a].only.length < 40 && cat !== "fetched") {
            score[a].only.push(`${doc.id} p${q.page} [${cat}] ${q.text}`);
          }
        }
        // Altered quotes, as ocr.eval.ts: the same mutation for both engines.
        for (const [, mutate] of Object.entries(NEGATIVES)) {
          const neg = mutate(q.text, next);
          if (!neg || neg === q.text) continue;
          for (const engine of ["tesseract", "native"] as const) {
            const folded = read[engine].items.map((i) => i.text).join("").replace(/\s/g, "").toLowerCase();
            if (folded.includes(neg.replace(/\s/g, "").toLowerCase())) continue;
            const o = locateQuote(read[engine].items, neg);
            if (o.status === "uncheckable") continue;
            score[engine].neg[1] += 1;
            if (o.status === "located") score[engine].neg[0] += 1;
          }
        }
      }
    }

    const generated = (s: Score): [number, number] => {
      const cats: Category[] = ["proseEn", "proseZh", "twoColumn", "table"];
      return [cats.reduce((n, c) => n + s.tally[c][0], 0), cats.reduce((n, c) => n + s.tally[c][1], 0)];
    };
    const row = (label: string, f: (s: Score) => string) =>
      `| ${label} | ${f(score.tesseract)} | ${f(score.native)} |`;
    const lines = [
      "| kind of page | tesseract.js 7 | PP-OCRv6 Small |",
      "|---|---:|---:|",
      row("prose (English)", (s) => `${pct(...s.tally.proseEn)} (${s.tally.proseEn[1]})`),
      row("prose (Chinese)", (s) => `${pct(...s.tally.proseZh)} (${s.tally.proseZh[1]})`),
      row("two-column", (s) => `${pct(...s.tally.twoColumn)} (${s.tally.twoColumn[1]})`),
      row("tables", (s) => `${pct(...s.tally.table)} (${s.tally.table[1]})`),
      row("**generated corpus**", (s) => `**${pct(...generated(s))}** (${generated(s)[1]})`),
      row("fetched (incl. a real scan)", (s) => `${pct(...s.tally.fetched)} (${s.tally.fetched[1]})`),
      row("altered quotes wrongly located", (s) => `${s.neg[0]} / ${s.neg[1]} (${pct(...s.neg)})`),
      row("median ms / page", (s) => `${Math.round(median(s.ms))} (${s.ms.length} pages)`),
    ];
    console.log(lines.join("\n"));
    console.log("\n| document | tesseract.js 7 | PP-OCRv6 Small |\n|---|---:|---:|");
    for (const id of Object.keys(score.native.perDoc)) {
      console.log(`| ${id} | ${pct(...(score.tesseract.perDoc[id] ?? [0, 0]))} | ${pct(...score.native.perDoc[id]!)} |`);
    }
    for (const e of ["native", "tesseract"] as const) {
      console.log(`\nlocated only by ${e} (${score[e].only.length}${score[e].only.length === 40 ? "+" : ""}):`);
      for (const m of score[e].only.slice(0, 15)) console.log(`  ${m}`);
    }
    writeFileSync(join(OUT, "ocr-native.json"), JSON.stringify(score, null, 2));
    expect(stale, "re-run eval/ocr-native (and ocr.eval.ts) for pages whose image changed").toEqual([]);
    expect(score.native.ms.length).toBeGreaterThan(40);
  });
});
