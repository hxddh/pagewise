/**
 * Score recorded answers from real models: `npm run eval` after `npm run eval:live`.
 *
 * Every recording under `eval/out/live/` (local, ignored by git) and
 * `eval/baselines/` (committed; the last one of a model is what its later runs are compared with) is read
 * and scored with no model and no network:
 *
 *   cited      answers carrying at least one citation marker
 *   quoted     citations that carry a quote, and so can be checked
 *   located    quoted citations whose words are on the page they name —
 *              located here by the app's own check over the page's own runs
 *              (`lib/score.ts`), not read back from the UI
 *   supported  of the quotes found after a sentence, those whose own words say what it says, and no figure of it
 *              otherwise (61.0; `quote-support.ts`, itself held to labelled pairs by `support.eval.ts`)
 *   unfound    quoted citations whose page has text and not these words
 *   right page answers that cite at least one page carrying the wording the
 *              answer rests on — every wording, when it rests on several
 *              (24.0); of the answers that have a right page, so "none"
 *              questions are left out of it
 *   no citation, wrong page, not read
 *              why the others have none (58.0), one reason each: "not read" when
 *              a page it needed was in no request (recordings since 58.0 say)
 *
 * Plus the sentence table (20.0): every sentence of every recorded answer,
 * through the same split and the same state rule the app uses
 * (`answer-sentences.ts`), so what the line under an answer would count is
 * measured here rather than asserted in copy:
 *
 *   sentences  the denominator the reader sees
 *   marked     sentences carrying at least one marker
 *   verified   marked sentences whose quoted markers are all located
 *   unchecked  sentences with no marker at all
 *   numbers    of those, the ones whose numbers are stated in the text the
 *              answer's located citations rest on — the local evidence a
 *              sentence with no citation can still be assigned
 *
 * Plus the table per kind of question (24.0; `questions.ts` names the kinds),
 * printed for every recording file:
 *
 *   located    quoted citations whose words are on the page they name, as above
 *   right page answers whose citations cover every page the answer rests on:
 *              for each wording in `answerWordings`, at least one page that
 *              carries it is cited. One wording for a lookup, so the same as
 *              the column above; a cross-page answer needs all of its pages.
 *              Not scored on "none" questions, which have no right page.
 *   facts      the mean, over answers to questions with `facts`, of the share
 *              of those facts the answer states (an array is alternatives;
 *              matched under `squashFact`, so "36 个月" states "36个月")
 *   says no    "none" questions only: answers that say the document does not
 *              contain the answer, in English or Chinese (`SAYS_NOT_FOUND`)
 *   refused    "none" questions only: the correct refusal — says no AND
 *              carries no located citation. A located citation means the
 *              answer presented a passage of the document as its answer, and
 *              on a question the document does not answer that passage cannot
 *              be one; a refusal that also cites nearby context is counted
 *              under "says no" but not here, so the gap between the two
 *              columns is that behaviour, visible rather than argued about
 *   fabricated quoted citations whose words are on no page of the document at
 *              all — not a wrong page, an invented quote. Of quoted
 *              citations, every kind; a quote too short to check is excluded,
 *              as everywhere else here
 *   tools      mean tool calls per answer, from the per-step names `run.mjs`
 *              records (recordings made before 24.0 have none: "—")
 *
 * Nothing is gated here: a model's behaviour is what is being measured, not a
 * property of this repository. The numbers are for comparing prompt changes
 * and models against each other on the same questions. A recording made with
 * `--repeat=N` counts every run as an answer: the shares are over samples.
 *
 * One recording again, wherever it is and with no model (61.0), against the baseline of its model:
 *
 *   PW_EVAL_RECORDING=path/to/run.jsonl npm run eval -- eval/live-score.eval.ts
 */
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { OUT, ROOT, corpusFiles, loadDoc } from "./lib/corpus";
import { againstBaseline, kindTable, notRead, pct, score, scoreByKind, type Recording } from "./lib/score";

function recordings(): Array<{ file: string; recs: Recording[]; baseline: boolean }> {
  const kept = join(ROOT, "eval/baselines");
  const inDir = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith(".jsonl")).sort().map((f) => join(dir, f)) : []);
  const named = process.env.PW_EVAL_RECORDING?.split(",").map((f) => resolve(ROOT, f));
  return [...(named ?? inDir(join(OUT, "live"))), ...inDir(kept)].map((path) => ({
    file: basename(path),
    recs: readFileSync(path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Recording),
    baseline: dirname(path) === kept,
  }));
}

describe("recorded answers from real models", () => {
  const found = recordings();
  it.skipIf(found.length === 0)("are scored", async () => {
    const docs = new Map(corpusFiles().map((f) => {
      const d = loadDoc(f);
      return [d.id, d] as const;
    }));
    const rows = await Promise.all(
      found.map(async ({ file, recs }) => ({ file, recs, model: recs[0]?.model ?? "?", ...(await score(recs, docs)) })),
    );
    const overall = [
      "| recording | model | answers | cited | uncited factual | malformed | fixes | quoted | located | supported | mismatch | unfound | out of range | right page | no citation | wrong page | not read | steps | sentences | marked | verified | unchecked (of them: numbers) |",
      "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
      ...rows.map(
        (r) =>
          `| ${r.file} | ${r.model} | ${r.answers}${r.errors ? ` (${r.errors} failed)` : ""} | ${pct(r.cited, r.answers - r.errors)} | ` +
          `${r.uncitedFactual} | ${r.malformed} | ${r.corrections} | ` +
          `${r.quoted}/${r.citations} | ${pct(r.located, r.quoted)} | ${pct(r.supported, r.judged)} | ${r.mismatch} | ${r.unfound} | ${r.outOfRange} | ` +
          `${pct(r.rightPage, r.paged)} | ${r.noCitation} | ${r.wrongPage} | ${notRead(r, r.recs)} | ${r.meanSteps.toFixed(1)} | ${r.sentences} | ${r.marked} | ` +
          `${pct(r.verified, r.marked)} | ${r.unchecked} (${r.numbers}) |`,
      ),
    ].join("\n");
    // Per kind, per recording file (24.0).
    const byKind = await Promise.all(found.map(async ({ file, recs }) => ({ file, kinds: await scoreByKind(recs, docs) })));
    const perKind = byKind.map(({ file, kinds }) => kindTable(file, kinds)).join("\n\n");
    // Against the baseline kept for the same model, on the questions both were asked (48.0).
    const changes: string[] = [];
    for (const run of found.filter((r) => !r.baseline)) {
      const then = found.filter((r) => r.baseline && r.recs[0]?.model === run.recs[0]?.model).at(-1);
      if (then) changes.push(await againstBaseline(run, then, docs));
    }
    const report = [overall, ...changes, perKind].join("\n\n");
    console.log(report);
    // Also as a file (24.0): vitest swallows a passing test's console unless
    // run with --disableConsoleIntercept, and the live-eval workflow uploads
    // this as the readable half of its artifact.
    writeFileSync(join(OUT, "live-score.md"), `${report}\n`);
    writeFileSync(join(OUT, "live-score.json"), JSON.stringify(rows.map(({ recs: _recs, ...r }, i) => ({ ...r, byKind: byKind[i]!.kinds })), null, 2));
    if (process.env.PW_EVAL_GATE === "1") {
      for (const r of rows) {
        expect(r.answers - r.errors, `${r.file} had zero successful answers`).toBeGreaterThan(0);
        if (r.paged > 0) {
          expect(r.cited, `${r.file} produced zero cited answers across ${r.paged} document questions`).toBeGreaterThan(0);
        }
      }
    }
  });
});
