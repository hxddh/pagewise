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
 * PP-OCR detects text lines, not words: they are laid out with the app's own
 * `nativeLayout` (src/lib/ocr/ocr-native.ts), as the app does.
 *
 * Recognition is reported; scanned table structure (v31 A3) is gated, so a
 * change to line layout cannot quietly turn tables back into prose. A
 * signature block (two parties side by side) reads as a two-column table,
 * which it is. Skips itself when the native results have not been produced.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { locateQuote } from "../src/lib/quote-locate";
import { flatPixelToPdf, ocrPageFrom, type OcrPage, type OcrPageIn } from "../src/lib/ocr/ocr-result";
import { nativeLayout } from "../src/lib/ocr/ocr-native";
import { hasMarkdownTable } from "../src/lib/doc-cache";
import { corpusFiles, CORPUS, loadDoc, OUT, type DumpDoc } from "./lib/corpus";
import { NEGATIVES, quotesFor, rng, type Quote } from "./lib/quotes";

const isZh = (id: string) => id.startsWith("contract-zh");
const dpiOf = (id: string) => (isZh(id) ? 300 : 200);
const scans = (id: string) => join(OUT, dpiOf(id) === 200 ? "scans" : "scans-300");
const tessDir = (id: string) => join(OUT, dpiOf(id) === 200 ? "ocr" : "ocr-300");
const nativeDir = (id: string) => join(OUT, dpiOf(id) === 200 ? "ocr-native" : "ocr-native-300");
const langs = (id: string) => (isZh(id) ? "chi_sim+eng" : "eng");

interface ScanPage { page: number; image: string; origin: [number, number]; height: number; rotation: number }
interface NativeSpan { text: string; confidence: number; quad: Array<[number, number]> }
interface NativeRead { ms: number; spans: NativeSpan[] }

function nativePage(read: NativeRead): OcrPageIn {
  return nativeLayout(read.spans);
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
  /** Scanned table structure (v31 A3): pages whose table came back as one; cells found in a table cell; tables where the page has none. */
  tables: { found: [number, number]; cells: [number, number]; spurious: [number, number] };
}
const emptyScore = (): Score => ({
  tally: { proseEn: [0, 0], proseZh: [0, 0], twoColumn: [0, 0], table: [0, 0], fetched: [0, 0] },
  neg: [0, 0],
  ms: [],
  only: [],
  perDoc: {},
  tables: { found: [0, 0], cells: [0, 0], spurious: [0, 0] },
});

/** A Markdown table's cells, folded: the rows that start with a pipe, separators skipped. */
function tableCells(text: string): string[] {
  return text
    .split("\n")
    .filter((l) => l.trim().startsWith("|") && !/^[\s|:-]+$/.test(l))
    .flatMap((l) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/))
    .map((c) => c.replace(/\s/g, "").toLowerCase())
    .filter(Boolean);
}

/** How a read page's tables compare with the text layer's (v31 A3). */
function scoreTables(s: Score, truth: string, read: string): void {
  if (!hasMarkdownTable(truth)) {
    s.tables.spurious[1] += 1;
    if (hasMarkdownTable(read)) s.tables.spurious[0] += 1;
    return;
  }
  s.tables.found[1] += 1;
  if (hasMarkdownTable(read)) s.tables.found[0] += 1;
  const got = new Set(tableCells(read));
  for (const c of tableCells(truth)) {
    s.tables.cells[1] += 1;
    if (got.has(c)) s.tables.cells[0] += 1;
  }
}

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
        const read = { tesseract: ocrPageFrom(tess.raw, toPdf), native: ocrPageFrom(nativePage(nat), toPdf) };
        reads.set(scan.page, read);
        const truth = doc.pages.find((p) => p.page === scan.page)?.text ?? "";
        if (!fetched) for (const engine of ["tesseract", "native"] as const) scoreTables(score[engine], truth, read[engine].text);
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
      row("scanned tables set as tables", (s) => `${pct(...s.tables.found)} (${s.tables.found[1]})`),
      row("table cells in a table cell", (s) => `${pct(...s.tables.cells)} (${s.tables.cells[1]})`),
      row("tables on pages with none", (s) => `${s.tables.spurious[0]} / ${s.tables.spurious[1]}`),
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
    const ratio = ([a, b]: [number, number]) => (b === 0 ? 1 : a / b);
    expect(ratio(score.native.tables.found), "scanned tables set as Markdown tables").toBeGreaterThanOrEqual(0.8);
    expect(ratio(score.native.tables.cells), "table cells read into a table cell").toBeGreaterThanOrEqual(0.6);
    expect(score.native.tables.spurious[0], "tables on pages with none").toBeLessThanOrEqual(2);
  });
});
