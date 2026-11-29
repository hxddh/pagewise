/**
 * Can a citation on a scanned page be checked? (14.0; native engine since v31)
 *
 * Every page of the corpus is rendered to an image at the app's 300 dpi
 * (`build_scans.py`) and read by the engine the app ships: PP-OCRv6 Small
 * through `eval/ocr-native`, the same pdf-inspector engine `ocr_native.rs`
 * runs. Its lines are laid out by the app's own `nativeLayout` and
 * `ocrPageFrom`, so reading order and the runs a quote is located among are
 * the app's. The quotes are the ones `location.eval.ts` cuts from the page
 * text the assistant reads — so this asks exactly what the reader's citation
 * chip asks on a scan.
 *
 * The gates are per kind of page, because OCR is not equally good at all of
 * them and averaging would hide where it fails; v31 raised them to what the
 * native engine measured (docs/reviews/2026-11-29-native-ocr-spike.md). The
 * false-positive ceiling matters more than any rate: a quote altered the way
 * a fabricating model alters it must not be "found" among recognised words.
 *
 * Scanned tables are also scored for structure (v31 A3): whether a table
 * comes back as a Markdown table, and how many of its cells land in one.
 *
 * Needs the OCR runtime: PAGEWISE_OCR_ASSETS, as `npm run ocr:fetch` lays it
 * out. Without it the suite skips locally and fails in CI. Recognition is
 * cached under eval/out/ocr-native-300/, keyed by page image and model.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { locateQuote } from "../src/lib/quote-locate";
import { flatPixelToPdf, ocrPageFrom, type OcrPage, type PixelToPdf } from "../src/lib/ocr/ocr-result";
import { calibrated, nativeLayout, type NativeLine } from "../src/lib/ocr/ocr-native";
import { hasMarkdownTable } from "../src/lib/doc-cache";
import { corpusFiles, CORPUS, loadDoc, OUT, ROOT, type DumpDoc } from "./lib/corpus";
import { NEGATIVES, quotesFor, rng, type Quote } from "./lib/quotes";

const DPI = 300;
const SCANS = join(OUT, `scans-${DPI}`);
const READS = join(OUT, `ocr-native-${DPI}`);
const ASSETS = process.env.PAGEWISE_OCR_ASSETS;

/**
 * Gates (v31). The Tesseract numbers they replace: English 98.6%, Chinese
 * 88.0%, two-column 90.5%, tables 71.7%, generated corpus 87.5%.
 */
export const OCR_GATES = {
  proseEn: 0.98,
  proseZh: 0.95,
  twoColumn: 0.95,
  table: 0.95,
  overall: 0.95,
  falsePositives: 0.005,
  /** On a CI runner; about 2.3 s on a laptop. */
  medianMs: 6_000,
  /** Scanned tables set as Markdown tables, and cells read into a table cell (A3). */
  tablesFound: 0.8,
  tableCells: 0.6,
  /** Pages without a table set as one: two signature blocks, which are two-column tables. */
  spuriousTables: 2,
};

interface ScanPage {
  page: number;
  image: string;
  origin: [number, number];
  height: number;
  rotation: number;
}
type Manifest = Record<string, { dpi: number; pages: ScanPage[] }>;
interface Read {
  ms: number;
  width: number;
  height: number;
  spans: NativeLine[];
}

/** Render the scans, and read every page not read already. */
function prepare(): Manifest {
  execFileSync("python3", [join(CORPUS, "build_scans.py")], { stdio: "inherit", env: { ...process.env, PW_OCR_DPI: String(DPI) } });
  const manifest = join(ROOT, "eval/ocr-native/Cargo.toml");
  execFileSync("cargo", ["build", "--release", "--manifest-path", manifest], { stdio: "inherit" });
  const lib = ["onnxruntime.dll", "libonnxruntime.dylib", "libonnxruntime.so"].map((f) => join(ASSETS!, f)).find(existsSync);
  execFileSync(join(ROOT, "eval/ocr-native/target/release/pagewise-ocr-native-spike"), [join(ASSETS!, "models"), SCANS, READS], {
    stdio: "inherit",
    env: { ...process.env, ORT_DYLIB_PATH: lib },
  });
  return JSON.parse(readFileSync(join(SCANS, "manifest.json"), "utf8"));
}

function readOf(id: string, scan: ScanPage): Read | null {
  const file = join(READS, id, `p${scan.page}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Read) : null;
}

/** A page as the app lays it out, under `toPdf`. */
function layOut(read: Read, toPdf: PixelToPdf): OcrPage {
  const page = ocrPageFrom(nativeLayout(read.spans), toPdf);
  return { ...page, confidence: calibrated(page.confidence) };
}

type Category = "proseEn" | "proseZh" | "twoColumn" | "table" | "fetched";
function categoryOf(doc: DumpDoc, q: Quote, fetched: boolean): Category {
  if (fetched) return "fetched";
  const page = doc.pages.find((p) => p.page === q.page)!;
  const hasTable = page.text.split("\n").some((l) => l.trim().startsWith("|"));
  if (q.kind === "cell" || hasTable) return "table";
  // MPL-2.0 is set in two narrow columns (build.mjs), as the paper is.
  if (doc.id === "paper-en" || doc.id === "mpl-2.0") return "twoColumn";
  if (doc.id.startsWith("contract-zh")) return "proseZh";
  return "proseEn";
}

/** A Markdown table's cells, folded: rows that start with a pipe, separators skipped. */
function tableCells(text: string): string[] {
  return text
    .split("\n")
    .filter((l) => l.trim().startsWith("|") && !/^[\s|:-]+$/.test(l))
    .flatMap((l) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/))
    .map((c) => c.replace(/\s/g, "").toLowerCase())
    .filter(Boolean);
}

const pct = (a: number, b: number) => (b === 0 ? "—" : `${((100 * a) / b).toFixed(1)}%`);
const ratio = ([a, b]: [number, number]) => (b === 0 ? 1 : a / b);

const missing = !ASSETS || !existsSync(join(ASSETS, "models"));
if (missing && process.env.CI) throw new Error("PAGEWISE_OCR_ASSETS is not set: run `npm run ocr:fetch` and point it at src-tauri/resources/ocr");

describe.skipIf(missing)("citations on scanned pages (local OCR, native engine)", () => {
  let manifest: Manifest;
  const docs = () => corpusFiles().map((f) => ({ doc: loadDoc(f), fetched: dirname(f) === join(CORPUS, "fetched") }));
  const upright = (id: string) => (manifest[id]?.pages ?? []).filter((s) => s.rotation === 0);
  const flat = (scan: ScanPage) => flatPixelToPdf(DPI / 72, scan.height, scan.origin[0], scan.origin[1]);

  // Building the reader from cold and reading every page takes longer than one
  // test's ten minutes on a fresh CI cache (10.6 min measured): it is setup, with
  // its own ceiling, and the tests below only score.
  beforeAll(() => {
    manifest = prepare();
  }, 1_800_000);

  it("finds quotes among recognised words, and never finds altered ones", () => {
    const tally: Record<Category, [number, number]> = {
      proseEn: [0, 0], proseZh: [0, 0], twoColumn: [0, 0], table: [0, 0], fetched: [0, 0],
    };
    const tables = { found: [0, 0] as [number, number], cells: [0, 0] as [number, number], spurious: 0, plain: 0 };
    const perDoc: string[] = [];
    const misses: string[] = [];
    const negExamples: string[] = [];
    const allMs: number[] = [];
    let negTried = 0;
    let negFound = 0;

    for (const { doc, fetched } of docs()) {
      const reads = new Map<number, OcrPage>();
      const ms: number[] = [];
      for (const scan of upright(doc.id)) {
        const read = readOf(doc.id, scan);
        if (!read) continue;
        const page = layOut(read, flat(scan));
        reads.set(scan.page, page);
        ms.push(read.ms);
        if (fetched) continue;
        const truth = doc.pages.find((p) => p.page === scan.page)?.text ?? "";
        if (!hasMarkdownTable(truth)) {
          tables.plain += 1;
          if (hasMarkdownTable(page.text)) tables.spurious += 1;
          continue;
        }
        tables.found[1] += 1;
        if (hasMarkdownTable(page.text)) tables.found[0] += 1;
        const got = new Set(tableCells(page.text));
        for (const c of tableCells(truth)) {
          tables.cells[1] += 1;
          if (got.has(c)) tables.cells[0] += 1;
        }
      }
      allMs.push(...ms);

      let quotes = 0;
      let located = 0;
      const next = rng(doc.page_count * 104729 + 17);
      for (const q of quotesFor(doc)) {
        const read = reads.get(q.page);
        if (!read) continue;
        const outcome = locateQuote(read.items, q.text);
        if (outcome.status === "uncheckable") continue;
        const cat = categoryOf(doc, q, fetched);
        tally[cat][1] += 1;
        quotes += 1;
        if (outcome.status === "located") {
          tally[cat][0] += 1;
          located += 1;
        } else if (misses.length < 400 && cat !== "fetched") {
          misses.push(`${doc.id} p${q.page} [${cat}] ${q.text}`);
        }
        // The same alterations the text-layer suite refuses.
        const folded = read.items.map((i) => i.text).join("").replace(/\s/g, "").toLowerCase();
        for (const [name, mutate] of Object.entries(NEGATIVES)) {
          const neg = mutate(q.text, next);
          if (!neg || neg === q.text) continue;
          if (folded.includes(neg.replace(/\s/g, "").toLowerCase())) continue;
          const o = locateQuote(read.items, neg);
          if (o.status === "uncheckable") continue;
          negTried += 1;
          if (o.status === "located") {
            negFound += 1;
            if (negExamples.length < 10) negExamples.push(`${doc.id} ${name} p${q.page}: ${neg}`);
          }
        }
      }
      const conf = [...reads.values()].reduce((n, p) => n + p.confidence, 0) / Math.max(1, reads.size);
      const sorted = [...ms].sort((a, b) => a - b);
      perDoc.push(`| ${doc.id} | ${reads.size} | ${conf.toFixed(1)} | ${Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0)} | ${quotes} | ${pct(located, quotes)} |`);
    }

    const cats: Category[] = ["proseEn", "proseZh", "twoColumn", "table"];
    const overall: [number, number] = [cats.reduce((n, c) => n + tally[c][0], 0), cats.reduce((n, c) => n + tally[c][1], 0)];
    const medianMs = [...allMs].sort((a, b) => a - b)[Math.floor(allMs.length / 2)] ?? 0;
    console.log(
      [
        "| document | pages | mean confidence (tesseract scale) | median ms/page | quotes | located |",
        "|---|---:|---:|---:|---:|---:|",
        ...perDoc,
        "",
        "| kind of page | quotes | located | gate |",
        "|---|---:|---:|---:|",
        `| single-column prose (English) | ${tally.proseEn[1]} | ${pct(...tally.proseEn)} | ≥ ${OCR_GATES.proseEn * 100}% |`,
        `| prose (Chinese) | ${tally.proseZh[1]} | ${pct(...tally.proseZh)} | ≥ ${OCR_GATES.proseZh * 100}% |`,
        `| two-column | ${tally.twoColumn[1]} | ${pct(...tally.twoColumn)} | ≥ ${OCR_GATES.twoColumn * 100}% |`,
        `| tables | ${tally.table[1]} | ${pct(...tally.table)} | ≥ ${OCR_GATES.table * 100}% |`,
        `| **generated corpus** | ${overall[1]} | **${pct(...overall)}** | ≥ ${OCR_GATES.overall * 100}% |`,
        `| fetched (incl. a real scan) | ${tally.fetched[1]} | ${pct(...tally.fetched)} | reported |`,
        `| altered quotes wrongly located | ${negTried} | ${negFound} (${pct(negFound, negTried)}) | ≤ ${OCR_GATES.falsePositives * 100}% |`,
        `| scanned tables set as tables | ${tables.found[1]} | ${pct(...tables.found)} | ≥ ${OCR_GATES.tablesFound * 100}% |`,
        `| table cells in a table cell | ${tables.cells[1]} | ${pct(...tables.cells)} | ≥ ${OCR_GATES.tableCells * 100}% |`,
        `| tables on pages with none | ${tables.plain} | ${tables.spurious} | ≤ ${OCR_GATES.spuriousTables} |`,
        `| median time per page | ${allMs.length} pages | ${Math.round(medianMs)} ms | ≤ ${OCR_GATES.medianMs} ms |`,
      ].join("\n"),
    );
    for (const e of negExamples) console.log(`  wrongly located: ${e}`);
    writeFileSync(join(OUT, "ocr.json"), JSON.stringify({ engine: "pp-ocrv6-small", dpi: DPI, tally, overall, negTried, negFound, medianMs, tables, misses, negExamples }, null, 2));

    expect(overall[1]).toBeGreaterThan(300);
    expect(ratio(tally.proseEn), "English prose").toBeGreaterThanOrEqual(OCR_GATES.proseEn);
    expect(ratio(tally.proseZh), "Chinese prose").toBeGreaterThanOrEqual(OCR_GATES.proseZh);
    expect(ratio(tally.twoColumn), "two-column").toBeGreaterThanOrEqual(OCR_GATES.twoColumn);
    expect(ratio(tally.table), "tables").toBeGreaterThanOrEqual(OCR_GATES.table);
    expect(ratio(overall), "generated corpus").toBeGreaterThanOrEqual(OCR_GATES.overall);
    expect(negFound / negTried, "altered quotes").toBeLessThanOrEqual(OCR_GATES.falsePositives);
    expect(ratio(tables.found), "scanned tables set as tables").toBeGreaterThanOrEqual(OCR_GATES.tablesFound);
    expect(ratio(tables.cells), "table cells in a table cell").toBeGreaterThanOrEqual(OCR_GATES.tableCells);
    expect(tables.spurious, "tables on pages with none").toBeLessThanOrEqual(OCR_GATES.spuriousTables);
    expect(medianMs).toBeLessThanOrEqual(OCR_GATES.medianMs);
  });

  /**
   * A scan saved sideways or upside down with `/Rotate` set (v31). PDFium
   * renders such a page upright, so its pixels — and what OCR reads off them —
   * are the upright page's; what differs is the map from those pixels back to
   * PDF user space, which is where `/Rotate` scans broke (30.1). Each upright
   * page is scored again under the 90/180/270 maps, from the same reading.
   */
  it("locates as many quotes on /Rotate 90, 180 and 270 pages as upright", () => {
    const rotated = (deg: 90 | 180 | 270, scale: number, w: number, h: number): PixelToPdf => {
      const [pw, ph] = deg === 180 ? [w / scale, h / scale] : [h / scale, w / scale];
      if (deg === 90) return (x, y) => [y / scale, x / scale];
      if (deg === 180) return (x, y) => [pw - x / scale, y / scale];
      return (x, y) => [pw - y / scale, ph - x / scale];
    };
    const rows: string[] = [];
    let upright: [number, number] = [0, 0];
    let worstGap = 0;
    for (const deg of [0, 90, 180, 270] as const) {
      let quotes = 0;
      let located = 0;
      for (const { doc, fetched } of docs()) {
        if (fetched) continue;
        for (const scan of (manifest[doc.id]?.pages ?? []).filter((s) => s.rotation === 0)) {
          const read = readOf(doc.id, scan);
          if (!read) continue;
          const page = layOut(read, deg === 0 ? flat(scan) : rotated(deg, DPI / 72, read.width, read.height));
          for (const q of quotesFor(doc).filter((x) => x.page === scan.page)) {
            const outcome = locateQuote(page.items, q.text);
            if (outcome.status === "uncheckable") continue;
            quotes += 1;
            if (outcome.status === "located") located += 1;
          }
        }
      }
      rows.push(`| /Rotate ${deg} | ${quotes} | ${pct(located, quotes)} |`);
      if (deg === 0) upright = [located, quotes];
      else worstGap = Math.max(worstGap, ratio(upright) - located / quotes);
    }
    console.log(["| rotation | quotes | located |", "|---|---:|---:|", ...rows].join("\n"));
    expect(ratio(upright)).toBeGreaterThanOrEqual(OCR_GATES.overall);
    // Same pixels, same words: a rotated page may not locate fewer quotes than upright.
    expect(worstGap).toBeLessThanOrEqual(0.02);
  });
});
