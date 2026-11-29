/**
 * Deterministic, high-precision semantic contradiction checks between a cited
 * claim sentence and the local passage around its located quote (26.0).
 *
 * Designed around zero-false-alarm discipline: a contradiction is reported ONLY
 * when both the claim and the passage contain explicit, anchored opposite poles
 * (e.g. prohibition vs permission on the same verb, lower-bound vs upper-bound
 * comparator on the same figure, "within N days" vs "after N days", "increased"
 * vs "decreased" on the same figure, or swapped contract parties on the same
 * obligation when the passage names only one party).
 */
import { quantities, statedAsLoss, statedIn } from "./quantities";

const CONDITIONAL_ESCAPE_EN = /\b(?:unless|except|provided\s+that|save\s+where|other\s+than)\b/i;
const CONDITIONAL_QUALIFIER_EN =
  /\b(?:if|when|where|subject\s+to|approved|authorized|with\b[^.;\n]{0,40}\b(?:consent|approval|permission|authorization)|without\b[^.;\n]{0,40}\b(?:consent|approval|permission|authorization))\b/i;
const CONDITIONAL_ESCAPE_ZH = /(?:除非|但书|但.*除外|另有约定除外|经.*同意除外)/;
const CONDITIONAL_QUALIFIER_ZH = /(?:若|如果|在.*情况下|经.*(?:同意|批准|许可|授权)|未经.*(?:同意|批准|许可|授权))/;

interface LexicalPair {
  label: string;
  neg: RegExp;
  pos: RegExp;
}

const LEXICAL_ANTONYMS: readonly LexicalPair[] = [
  {
    label: "non-refundable ↔ refundable",
    neg: /\b(?:non-refundable|not\s+refundable)\b|不可退还|不予退还|概不退还/i,
    pos: /(?<!\bnon-)(?<!\bnot\s)\brefundable\b|(?<![不未])可退还|予以退还/i,
  },
  {
    label: "irrevocable ↔ revocable",
    neg: /\b(?:irrevocable|not\s+revocable)\b|不可撤销/i,
    pos: /(?<!\bnot\s)\brevocable\b|(?<![不未])可撤销/i,
  },
  {
    label: "non-transferable ↔ transferable",
    neg: /\b(?:non-transferable|non-assignable|not\s+transferable|not\s+assignable)\b|不得转让|不可转让/i,
    pos: /(?<!\bnon-)(?<!\bnot\s)\b(?:transferable|assignable)\b|(?<!不得|不可)可以?转让/i,
  },
  {
    label: "exclusive ↔ non-exclusive",
    neg: /\bnon-exclusive\b|非独家|非排他/i,
    pos: /(?<!\bnon-)\bexclusive\b|(?<!非)(?:独家|排他)/i,
  },
];

function verbStemEn(word: string): string {
  const w = word.toLowerCase();
  if (w.length <= 4) return w;
  if (w.endsWith("ing") && w.length > 5) return w.slice(0, -3);
  if (w.endsWith("ed") && w.length > 4) return w.slice(0, -2);
  if (w.endsWith("es") && w.length > 4) return w.slice(0, -2);
  if (w.endsWith("s") && !w.endsWith("ss") && w.length > 4) return w.slice(0, -1);
  return w;
}

// Three-letter verbs (`pay`, `use`, `sue`) count since v31 B5; the short words
// a modal is followed by that are not verbs do not.
const EN_STOP_VERBS = new Set([
  "have", "been", "make", "take", "give", "this", "that", "with", "from",
  "not", "the", "any", "all", "own", "its", "and", "for", "you", "our", "now", "too", "per",
]);

function extractModalVerbsEn(text: string, re: RegExp): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(re)) {
    const raw = (m[1] ?? m[2])?.toLowerCase() ?? "";
    if (raw.length >= 3 && !EN_STOP_VERBS.has(raw)) out.add(verbStemEn(raw));
  }
  return out;
}

function extractModalVerbsZh(text: string, re: RegExp): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(re)) {
    const v = m[1];
    if (v && v.length >= 2) out.add(v.slice(0, 2));
  }
  return out;
}

const EN_PROHIBIT_VERB =
  /\b(?:shall\s+not|must\s+not|may\s+not|cannot|can't|is\s+not\s+permitted\s+to|are\s+not\s+permitted\s+to|is\s+prohibited\s+from|are\s+prohibited\s+from)\s+(?!(?:be\s+)?(?:required|obliged|obligated|bound)\s+to\b)(?:be\s+)?([a-z]{3,})\b/gi;
const EN_PERMIT_OR_OBLIGE_VERB =
  /(?<!\bnot\s)\b(?:may|can|shall(?!\s+not\b)|must(?!\s+not\b)|is\s+permitted\s+to|are\s+permitted\s+to|is\s+entitled\s+to|are\s+entitled\s+to|has\s+the\s+right\s+to|have\s+the\s+right\s+to|is\s+required\s+to|are\s+required\s+to)\s+(?:freely\s+|be\s+)?([a-z]{3,})\b/gi;
/**
 * A duty, and the absence of one, on a verb (v31 B5). "The Buyer shall not be
 * required to reimburse" was read as a prohibition on `required`, so "the
 * Buyer must reimburse" passed. No duty contradicts a duty; it does not
 * contradict a permission ("may reimburse"), so it is its own pair.
 */
const EN_DUTY_VERB =
  /(?<!\bnot\s)\b(?:shall\s+be\s+(?:required|obliged|obligated)\s+to|shall(?!\s+not\b)|must(?!\s+not\b)|(?:is|are)\s+(?:required|obliged|obligated|bound)\s+to|(?:has|have)\s+to)\s+(?:be\s+)?([a-z]{3,})\b/gi;
const EN_NO_DUTY_VERB =
  /\b(?:(?:shall|will|need|must)\s+not\s+be|(?:is|are)\s+not|(?:is|are)\s+under\s+no|(?:has|have)\s+no|no)\s+(?:required|obliged|obligated|bound|obligation)\s+to\s+([a-z]{3,})\b|\b(?:need\s+not|(?:does|do)\s+not\s+have\s+to)\s+([a-z]{3,})\b/gi;

const ZH_PROHIBIT_VERB = /(?:不得|禁止|严禁|无权|不承担|无需)\s*([一-鿿]{2,4})/g;
const ZH_PERMIT_OR_OBLIGE_VERB = /(?<!不得|禁止|严禁|无|不|免于)(?:有权|可以|允许|准予|应当|必须)\s*([一-鿿]{2,4})/g;

function stripExceptionTailEn(text: string): string {
  return text.replace(
    /[,;—–-]?\s*\b(?:unless|except|provided\s+that|save\s+where|other\s+than)\b[\s\S]*$/i,
    "",
  );
}

function stripExceptionTailZh(text: string): string {
  return text.replace(/[，；、]?\s*(?:除非|但书|但[^\n。；]*除外|另有约定除外|经[^\n。；]*同意除外)[\s\S]*$/, "");
}

type BoundPole = "lower" | "upper";

function comparatorsForNumber(text: string, numText: string): BoundPole[] {
  if (!numText) return [];
  const lowerText = text.toLowerCase();
  const needle = numText.toLowerCase();
  const poles: BoundPole[] = [];
  let from = 0;
  while (from <= lowerText.length - needle.length) {
    const idx = lowerText.indexOf(needle, from);
    if (idx < 0) break;
    from = idx + Math.max(1, needle.length);
    const before = text.slice(Math.max(0, idx - 32), idx);
    const after = text.slice(idx + numText.length, idx + numText.length + 14);

    const isLower =
      /\b(?:at\s+least|no\s+less\s+than|not\s+less\s+than|minimum\s+of)\s*$/i.test(before) ||
      /(?<!\bno\s)(?<!\bnot\s)\b(?:more\s+than|greater\s+than|exceeding|over)\s*$/i.test(before) ||
      /(?:>=|≥)\s*$/.test(before) ||
      /(?:不少于|不低于|至少)\s*$/.test(before) ||
      /(?<!不)(?:多于|超过|高于)\s*$/.test(before) ||
      /^\s*(?:个?(?:工作日|自然日|日|天|周|星期|个月|年|小时|%|万元|亿元|元))?\s*(?:以上|或以上)/.test(after);

    const isUpper =
      /\b(?:at\s+most|no\s+more\s+than|not\s+more\s+than|up\s+to|maximum\s+of|capped\s+at|not\s+exceed(?:ing)?)\s*$/i.test(
        before,
      ) ||
      /(?<!\bno\s)(?<!\bnot\s)\b(?:less\s+than|fewer\s+than|under)\s*$/i.test(before) ||
      /(?:<=|≤)\s*$/.test(before) ||
      /(?:不超过|不多于|不高于|至多|最多)\s*$/.test(before) ||
      /(?<!不)(?:少于|低于)\s*$/.test(before) ||
      /^\s*(?:个?(?:工作日|自然日|日|天|周|星期|个月|年|小时|%|万元|亿元|元))?\s*(?:以内|以下|为上限)/.test(after);

    if (isLower && !isUpper) poles.push("lower");
    else if (isUpper && !isLower) poles.push("upper");
  }
  return [...new Set(poles)];
}

type TimePole = "within" | "after";

function deadlinePolesForNumber(text: string, numText: string): TimePole[] {
  if (!numText) return [];
  const lowerText = text.toLowerCase();
  const needle = numText.toLowerCase();
  const poles: TimePole[] = [];
  let from = 0;
  while (from <= lowerText.length - needle.length) {
    const idx = lowerText.indexOf(needle, from);
    if (idx < 0) break;
    from = idx + Math.max(1, needle.length);
    const before = text.slice(Math.max(0, idx - 20), idx);
    const after = text.slice(idx + numText.length, idx + numText.length + 24);

    const isWithin =
      /\b(?:within|no\s+later\s+than|before)\s*$/i.test(before) ||
      /^\s*(?:个?(?:工作日|自然日|日|天|周|星期|个月|年|小时))?\s*(?:内|之内|以内)/.test(after);
    const isAfter =
      /\b(?:after|following|upon\s+expiration\s+of)\s*$/i.test(before) ||
      /^\s*(?:个?(?:工作日|自然日|日|天|周|星期|个月|年|小时))\s*(?:后|之后|以后|届满后)/.test(after);

    if (isWithin && !isAfter) poles.push("within");
    else if (isAfter && !isWithin) poles.push("after");
  }
  return [...new Set(poles)];
}

type TrendPole = "up" | "down";

function trendPolesForNumber(text: string, numText: string): TrendPole[] {
  if (!numText) return [];
  const lowerText = text.toLowerCase();
  const needle = numText.toLowerCase();
  const poles: TrendPole[] = [];
  let from = 0;
  while (from <= lowerText.length - needle.length) {
    const idx = lowerText.indexOf(needle, from);
    if (idx < 0) break;
    from = idx + Math.max(1, needle.length);
    const window = text.slice(Math.max(0, idx - 28), idx + numText.length + 16);
    const up = /\b(?:increased?|grew|risen|rose|up)\b|增长|上升|提高|上调/i.test(window);
    const down = /\b(?:decreased?|fell|dropped|declined|reduced|down)\b|下降|减少|降低|下调/i.test(window);
    if (up && !down) poles.push("up");
    else if (down && !up) poles.push("down");
  }
  return [...new Set(poles)];
}

const PARTY_PAIRS: ReadonlyArray<{
  a: RegExp;
  b: RegExp;
  aName: string;
  bName: string;
  duty: RegExp;
}> = [
  {
    a: /甲方/,
    b: /乙方/,
    aName: "甲方",
    bName: "乙方",
    duty: /承担|支付|赔偿|负责|缴纳|退还|返还|提供担保/,
  },
  {
    a: /\b(?:buyer|purchaser|client|customer)\b/i,
    b: /\b(?:seller|vendor|supplier|contractor)\b/i,
    aName: "Buyer",
    bName: "Seller",
    duty: /\b(?:shall\s+pay|must\s+pay|bears?|indemnif(?:y|ies)|is\s+liable\s+for|is\s+responsible\s+for|reimburses?)\b/i,
  },
  {
    a: /\b(?:landlord|lessor)\b/i,
    b: /\b(?:tenant|lessee)\b/i,
    aName: "Landlord",
    bName: "Tenant",
    duty: /\b(?:shall\s+pay|must\s+pay|bears?|maintains?|repairs?|is\s+responsible\s+for)\b/i,
  },
];

const SKIPPED_NEGATION_EN = /\b(?:not|no|never|without|unless|except|neither|nor|cannot)\b/g;
/**
 * A Chinese negation, not a word that only holds a negation character (v31.1):
 * 不同 "different", 不可抗力 "force majeure", 不动产, 无论, 无形资产, 非常,
 * 非经常性损益, 未来, 未尽事宜 — nor a bound (不超过, 不低于, 未满), which the
 * bound check compares, as BOUND_AFTER_NEGATION leaves "no later than" to it.
 */
const NEGATION_ZH = String.raw`不(?!同|断|少|仅|但|过|久|论|管|可抗力|动产|超过|低于|多于|高于|大于|小于|晚于|早于|迟于|足)|未(?!来|尽事宜|满|超过)|无(?!论|形)|非(?!常|经常性)|没|勿`;
/** An exception's 除, not the 除 of 解除, 扣除, 免除, 删除, 排除 … */
const EXCEPTION_ZH = String.raw`(?<![解扣免删排消清剔拆去])除`;
const SKIPPED_NEGATION_ZH = new RegExp(`(?:${EXCEPTION_ZH}|${NEGATION_ZH})[\\u3400-\\u9fff]?`, "g");
/**
 * A sentence that states the negation in other words accounts for a skipped
 * "not": "is prohibited from assigning" for "may not assign" (Codex on #182).
 * Exceptions (unless, except, 除) still need their own word.
 */
const NEGATIVE_WORDING_EN =
  /\b(?:not|no|never|neither|nor|cannot|without|prohibit\w*|forbid\w*|forbidden|barred|preclud\w*|disallow\w*|refus\w*|den(?:y|ies|ied)|none|nothing)\b/;
const NEGATIVE_WORDING_ZH = new RegExp(`禁止|严禁|${NEGATION_ZH}`);
const EXCEPTION_WORDS = new Set(["unless", "except"]);
/** An exception in other words: "other than digital downloads" for "except digital downloads" (Codex on #182). */
const EXCEPTION_WORDING_EN =
  /\b(?:unless|except(?:ing)?|excluding|exclusive\s+of|other\s+than|save\s+(?:for|that)|apart\s+from|aside\s+from|but\s+not|provided\s+that|only\s+if|so\s+long\s+as|as\s+long\s+as)\b/;
const EXCEPTION_WORDING_ZH = new RegExp(`${EXCEPTION_ZH}|以外|之外|不包括|不含|排除`);
const BOUND_AFTER_NEGATION = /^\s+(?:later|earlier|sooner|more|less|fewer|greater|higher|lower)\s+than\b/;

/**
 * What an ellipsis in the quote left out that the sentence does not account
 * for (v31 R-04): a negation or exception word, or a number, in the page's
 * words the ellipsis stands for, that the sentence does not carry itself.
 * "The Buyer shall … reimburse the Seller" over "shall not be required to
 * reimburse" said "located" until v31. A word the sentence repeats ("may not
 * assign without consent") is accounted for. Reported as `… not …`; the
 * check then reads `mismatch`, so the reader is asked to look at the page.
 */
export function elisionDoubts(claim: string, skipped: readonly string[] | undefined): string[] {
  if (!skipped?.length || !claim) return [];
  const said = claim.normalize("NFKC").toLowerCase().replace(/n't\b/g, " not");
  // With the implicit readings, "third-quarter" carries a skipped Q3 (Codex on #182).
  const saidQs = quantities(claim, { implicit: true });
  const out: string[] = [];
  for (const raw of skipped) {
    const gap = raw.normalize("NFKC").toLowerCase().replace(/n't\b/g, " not");
    for (const m of gap.matchAll(SKIPPED_NEGATION_EN)) {
      // "not only … but also" affirms (Codex on #182).
      if (m[0] === "not" && /^\s+only\b/.test(gap.slice(m.index! + 3))) continue;
      // "no later than", "not more than": a bound, which the bound check compares
      // ("within 30 days" for "no later than 30 days"; Codex on #182).
      if ((m[0] === "no" || m[0] === "not") && BOUND_AFTER_NEGATION.test(gap.slice(m.index! + m[0].length))) continue;
      // "No. 123" numbers something (Codex on #182).
      if (m[0] === "no" && /^\.\s*\d/.test(gap.slice(m.index! + 2))) continue;
      const own = new RegExp(`\\b${m[0]}\\b`).test(said);
      const reworded = EXCEPTION_WORDS.has(m[0]) ? EXCEPTION_WORDING_EN.test(said) : NEGATIVE_WORDING_EN.test(said);
      if (!own && !reworded) out.push(`… ${m[0]} …`);
    }
    for (const m of gap.matchAll(SKIPPED_NEGATION_ZH)) {
      if (!(m[0].startsWith("除") ? EXCEPTION_WORDING_ZH : NEGATIVE_WORDING_ZH).test(said)) out.push(`… ${m[0]} …`);
    }
    for (const q of quantities(raw)) {
      // A figure the sentence writes out as it stands also counts: a skipped
      // "15" of "May …, 2025" sits inside the sentence's whole date (Codex on #182).
      const literal = new RegExp(`(?<![\\d.,\\-\u2212])${q.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d]|[.,]\\d)`);
      const carried =
        statedIn(q, saidQs) || saidQs.some((cq) => statedAsLoss(cq, claim, [q])) || literal.test(claim.normalize("NFKC"));
      if (!carried) out.push(`… ${q.text} …`);
    }
  }
  return [...new Set(out)];
}

/**
 * Return human-readable contradiction tokens when `claim` flips the polarity,
 * bound direction, deadline direction, trend direction, or sole obligated party
 * of `context`; empty array when consistent or indeterminate.
 */
export function polarityMismatch(claim: string, context: string): string[] {
  if (!claim.trim() || !context.trim()) return [];
  const normClaim = claim.normalize("NFKC");
  const normCtx = context.normalize("NFKC");
  const reasons: string[] = [];

  // 1. Direct lexical antonyms (refundable / revocable / transferable / exclusive)
  for (const pair of LEXICAL_ANTONYMS) {
    const claimNeg = pair.neg.test(normClaim);
    const claimPos = pair.pos.test(normClaim);
    const ctxNeg = pair.neg.test(normCtx);
    const ctxPos = pair.pos.test(normCtx);
    if (claimNeg && !claimPos && ctxPos && !ctxNeg) {
      reasons.push(pair.label);
    } else if (claimPos && !claimNeg && ctxNeg && !ctxPos) {
      reasons.push(pair.label);
    }
  }

  // 2. Modal prohibition vs permission/obligation on the SAME verb, scoped to the
  //    main clause so trailing `, except ...` / `，但...除外` provisos do not blind
  //    verification when an unqualified claim flips the main prohibition, while
  //    still allowing honest conditional restatements ("may assign with consent") (30.0).
  const ctxHasEscapeEn = CONDITIONAL_ESCAPE_EN.test(normCtx);
  if (
    !CONDITIONAL_ESCAPE_EN.test(normClaim) &&
    !(ctxHasEscapeEn && CONDITIONAL_QUALIFIER_EN.test(normClaim))
  ) {
    const mainCtxEn = ctxHasEscapeEn ? stripExceptionTailEn(normCtx) : normCtx;
    const cProhibit = extractModalVerbsEn(normClaim, EN_PROHIBIT_VERB);
    const cPermit = extractModalVerbsEn(normClaim, EN_PERMIT_OR_OBLIGE_VERB);
    const pProhibit = extractModalVerbsEn(mainCtxEn, EN_PROHIBIT_VERB);
    const pPermit = extractModalVerbsEn(mainCtxEn, EN_PERMIT_OR_OBLIGE_VERB);
    for (const v of cProhibit) {
      if (pPermit.has(v) && !pProhibit.has(v)) reasons.push(`prohibited vs permitted (${v})`);
    }
    for (const v of cPermit) {
      if (pProhibit.has(v) && !pPermit.has(v)) reasons.push(`permitted vs prohibited (${v})`);
    }
    const cDuty = extractModalVerbsEn(normClaim, EN_DUTY_VERB);
    const cNoDuty = extractModalVerbsEn(normClaim, EN_NO_DUTY_VERB);
    const pDuty = extractModalVerbsEn(mainCtxEn, EN_DUTY_VERB);
    const pNoDuty = extractModalVerbsEn(mainCtxEn, EN_NO_DUTY_VERB);
    for (const v of cDuty) {
      if (pNoDuty.has(v) && !pDuty.has(v)) reasons.push(`required vs not required (${v})`);
    }
    for (const v of cNoDuty) {
      if (pDuty.has(v) && !pNoDuty.has(v)) reasons.push(`not required vs required (${v})`);
    }
  }

  const ctxHasEscapeZh = CONDITIONAL_ESCAPE_ZH.test(normCtx);
  if (
    !CONDITIONAL_ESCAPE_ZH.test(normClaim) &&
    !(ctxHasEscapeZh && CONDITIONAL_QUALIFIER_ZH.test(normClaim))
  ) {
    const mainCtxZh = ctxHasEscapeZh ? stripExceptionTailZh(normCtx) : normCtx;
    const cProhibitZh = extractModalVerbsZh(normClaim, ZH_PROHIBIT_VERB);
    const cPermitZh = extractModalVerbsZh(normClaim, ZH_PERMIT_OR_OBLIGE_VERB);
    const pProhibitZh = extractModalVerbsZh(mainCtxZh, ZH_PROHIBIT_VERB);
    const pPermitZh = extractModalVerbsZh(mainCtxZh, ZH_PERMIT_OR_OBLIGE_VERB);
    for (const v of cProhibitZh) {
      if (pPermitZh.has(v) && !pProhibitZh.has(v)) reasons.push(`不得${v} ↔ 可以${v}`);
    }
    for (const v of cPermitZh) {
      if (pProhibitZh.has(v) && !pPermitZh.has(v)) reasons.push(`可以${v} ↔ 不得${v}`);
    }
  }

  // 3. Shared-quantity bound / deadline / trend flips
  const claimQs = quantities(normClaim);
  const ctxQs = quantities(normCtx, { implicit: true });
  for (const cq of claimQs) {
    const matching = ctxQs.filter((pq) => statedIn(cq, [pq]));
    if (matching.length === 0) continue;

    const cBounds = comparatorsForNumber(normClaim, cq.text);
    if (cBounds.length === 1) {
      const cBound = cBounds[0]!;
      const pBounds = [...new Set(matching.flatMap((pq) => comparatorsForNumber(normCtx, pq.text)))];
      if (pBounds.length === 1 && pBounds[0] !== cBound) {
        reasons.push(`${cq.text} (${cBound === "lower" ? "≥ vs ≤" : "≤ vs ≥"})`);
      }
    }

    const cTimes = deadlinePolesForNumber(normClaim, cq.text);
    if (cTimes.length === 1) {
      const cTime = cTimes[0]!;
      const pTimes = [...new Set(matching.flatMap((pq) => deadlinePolesForNumber(normCtx, pq.text)))];
      if (pTimes.length > 0 && pTimes.every((t) => t !== cTime)) {
        reasons.push(`${cq.text} (${cTime === "within" ? "within vs after" : "after vs within"})`);
      }
    }

    const cTrends = trendPolesForNumber(normClaim, cq.text);
    if (cTrends.length === 1) {
      const cTrend = cTrends[0]!;
      const pTrends = [...new Set(matching.flatMap((pq) => trendPolesForNumber(normCtx, pq.text)))];
      if (pTrends.length > 0 && pTrends.every((t) => t !== cTrend)) {
        reasons.push(`${cq.text} (${cTrend === "up" ? "increase vs decrease" : "decrease vs increase"})`);
      }
    }
  }

  // 4. Sole-party obligation swap (when context mentions ONLY one party and claim names ONLY the opposite party)
  for (const pair of PARTY_PAIRS) {
    if (!pair.duty.test(normClaim) || !pair.duty.test(normCtx)) continue;
    const cA = pair.a.test(normClaim);
    const cB = pair.b.test(normClaim);
    const pA = pair.a.test(normCtx);
    const pB = pair.b.test(normCtx);
    if (cA && !cB && pB && !pA) {
      // Ensure shared action token in ZH
      if (pair.aName === "甲方") {
        const duties = ["承担", "支付", "赔偿", "负责", "缴纳", "退还", "返还"];
        if (!duties.some((d) => normClaim.includes(d) && normCtx.includes(d))) continue;
      }
      reasons.push(`${pair.aName} ↔ ${pair.bName}`);
    } else if (cB && !cA && pA && !pB) {
      if (pair.aName === "甲方") {
        const duties = ["承担", "支付", "赔偿", "负责", "缴纳", "退还", "返还"];
        if (!duties.some((d) => normClaim.includes(d) && normCtx.includes(d))) continue;
      }
      reasons.push(`${pair.bName} ↔ ${pair.aName}`);
    }
  }

  return [...new Set(reasons)];
}
