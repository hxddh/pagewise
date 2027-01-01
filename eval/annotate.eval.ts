/**
 * Does evidence written into the PDF land on the words it is evidence for? (14.1)
 *
 * The export writes each located finding as a Highlight annotation. A PDF
 * reader draws it from the annotation's QuadPoints and nothing else — no
 * PageWise, no text runs — so the question is whether those quads cover
 * exactly the quoted words, read the way a reader would read them.
 *
 * Quotes are the same ones `location.eval.ts` locates. Each located quote is
 * written with `annotate.rs` (through `eval/extract --annotate`, the app's own
 * code), the file is reopened with pdf.js, and the annotation is read back
 * through `readableAnnotations` — the code PageWise uses to show other
 * people's notes. Two things are checked per quote:
 *
 *   - the annotation is there, a Highlight, with the contents written;
 *   - the text pdf.js finds under its quads (`overlaidText`, what a reader
 *     copies from a highlight) contains the quote, and how much more than it (55.0:
 *     the words are written and not the lines they stand on).
 *
 * No model is involved.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
// @ts-expect-error a script, without types
import { withPlaces } from "../scripts/pdf-worker.mjs";
import { placedItems } from "../src/lib/letter-places";
import { locateQuote } from "../src/lib/quote-locate";
import { lettersOf, measuredPart, quotedPart, type Letters } from "../src/lib/quote-rect";
import { PAGEWISE_AUTHOR, readableAnnotations } from "../src/lib/pdf-annotations";
import { corpusFiles, CORPUS, loadDoc, OUT, ROOT } from "./lib/corpus";
import { quotesFor } from "./lib/quotes";

const BIN = join(ROOT, "eval/extract/target/release/pagewise-eval-extract");
const PDFJS = join(ROOT, "node_modules/pdfjs-dist");
const FONTS = `${join(PDFJS, "standard_fonts")}/`;
const CMAPS = `${join(PDFJS, "cmaps")}/`;
const DIR = join(OUT, "annotated");

/** Letters and digits only, lower-cased: how a reader compares copied text. */
const fold = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export const ANNOTATE_GATES = { present: 1, covered: 0.97, under: 1.1 };

async function pdfjs() {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // The worker as the app is built with it (60.0).
  const worker = join(DIR, "pdf.worker.mjs");
  writeFileSync(worker, withPlaces(readFileSync(join(PDFJS, "legacy/build/pdf.worker.min.mjs"), "utf8")));
  lib.GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;
  return lib;
}

describe("evidence written into the PDF", () => {
  it("lands on the quoted words, and reads back", async () => {
    mkdirSync(DIR, { recursive: true });
    const lib = await pdfjs();
    // The generated corpus: documents whose text is known to extract cleanly,
    // so a miss here is the export's, not the extractor's.
    const files = corpusFiles().filter((f) => !f.includes(join(CORPUS, "fetched")));

    const ownMissed: string[] = [];
    let written = 0;
    let present = 0;
    let covered = 0;
    let quoted = 0;
    let under = 0;
    const misses: string[] = [];
    const rows: string[] = [];

    const perDocStats = new Map<string, { written: number; seen: number; covered: number }>();

    for (const file of files) {
      const doc = loadDoc(file);
      const annotations: Array<Record<string, unknown>> = [];
      const expected = new Map<string, { page: number; quote: string }>();
      const source = lib.getDocument({ url: file, verbosity: 0, standardFontDataUrl: FONTS, cMapUrl: CMAPS, cMapPacked: true });
      const pages = new Map<number, Letters>();
      for (let n = 1; n <= (await source.promise).numPages; n++) {
        const content = await (await (await source.promise).getPage(n)).getTextContent();
        pages.set(n, lettersOf(placedItems(content), (box, first, end) => box(first, end)));
      }
      await source.destroy();
      for (const q of quotesFor(doc)) {
        if (q.kind === "cell") continue;
        const items = doc.pages.find((p) => p.page === q.page)?.items ?? [];
        const outcome = locateQuote(items, q.text);
        if (outcome.status !== "located") continue;
        const id = `q${annotations.length}`;
        annotations.push({
          id,
          page: q.page,
          // As `quotedParts` has them.
          rects: outcome.rects.map((r) => measuredPart(r, quotedPart(r), pages.get(q.page)!) ?? quotedPart(r)),
          frame: "pdf",
          contents: `claim ${id}`,
          // Both authors the app writes: a finding's, and a reader's mark ("Reader · PageWise"). Read back,
          // each must be known as PageWise's own — pdf.js passes /T through, not /NM (v32).
          author: annotations.length % 2 ? `Reader · ${PAGEWISE_AUTHOR}` : PAGEWISE_AUTHOR,
          subject: "Finding",
          color: [0.55, 0.36, 0.96],
        });
        expected.set(`claim ${id}`, { page: q.page, quote: q.text });
      }
      const json = join(DIR, `${doc.id}.json`);
      const out = join(DIR, `${doc.id}.pdf`);
      writeFileSync(json, JSON.stringify(annotations));
      const n = Number(execFileSync(BIN, ["--annotate", file, out, json]).toString().trim());
      written += n;

      // The font data the app hands pdf.js too (`pdfDocumentInit`); without
      // it pdf.js cannot place the standard 14 fonts' glyphs, and every
      // highlight over them reads back empty.
      const task = lib.getDocument({ url: out, verbosity: 0, standardFontDataUrl: FONTS, cMapUrl: CMAPS, cMapPacked: true });
      const pdf = await task.promise;
      const seen = new Set<string>();
      let docCovered = 0;
      for (let page = 1; page <= pdf.numPages; page++) {
        const raw = await (await pdf.getPage(page)).getAnnotations();
        for (const a of readableAnnotations(raw, page, { includePageWise: true })) {
          const want = expected.get(a.contents);
          if (!want || a.subtype !== "Highlight" || want.page !== page) continue;
          seen.add(a.contents);
          if (!a.pagewise) ownMissed.push(`${doc.id} p${page}: ${a.author}`);
          quoted += fold(want.quote).length;
          under += fold(a.quoted).length;
          if (fold(a.quoted).includes(fold(want.quote))) docCovered += 1;
          else if (misses.length < 20) misses.push(`${doc.id} p${page}: "${want.quote}" → "${a.quoted}"`);
        }
      }
      await task.destroy();
      present += seen.size;
      covered += docCovered;
      perDocStats.set(doc.id, { written: n, seen: seen.size, covered: docCovered });
      rows.push(`| ${doc.id} | ${n} | ${seen.size} | ${docCovered} |`);
    }

    console.log(
      ["| document | written | read back | text under the highlight is the quote |", "|---|---:|---:|---:|", ...rows,
        `| **all** | ${written} | ${present} | **${covered}** (${((100 * covered) / Math.max(1, present)).toFixed(1)}%) |`].join("\n"),
    );
    console.log(`letters under the highlights for each quoted: ${(under / Math.max(1, quoted)).toFixed(2)}`);
    for (const m of misses) console.log(`  ${m}`);
    writeFileSync(join(OUT, "annotate.json"), JSON.stringify({ written, present, covered, misses }, null, 2));

    expect(written).toBeGreaterThan(300);
    expect(ownMissed, "every exported annotation is known as PageWise's own when reopened").toEqual([]);
    expect(present / written).toBeGreaterThanOrEqual(ANNOTATE_GATES.present);
    expect(covered / present).toBeGreaterThanOrEqual(ANNOTATE_GATES.covered);
    expect(under / quoted, "the words are lit, not their lines").toBeLessThanOrEqual(ANNOTATE_GATES.under);
    // Explicit geometry guard for rotated (`/Rotate 0/90/180/270`) and non-zero CropBox PDFs (30.0).
    for (const special of ["rotated", "cropped"]) {
      const stat = perDocStats.get(special);
      if (stat && stat.written > 0) {
        expect(stat.seen, `${special} highlight presence`).toBe(stat.written);
        expect(stat.covered / stat.seen, `${special} quad coverage`).toBeGreaterThanOrEqual(0.95);
      }
    }
  });
});
