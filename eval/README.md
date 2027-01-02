# Evaluation

What PageWise can be measured on without a person in the loop. Started in 13.0,
because every earlier design note ended with some version of "the model's
behaviour cannot be verified in this repository".

```bash
npm run eval:fetch   # optional: real third-party PDFs, pinned by SHA-256, not committed
npm run eval         # builds eval/extract (Rust) on first run, then measures
```

## What is measured

| Suite | Question | Gate |
|---|---|---|
| `location.eval.ts` | A quote copied verbatim from the page text the assistant reads — is it found among the page's text runs, where a citation is checked? | ≥ 90% located |
| `location.eval.ts` | The same quotes, each altered the way a careless or fabricating model would (a digit, two words swapped, a "not", a letter) — are they refused? | ≤ 1% wrongly located |
| `search.eval.ts` | Asked in the reader's words rather than the document's, does `search` put the right page in its first three? Over the 36 `lookup` questions only (24.0). | ≥ 80%, and never worse than exact search on any question |
| `search.eval.ts` | The same in a book-length document (38.0): 37 lookups in RFC 9110 (194 pages) and 《三國志演義》 chapters 1–24 (239 pages), fetched by `npm run eval:fetch` into `corpus/long/` and kept apart from the short corpus. Each search gets the document's bookmarks. | ≥ 70% right page in the first three, ≥ 50% first (measured 29 and 21 of 37 at 38.0; 28 and 21 before exact hits were ranked) |
| `ocr.eval.ts` | Every page rendered to an image at 300 dpi and read by the local OCR the app ships (PP-OCRv6 through `eval/ocr-native`, since 31.0) — are the same quotes found among the recognised words, and do scanned tables come back as tables? Needs `PAGEWISE_OCR_ASSETS` (`npm run ocr:fetch`). | English ≥ 98%, Chinese ≥ 95%, two-column ≥ 95%, tables ≥ 95%, generated corpus ≥ 95%, altered quotes ≤ 0.5%, scanned tables set as tables ≥ 80% and their cells ≥ 60%, `/Rotate` pages within 2 points of upright, median ≤ 6 s a page |
| `annotate.eval.ts` | Located quotes written into the PDF as highlights by the app's export code (14.1), read back with pdf.js — is each there, and is the quote the text under it? | all read back, ≥ 97% with the quote under the highlight (measured 626 of 629) |
| `numbers.eval.ts` | Corpus sentences stating a quantity, cited and read against their passage (15.0): honest and reworded claims must not be flagged; claims with one number changed should be | ≤ 0.5% false alarms (measured 0 of 231), ≥ 85% caught (measured 94.0%) |
| `claims.eval.ts` | Hand-written claims beside their passages, true and false, in Chinese and English (`claims/`). Since 57.0 also `two-subject.json`, where a passage grants one thing and denies another, and the working set with an unrelated denial put beside each passage. `blind.json` is held out: its totals are printed, its sentences are not to be read while the rules are changed. | 57.0, true claims marked / false ones missed: working set 6 of 667 / 212 of 571; held out 26 of 248 / 123 of 240; everyday 0 of 52 / 14 of 46; two-subject 0 of 129 / 41 of 77; padded 4 of 602 / 172 of 517 |
| `live-score.eval.ts` | Recorded answers from real models (below): how many cite, how many quotes are on their pages, how many cite a right page — and every sentence through the app's own sentence table (20.0): sentences, marked, verified, unchecked, and how many unchecked sentences' numbers the text they cite states. Per kind of question (24.0): located, right page, facts stated, correct refusals, fabricated citations. | none — it measures models, not this repository |

No model is called by the gated suites. The quotes are cut from exactly the text
the model is given, so a miss is one the model could not have avoided by copying
more carefully. Right pages for search questions are derived from the wording the
answer rests on (`questions.ts`), never written down by hand.

Results at 13.0.0:

| | before | after |
|---|---:|---:|
| verbatim quotes located (generated corpus, 662) | 78.5% | 99.4% |
| verbatim quotes located (with fetched documents, 1,041) | — | 98.0% |
| altered quotes wrongly located (2,040) | — | 0.1% |
| search: right page first (36 questions) | 1 | 27 |
| search: right page in first three | 1 | 32 |

Results at 31.0, on scanned pages (`ocr.eval.ts`; pages rendered by
`corpus/build_scans.py` at the app's 300 dpi, read by `eval/ocr-native` with
the runtime `npm run ocr:fetch` installs; recognition cached in
`eval/out/ocr-native-300/`). Measured 2026-11-29:

```bash
npm run ocr:fetch
PAGEWISE_OCR_ASSETS=src-tauri/resources/ocr npm run eval   # add -- --disableConsoleIntercept to print the tables
```

| kind of page | quotes | located | gate | tesseract (30.x) |
|---|---:|---:|---:|---:|
| single-column English | 216 | 98.1% | ≥ 98% | 98.6% |
| Chinese prose | 92 | 98.9% | ≥ 95% | 88.0% |
| two-column | 158 | 100.0% | ≥ 95% | 90.5% |
| tables | 184 | 98.4% | ≥ 95% | 71.7% |
| **generated corpus** | 650 | **98.8%** | ≥ 95% | 87.5% |
| fetched, incl. the real Vicksburg scan (reported) | 360 | 86.7% | — | 68.9% |
| altered quotes wrongly located | 1,982 | 1 (0.05%) | ≤ 0.5% | 0.1% |
| scanned tables set as Markdown tables | 6 | 83.3% | ≥ 80% | — |
| table cells read into a table cell | 124 | 64.5% | ≥ 60% | — |
| `/Rotate 90/180/270`, against upright | 650 each | 98.8% each | ≤ 2 points lower | — |

The tightest gate is English prose, 0.1 points above its floor. The engine
reads Chinese and English with one model, so the 22.0 rule that read a page
again with Chinese models (and its "English interface" row) is gone with
tesseract.

## Real models

```bash
npm run dev          # the app, in another shell
npm run eval         # once, to extract the corpus
PW_EVAL_BASE_URL=https://api.openai.com/v1 PW_EVAL_API_KEY=… PW_EVAL_MODEL=gpt-4o-mini \
  npm run eval:live -- --docs=contract-zh,paper-en --limit=10 --repeat=3
npm run eval         # now also scores eval/out/live/*.jsonl
# the score tables alone, printed (vitest hides a passing test's console):
npx vitest run --config eval/vitest.config.ts eval/live-score.eval.ts --disableConsoleIntercept
```

| flag | |
|---|---|
| `--docs=a,b` | only these documents |
| `--kinds=list,none` | only these kinds of question (24.0) |
| `--limit=N` | at most N questions, taken round-robin across documents and kinds (40.0), so `--docs=a,b,c --limit=12` covers every document and kind; 3 by default with no key |
| `--repeat=N` | ask each question N times; every run is a separate line with its `run` number (24.0) |
| `--timeout=ms` | per question, 240 s by default; rate-limit waits (429) count against it |
| `--out=file` | where to write the recording |

### Questions (24.0)

`questions.ts` holds 114 questions in five kinds — the first 36 are the
single lookups the search suite gates on; the rest were added for the live
baseline (review 2026-10-18 §2.4):

| kind | count | what a right answer does | what is recorded with it |
|---|---:|---|---|
| `lookup` | 36 | cites the page carrying `answer` | — |
| `list` | 26 | enumerates several items or reads a table | `answers` (one wording per page), `facts` |
| `crossPage` | 17 | combines facts from two or more pages, citing each | `answers` (one per page; `given` is one the question quotes itself, and its page is not asked for), `facts` |
| `none` | 15 | says the document does not contain it, citing nothing as the answer | — |
| `scanned` | 20 | a lookup on the real scan (`vicksburg-ocr`, the only scanned document), whose OCR text has its own misspellings | `answer`, `facts` |

Wordings and facts were read off the extracted page text, never written from
memory; every wording is on some page and every fact is in the document (a
cross-page fact may be a product of two that are — 10% of the contract total).
`facts` match under the same normalisation as wordings, plus thousands
separators; an array is a set of alternatives ("三十六个月" or "36个月").
Each question has a stable id, `<doc>/<kind>-<n>`, so new questions are
appended to their group, never inserted.

### What a recording holds, and how it is scored

Each line: `id`, `kind`, `run`, the question, the wordings and facts it was
asked with, the answer, `steps`, `toolCalls` (the tool names called at each
step), token usage, and the citation chips as the app showed them. The scorer
reads the wordings and facts from the recording itself, so a baseline stays
scoreable after `questions.ts` changes. Since 40.0, `live-score.eval.ts` scores
citations with the same `locateQuoteAll` + `coCitationsBefore` + `withClaim`
path used in production, reports numeric `mismatch` separately, and asserts a
non-zero answered count when `PW_EVAL_GATE=1` is set in CI.

The per-kind table (printed per recording file, and written to
`eval/out/live-score.md` / `.json`):

| column | meaning |
|---|---|
| located | quoted citations whose words are on the page they name |
| mismatch | located citations whose claim states a figure/unit/date not supported by the quoted passage (40.0) |
| right page | every wording's page is among the cited pages (one wording for a lookup; all of them for a cross-page answer); not scored on `none` |
| facts | mean share of the question's facts the answer states |
| says no | `none` only: the answer says the document does not contain it (English or Chinese patterns, `SAYS_NOT_FOUND`) |
| refused | `none` only: says no **and** carries no located citation — presenting a passage as the answer to a question the document does not answer is not a refusal, even if the text also says "not found" |
| fabricated | quoted citations whose words are on no page of the document at all (an invented quote, not a wrong page), of quoted citations |
| tools | mean tool calls per answer |

With no key, the scripted model answers each kind the way the scorer needs to
see exercised: a lookup cites once right and once with an invented quote; a
list or cross-page answer cites every wording and states the facts (a
cross-page question searches twice); a `none` answer says "not in the
document". Its numbers check the plumbing, not a model.

### The workflow

`.github/workflows/live-eval.yml` (manual: *Actions → Live eval → Run
workflow*) runs the whole thing on a GitHub runner: extracts the corpus
(Rust, `npm run eval:fetch`, `npm run eval`), installs Playwright's Chromium,
starts the dev server, runs `eval:live` with the `repeat`, `docs` and `limit`
inputs, scores, and uploads the JSONL with `live-score.md` / `.json` as an
artifact (the score table also goes to the run summary).

It uses GitHub Models with the run's own `GITHUB_TOKEN` (`permissions:
models: read`; model `openai/gpt-4o-mini` by default). When a
`PW_EVAL_API_KEY` repository secret exists it is used instead, against the
`PW_EVAL_BASE_URL` secret (OpenAI when unset), with the `model` input passed
through as `PW_EVAL_MODEL` — name the model as that provider does. A baseline
worth keeping is committed under `eval/baselines/`.

`eval/live/run.mjs` drives the real app in Chromium — the agent is assembled
across too many modules to call directly — with the Tauri shell mocked from
the extractor's output, and forwards the app's model requests to
`PW_EVAL_BASE_URL`. The key is read from the environment, sent only there, and
never written to a recording. With no key it runs a scripted model, so the whole
path can be checked for free. Recordings worth keeping for comparison can be
committed under `eval/baselines/`.

The sentence columns run each recorded answer through the same split and the
same state rule the app's line under an answer uses (`answer-sentences.ts`),
over the corpus pages the recording was made against — so the number the reader
would see is measured, not a copy of it.

### Two runs that can be compared

`eval:live` asks at temperature 0 with a fixed seed (61.0), so two recordings of
the same questions differ by the app and not by the draw. `--seed=N` is the seed
of the first time a question is asked, and each `--repeat` takes the next one;
the recording keeps both. `--sampled` leaves sampling as a reader has it, and is
needed for a model that refuses a temperature. Not every server honours a seed.

A recording is scored again with no model, after the scorer changed or from
another machine:

```
PW_EVAL_RECORDING=path/to/run.jsonl npm run eval -- eval/live-score.eval.ts
```

"Supported" is the share of quotes found on their page whose own words say what
the sentence before them says. `eval/support.eval.ts` holds the rule that decides
it to sentences and quotes whose answer is known (`claims/quotes.json`, labelled
by hand), in both directions.

## Corpus

`eval/corpus/*.pdf` are generated and committed — see `build.mjs` and
`build_reportlab.py` for what each exercises (two typesetters, CJK, two columns,
running headers, tables, words hyphenated across lines). Sources are either
licences that permit verbatim copies or text written for this corpus.
`eval/corpus/fetched/` holds real documents made by producers nobody here chose;
see `fetch.mjs`.

## Extraction

`eval/extract` is a small Rust binary that includes `src-tauri/src/inspect.rs`
by path, so the evaluation reads PDFs with the code that ships — without Tauri's
system dependencies. Its output is cached in `eval/out/` (ignored by git).
