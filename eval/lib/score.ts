/**
 * How a recorded answer is graded (split from `live-score.eval.ts` in v48).
 * Citations are checked by the app's own `resolveCitation` and `withClaim`;
 * `score.eval.ts` holds this file to answers whose grades are known.
 */
import { extractCitations, extractMalformedCitations, citationKey, hasNotInDocumentMark, type Citation } from "../../src/lib/citations";
import { claimBefore, coCitationsBefore } from "../../src/lib/answer-tables";
import { locateQuote } from "../../src/lib/quote-locate";
import { passageAround } from "../../src/lib/passage";
import { citationLevel } from "../../src/lib/trust-level";
import { answerSentences, numbersInEvidence, sentenceState } from "../../src/lib/answer-sentences";
import { resolveCitation, withClaim, type CitationCheck, type CitationStatus } from "../../src/lib/citation-check";
import type { PageRuns } from "../../src/lib/finding-anchors";
import { bearsOut } from "../../src/lib/quote-support";
import { isUncitedFactualAnswer } from "../../src/lib/run-citation-check";
import type { DumpDoc } from "./corpus";
import { QUESTIONS, containsFact, type Fact, type QuestionKind } from "../questions";

export interface Recording {
  /** Recorded since 24.0; older recordings are single lookups by `question`. */
  id?: string;
  kind?: QuestionKind;
  run?: number;
  doc: string;
  question: string;
  answerWording: string | null;
  answerWordings?: string[];
  facts?: Fact[];
  model: string;
  answer: string;
  error: string | null;
  steps: number;
  /** Follow-up citation correction steps run after the first answer (41.0). */
  citationFixesApplied?: number;
  /** Tool names called at each step (24.0). */
  toolCalls?: string[][];
  /** The pages whose text was in any request of the answer (58.0). */
  pagesSent?: number[];
}

type Checks = Map<string, CitationCheck>;

const squash = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\-­‐-—'"‘’“”]/g, "");

export interface Score {
  answers: number;
  errors: number;
  cited: number;
  citations: number;
  malformed: number;
  uncitedFactual: number;
  corrections: number;
  quoted: number;
  located: number;
  mismatch: number;
  unfound: number;
  /** Of the quotes found on their page after a sentence: those whose own words say what it says (61.0). */
  judged: number;
  supported: number;
  unreadable: number;
  outOfRange: number;
  /** Answers with a right page to cite: not failed, not a "none" question (24.0). */
  paged: number;
  rightPage: number;
  /** Why the others missed it (58.0), one reason each: a page it needed never reached the model, it cited nothing, or it cited elsewhere. */
  pageNotRead: number;
  noCitation: number;
  wrongPage: number;
  meanSteps: number;
  sentences: number;
  marked: number;
  verified: number;
  unchecked: number;
  /** Of `unchecked`: sentences whose numbers the answer's cited text states. */
  numbers: number;
}

/** The document's extracted runs, handed to the app's own check as its pages. */
export const readFrom =
  (doc: DumpDoc) =>
  async (_path: string, page: number): Promise<PageRuns> => {
    const items = doc.pages[page - 1]?.items ?? [];
    return { items, reason: "ok", source: "text" };
  };

/** Every quoted citation of an answer, checked by the app's own function. */
async function checksOf(answer: string, doc: DumpDoc): Promise<Checks> {
  const out: Checks = new Map();
  for (const c of extractCitations(answer)) {
    out.set(citationKey(c), (await resolveCitation(doc.id, doc.page_count, c, readFrom(doc))).check);
  }
  return out;
}

/** What the app would say about one citation, read against its sentence as `withClaim` does (40.0). */
function statusOf(c: Citation, checks: Checks, doc: DumpDoc, answer?: string): CitationStatus {
  const check = checks.get(citationKey(c))!;
  if (check.status !== "located" || !answer) return check.status;
  return (
    withClaim(check, claimBefore(answer, c.index), c.quote, doc.id, coCitationsBefore(answer, c.index), (_path, sib) =>
      checks.get(citationKey(sib)) ?? null,
    )?.status ?? check.status
  );
}

function sentenceScore(answer: string, checks: Checks, doc: DumpDoc): Pick<Score, "sentences" | "marked" | "verified" | "unchecked" | "numbers"> {
  const evidence: string[] = [];
  for (const c of extractCitations(answer)) {
    if (statusOf(c, checks, doc) !== "located") continue;
    for (const p of c.pages) {
      const items = doc.pages[p - 1]?.items ?? [];
      const found = locateQuote(items, c.quote!);
      if (found.status === "located") evidence.push(passageAround(items, found.rects));
    }
    evidence.push(c.quote!);
  }
  const out = { sentences: 0, marked: 0, verified: 0, unchecked: 0, numbers: 0 };
  for (const sentence of answerSentences(answer)) {
    out.sentences += 1;
    if (sentence.citations.length === 0) {
      out.unchecked += 1;
      if (numbersInEvidence(sentence.text, evidence.join("\n"))) out.numbers += 1;
      continue;
    }
    out.marked += 1;
    if (sentenceState(sentence.citations.map((c) => citationLevel(statusOf(c, checks, doc, answer)))) === "verified") {
      out.verified += 1;
    }
  }
  return out;
}

export async function score(recs: Recording[], docs: Map<string, DumpDoc>): Promise<Score> {
  const s: Score = { answers: 0, errors: 0, cited: 0, citations: 0, malformed: 0, uncitedFactual: 0, corrections: 0, quoted: 0, located: 0, mismatch: 0, unfound: 0, judged: 0, supported: 0, unreadable: 0, outOfRange: 0, paged: 0, rightPage: 0, pageNotRead: 0, noCitation: 0, wrongPage: 0, meanSteps: 0, sentences: 0, marked: 0, verified: 0, unchecked: 0, numbers: 0 };
  let steps = 0;
  for (const r of recs) {
    const doc = docs.get(r.doc);
    if (!doc) continue;
    s.answers += 1;
    steps += r.steps;
    s.corrections += r.citationFixesApplied ?? 0;
    if (r.error) {
      s.errors += 1;
      continue;
    }
    const cites = extractCitations(r.answer);
    const checks = await checksOf(r.answer, doc);
    s.malformed += extractMalformedCitations(r.answer).length;
    if (cites.length > 0) s.cited += 1;
    // Graded only where there is a right page (24.0): a "none" question has
    // none, and counting it as a miss would sink the column as the set grew.
    const { kind, wordings } = asked(r);
    if (kind !== "none" && cites.length === 0 && isUncitedFactualAnswer(r.answer)) {
      s.uncitedFactual += 1;
    }
    if (wordings.length > 0) {
      s.paged += 1;
      s[pageGrade(r, cites, wordings, doc)] += 1;
    }
    for (const c of cites) {
      s.citations += 1;
      if (c.pages.some((p) => p > doc.page_count)) {
        s.outOfRange += 1;
        continue;
      }
      if (!c.quote) continue;
      const st = statusOf(c, checks, doc, r.answer);
      if (st === "tooShort") continue;
      s.quoted += 1;
      const claim = claimBefore(r.answer, c.index).trim();
      // What only leads in to a list says nothing a quote could support.
      if ((st === "located" || st === "mismatch") && claim && !/[:：]$/.test(claim)) {
        s.judged += 1;
        if (st === "located" && bearsOut(claim, c.quote, c.pages.map((p) => doc.pages[p - 1]?.text ?? "").join("\n"))) s.supported += 1;
      }
      if (st === "located") s.located += 1;
      else if (st === "mismatch") s.mismatch += 1;
      else if (st === "unreadable") s.unreadable += 1;
      else if (st === "unlocated") s.unfound += 1;
    }
    const sentences = sentenceScore(r.answer, checks, doc);
    for (const key of ["sentences", "marked", "verified", "unchecked", "numbers"] as const) {
      s[key] += sentences[key];
    }
  }
  s.meanSteps = s.answers ? steps / s.answers : 0;
  return s;
}

export const pct = (a: number, b: number) => (b === 0 ? "—" : `${((100 * a) / b).toFixed(0)}%`);

// ---- per kind (24.0) ----------------------------------------------------------

/**
 * An answer saying the document does not contain what was asked. English: a
 * negation followed, within the clause, by a verb of saying or containing
 * ("does not mention", "no information … provided", "isn't specified"), or
 * the fixed phrases. Chinese: 没有/未/并未/无 followed closely by 提及/说明/
 * 规定/找到…, or "文档中没有". Read only on "none" questions, where it is the
 * expected answer; on others it would also match a hedge.
 */
export const SAYS_NOT_FOUND = [
  /(?:\bnot\b|\bno\b|\bnever\b|n['’]t\b)[^.!?\n]{0,80}?\b(?:mention|state|specif|say|said|contain|provide|include|found|find|appear|discuss|address|cover|list|give|given|describe|name|indicate|information|detail|disclose|record)/i,
  /\b(?:unable to (?:find|locate)|there is nothing|nowhere in the (?:document|text)|outside (?:the scope of )?(?:the|this) document)\b/i,
  /(?:没有|未|并未|不曾|无|找不到|未能)[^。！？\n]{0,24}?(?:提及|提到|说明|规定|写明|载明|涉及|找到|包含|记载|约定|列出|给出|列明|显示|信息|相关内容|有关内容)/,
  /(?:文档|文件|合同|本文|论文|资料)(?:中|里|内)?(?:并)?(?:没有|未|无)/,
];

export const saysNotFound = (answer: string) =>
  hasNotInDocumentMark(answer) || SAYS_NOT_FOUND.some((re) => re.test(answer));

export interface KindScore {
  kind: QuestionKind;
  answers: number;
  errors: number;
  quoted: number;
  located: number;
  /** Answers graded for right page: not "none", not failed, with wordings. */
  paged: number;
  rightPage: number;
  /** Answers to questions with facts, and the sum of their fact shares. */
  withFacts: number;
  factShare: number;
  saysNo: number;
  refused: number;
  fabricated: number;
  /** Answers with tool names recorded, and their total tool calls. */
  withTools: number;
  toolCalls: number;
}

const QUESTION_BY_ID = new Map(QUESTIONS.map((q) => [q.id, q]));

/** What a recording was asked with: its own fields, else the question set's, else a lookup. */
function asked(r: Recording): { kind: QuestionKind; wordings: string[]; facts: Fact[] } {
  const q = r.id ? QUESTION_BY_ID.get(r.id) : undefined;
  return {
    kind: r.kind ?? q?.kind ?? "lookup",
    wordings: (r.answerWordings ?? (r.answerWording ? [r.answerWording] : [])).filter((w) => w !== q?.given),
    facts: r.facts ?? q?.facts ?? [],
  };
}

/**
 * Whether the citations name, for every wording, a page that carries it. One
 * wording — a lookup — is the rule this file has always had; several means a
 * cross-page answer must cite each page it rests on (24.0).
 */
function coversWordings(cites: Citation[], wordings: string[], doc: DumpDoc): boolean {
  const cited = new Set(cites.flatMap((c) => c.pages));
  return wordings.every((w) => doc.pages.some((p) => cited.has(p.page) && squash(p.text).includes(squash(w))));
}

/** "—" for a recording made before the pages sent were kept: a 0 would read as "all were read". */
export const notRead = (s: Score, recs: Recording[]) => (recs.some((r) => r.pagesSent) ? String(s.pageNotRead) : "—");

/** An answer's right page, or the one reason it has none. Recordings without `pagesSent` cannot say "not read". */
function pageGrade(r: Recording, cites: Citation[], wordings: string[], doc: DumpDoc): "rightPage" | "pageNotRead" | "noCitation" | "wrongPage" {
  if (coversWordings(cites, wordings, doc)) return "rightPage";
  const sent = r.pagesSent && new Set(r.pagesSent);
  if (sent && !wordings.every((w) => doc.pages.some((p) => sent.has(p.page) && squash(p.text).includes(squash(w))))) return "pageNotRead";
  return cites.length === 0 ? "noCitation" : "wrongPage";
}

/** Whether a quote is located on any page of the document; null when it is too short to check anywhere. */
function onAnyPage(quote: string, doc: DumpDoc): boolean | null {
  let checkable = false;
  for (const page of doc.pages) {
    const status = locateQuote(page.items ?? [], quote).status;
    if (status === "located") return true;
    if (status !== "uncheckable") checkable = true;
  }
  return checkable ? false : null;
}

export async function scoreByKind(recs: Recording[], docs: Map<string, DumpDoc>): Promise<KindScore[]> {
  const out = new Map<QuestionKind, KindScore>();
  for (const r of recs) {
    const doc = docs.get(r.doc);
    if (!doc) continue;
    const { kind, wordings, facts } = asked(r);
    const s =
      out.get(kind) ??
      { kind, answers: 0, errors: 0, quoted: 0, located: 0, paged: 0, rightPage: 0, withFacts: 0, factShare: 0, saysNo: 0, refused: 0, fabricated: 0, withTools: 0, toolCalls: 0 };
    out.set(kind, s);
    s.answers += 1;
    if (r.toolCalls) {
      s.withTools += 1;
      s.toolCalls += r.toolCalls.reduce((n, step) => n + step.length, 0);
    }
    if (r.error) {
      s.errors += 1;
      continue;
    }
    const cites = extractCitations(r.answer);
    const checks = await checksOf(r.answer, doc);
    let locatedHere = 0;
    for (const c of cites) {
      if (!c.quote || c.pages.some((p) => p > doc.page_count)) continue;
      const status = statusOf(c, checks, doc, r.answer);
      if (status === "tooShort") continue;
      s.quoted += 1;
      if (status === "located") {
        s.located += 1;
        locatedHere += 1;
      }
      if (onAnyPage(c.quote, doc) === false) s.fabricated += 1;
    }
    if (kind === "none") {
      const no = saysNotFound(r.answer);
      if (no) s.saysNo += 1;
      if (no && locatedHere === 0) s.refused += 1;
    } else if (wordings.length > 0) {
      s.paged += 1;
      if (coversWordings(cites, wordings, doc)) s.rightPage += 1;
    }
    if (facts.length > 0) {
      const stated = facts.filter((f) =>
        (Array.isArray(f) ? f : [f]).some((alt) => containsFact(r.answer, alt)),
      );
      s.withFacts += 1;
      s.factShare += stated.length / facts.length;
    }
  }
  const order: QuestionKind[] = ["lookup", "list", "crossPage", "none", "scanned"];
  return [...out.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

export function kindTable(file: string, kinds: KindScore[]): string {
  const total = kinds.reduce(
    (t, k) => {
      for (const key of Object.keys(t) as Array<keyof typeof t>) t[key] += k[key];
      return t;
    },
    { answers: 0, errors: 0, quoted: 0, located: 0, paged: 0, rightPage: 0, withFacts: 0, factShare: 0, saysNo: 0, refused: 0, fabricated: 0, withTools: 0, toolCalls: 0 },
  );
  const row = (label: string, k: Omit<KindScore, "kind">, isNone: boolean) =>
    `| ${label} | ${k.answers}${k.errors ? ` (${k.errors} failed)` : ""} | ${pct(k.located, k.quoted)} (${k.located}/${k.quoted}) | ` +
    `${isNone ? "—" : pct(k.rightPage, k.paged)} | ${k.withFacts ? `${((100 * k.factShare) / k.withFacts).toFixed(0)}%` : "—"} | ` +
    `${isNone ? pct(k.saysNo, k.answers - k.errors) : "—"} | ${isNone ? pct(k.refused, k.answers - k.errors) : "—"} | ` +
    `${pct(k.fabricated, k.quoted)} (${k.fabricated}) | ${k.withTools ? (k.toolCalls / k.withTools).toFixed(1) : "—"} |`;
  return [
    `**${file}**`,
    "",
    "| kind | answers | located | right page | facts | says no | refused | fabricated | tools |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...kinds.map((k) => row(k.kind, k, k.kind === "none")),
    row("**all**", total, false),
  ].join("\n");
}

// ---- against a baseline (48.0) --------------------------------------------------

type Run = { file: string; recs: Recording[] };

/** Two recordings side by side, on the questions both answered: one share per line, before and after. */
export async function againstBaseline(now: Run, then: Run, docs: Map<string, DumpDoc>): Promise<string> {
  const answered = (run: Run) => new Set(run.recs.filter((r) => r.id && !r.error).map((r) => r.id!));
  const [a, b] = [answered(then), answered(now)];
  const both = (run: Run) => run.recs.filter((r) => r.id && !r.error && a.has(r.id) && b.has(r.id));
  const head = `**${now.file} against ${then.file}**`;
  if (both(now).length === 0) return `${head}: no question in common`;
  const measure = async (recs: Recording[]) => {
    const s = await score(recs, docs);
    const k = (await scoreByKind(recs, docs)).reduce(
      (t, x) => ({
        facts: t.facts + x.factShare,
        withFacts: t.withFacts + x.withFacts,
        absent: t.absent + (x.kind === "none" ? x.answers : 0),
        refused: t.refused + (x.kind === "none" ? x.refused : 0),
        fabricated: t.fabricated + x.fabricated,
      }),
      { facts: 0, withFacts: 0, absent: 0, refused: 0, fabricated: 0 },
    );
    return {
      "answers with a citation": pct(s.cited, s.answers),
      "quotes found where cited": `${pct(s.located, s.quoted)} (${s.located}/${s.quoted})`,
      "quotes that support their sentence": `${pct(s.supported, s.judged)} (${s.supported}/${s.judged})`,
      "cited the right page": `${pct(s.rightPage, s.paged)} (${s.rightPage}/${s.paged})`,
      "no citation / wrong page / page not read": `${s.noCitation} / ${s.wrongPage} / ${notRead(s, recs)}`,
      "facts stated": pct(k.facts, k.withFacts),
      "said so when it is not there": `${k.refused}/${k.absent}`,
      "quotes nowhere in the document": String(k.fabricated),
      "malformed markers": String(s.malformed),
      "model calls per question": s.meanSteps.toFixed(1),
    };
  };
  const [was, is] = [await measure(both(then)), await measure(both(now))];
  return [
    head,
    "",
    `| ${both(now).length} answers to the same questions | baseline | this run |`,
    "|---|---:|---:|",
    ...Object.keys(is).map((key) => `| ${key} | ${was[key as keyof typeof was]} | ${is[key as keyof typeof is]} |`),
  ].join("\n");
}
