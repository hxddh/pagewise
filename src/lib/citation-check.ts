/**
 * Whether a citation in an answer is on the page it names.
 *
 * The same check the record has run on findings since 10.0 — `locateQuote`
 * against the page's own text runs, fetched once per page through `pageRuns` —
 * now run on every citation in every answer. Local, deterministic, and no
 * model call: the page either carries the words or it does not.
 *
 * THE STATES, AND THE ONE THAT MUST NEVER BE WRONG. `unlocated` tells a reader
 * that the assistant quoted words its page does not have. 12.0 found that
 * sentence being said about every scanned page, because a page with no text
 * layer was searched as an empty list. So it is said only when every named
 * page was read, had text, and lacked the words; a page that could not be
 * read makes the citation `unreadable` instead — unchecked, not doubted.
 *
 * Results are cached per document and page and quote, and cleared with the
 * page runs when the document changes, so a synchronous reader — the note
 * built at send time that tells the model which of its citations failed — can
 * read what the chips already worked out without waiting on IPC.
 */
import { pageRuns } from "./finding-anchors";
import { ocrEnabled } from "./ocr/ocr-service";
import { onOcrTextReplaced } from "./ocr/ocr-events";
import { locateQuoteAll } from "./quote-locate";
import {
  citationKey,
  extractCitations,
  type Citation,
} from "./citations";
import type { PdfRect } from "./types";
import { claimBefore, coCitationsBefore } from "./answer-tables";
import { passageAround, tableSliceAround, type TableSlice } from "./passage";
import { quantities, statedIn, unstatedQuantities } from "./quantities";
import { locateAcrossOnPagesWithItems, locateOnPage } from "./struck-runs";

/**
 * Negation, exception, or reversal words that invert a legal/factual obligation
 * when hidden inside an elided quote's `…` gap (41.0).
 */
const ELIDED_NEGATION_RE =
  /\b(?:not|no|never|neither|nor|except|unless|without|excluding|exempt|waive|void|null|forbid(?:den|s)?|prohibit(?:ed|s)?|cannot|can't|won't|wouldn't|shouldn't|mustn't)\b|不得|不可|不应|不承担|不适用|不予|不含|不包括|并非|无权|免除|除外|除非|禁止/gi;

/** Additive or non-restrictive phrases whose `not`/`without` does not reverse an obligation (41.0). */
const NON_NEGATING_ELISION_RE =
  /\b(?:not\s+(?:only|merely|just|less\s+than|limited\s+to)|without\s+(?:limitation|limiting|prejudice))\b|不仅|不但|不止|不限于|包括但不限于|无限制/gi;

/** Claim words acknowledging that the cited text was deleted/revised (42.0). */
const REVISION_ACK_RE =
  /\b(?:revised|deleted|struck(?:\s*-?\s*out)?|crossed\s+out|removed|replaced|previously|formerly|originally|changed\s+from|redline(?:d)?|prior\s+(?:version|draft)|superseded|omitted\s+in\s+the\s+revision)\b|修订|修改前|删除|删去|划掉|划除|原为|原条款|原本|改为|变更前|红线/i;

/** Safe non-prohibitive uses of `no`/`not`/`without`/`无` stripped before clause negation checks (42.0). */
const SAFE_CLAUSE_NEG_RE =
  /\b(?:(?:(?:shall|must|will|may)\s+)?not\s+(?:(?:to\s+)?(?:exceed|surpass)|be\s+(?:more|greater|less|fewer|higher|lower|later|earlier)\s+than)|not\s+(?:only|merely|just|less\s+than|more\s+than|later\s+than|earlier\s+than|limited\s+to)|no\s+(?:later|less|more|fewer|earlier)\s+than|no\s+(?:further|additional)\s+(?:cost|charge|fee)|without\s+(?:limitation|limiting|prejudice|delay|prior\s+notice|charge))\b|无故障|不得(?:超过|低于|高于|少于|多于|晚于|早于)|不超过|不少于|不低于|不高于|不晚于|不限于|不止|不仅|无限制/gi;

/** Hard prohibitive / exculpatory obligation predicates in a source clause (42.0). */
const PROHIBITIVE_PREDICATE_RE =
  /\b(?:shall\s+not|must\s+not|may\s+not|will\s+not\s+be\s+liable|is\s+not\s+liable|are\s+not\s+liable|not\s+responsible|no\s+warranty|without\s+warranty|non[- ]refundable|is\s+prohibited|are\s+prohibited|strictly\s+forbidden|never\s+be\s+liable|exempt\s+from\s+liability|disclaims?\s+all\s+warrant(?:y|ies))\b|不得|严禁|禁止|不承担(?:任何)?(?:责任|义务|赔偿)|不予退还|不可退还|概不负责|免除(?:其)?(?:责任|义务)/i;

/**
 * Idioms whose `no` / `not` / `without` negate nothing (v43): "at no extra
 * cost" does not acknowledge that fees are non-refundable.
 */
const CLAIM_NEG_IDIOM_RE =
  /\b(?:at\s+no\s+(?:extra\s+|additional\s+)?(?:cost|charge)|no\s+(?:later|earlier|less|more|fewer|sooner)\s+than|not\s+(?:only|merely|just|less\s+than|more\s+than|later\s+than|earlier\s+than|limited\s+to|to\s+exceed)|(?:can|could|may|must|shall|will)\s*not\s+(?:exceed|surpass)|no\s+(?:doubt|matter)|without\s+(?:limitation|limiting|prejudice|delay))\b/gi;

/**
 * A claim that negates its predicate (v43), read as words: `not`, `no`,
 * `cannot`, `may not`, `prohibited`, `non-refundable`, 不得 / 不应 / 无权 /
 * 未经 / 禁止 / 不 before a verb. v42 accepted any negative-looking token —
 * the 不 of 不动产, the 非 of 非公开, the `without` of "without consent", the
 * `no` of "at no extra cost" — and so let "乙方可以出售该不动产" stand for
 * "乙方不得出售该不动产".
 */
const CLAIM_NEG_RE =
  /\b(?:not|never|neither|nor|no|none|nothing|nobody|cannot|can't|won't|wouldn't|shouldn't|mustn't|isn't|aren't|doesn't|don't|didn't|wasn't|weren't|unable|prohibit\w*|forbid\w*|ban(?:ned|s)?|barred|disallow\w*|preclud\w*|disclaim\w*|exempt\w*|waive[sd]?|non[- ]?(?:refundable|transferable|assignable|cancell?able|returnable|negotiable|compete|solicit\w*))\b|不(?!动产|可抗力|良|当得利|定期|特定|锈钢|仅|但|止|限于|少于|低于|超过|高于|晚于|早于|多于)|未(?!来|成年|满)|无(?:权|需|须|法|义务|责任)|并非|非经|没有|没|禁止|严禁|免(?:除|于|责)/i;

function claimNegates(claim: string): boolean {
  return CLAIM_NEG_RE.test(claim.normalize("NFKC").replace(CLAIM_NEG_IDIOM_RE, " "));
}

/**
 * "shall not assign … without the Seller's written consent" is "assignment
 * requires the Seller's consent" (v43): a prohibition lifted by consent is a
 * consent requirement, and a claim that says so states it honestly.
 */
const PROHIBITED_WITHOUT_CONSENT_RE =
  /\b(?:shall|must|may|will)\s+not\b[^.;]{0,120}?\bwithout\b[^.;]{0,60}?\b(?:consent|approval|permission|authori[sz]ation|agreement)\b|未经[^。；;]{0,30}?(?:同意|批准|许可|授权)[^。；;]{0,6}?不得/i;
const CLAIM_REQUIRES_CONSENT_RE =
  /\b(?:requires?|required|subject\s+to|conditional\s+(?:up)?on|needs?|only\s+with|must\s+(?:first\s+)?(?:obtain|get|seek|have))\b[^.;]{0,60}?\b(?:consent|approval|permission|authori[sz]ation|agreement)\b|(?:须|需|需要|必须|应当?)(?:事先|预先)?(?:经|取得|获得|征得)[^。；;]{0,20}?(?:同意|批准|许可|授权)/i;

const UPPER_BOUND_RE =
  /\b(?:at\s+most|up\s+to|not\s+(?:to\s+)?exceed|(?:shall|must|may|will|does|do|can)\s*not\s+exceed|cannot\s+exceed|can't\s+exceed|no\s+more\s+than|not\s+more\s+than|no\s+greater\s+than|maximum(?:\s+of)?|max\.?|a\s+cap\s+of|cap(?:ped)?\s+(?:at|of)|capped|ceiling\s+of|limited\s+to|no\s+later\s+than|not\s+later\s+than)\b|不得(?:超过|高于|晚于)|不超过|不高于|至多|最多|最高|上限|封顶|不晚于/gi;
const LOWER_BOUND_RE =
  /\b(?:at\s+least|no\s+less\s+than|not\s+less\s+than|no\s+fewer\s+than|not\s+fewer\s+than|minimum(?:\s+of)?|min\.?|at\s+a\s+minimum|a\s+floor\s+of|floor\s+of)\b|不得(?:低于|少于)|不少于|不低于|至少|最少|最低|下限/gi;
/**
 * A claim that puts the figure as a floor or lets it be passed (v43):
 * "Liability may exceed $1M" flips "shall not exceed $1M" as surely as "at
 * least $1M" does. Read only after the upper-bound phrases are taken out, so
 * "no more than" is not "more than".
 */
const PERMISSIVE_ABOVE_RE =
  /\b(?:(?:may|can|could|might|will|is\s+(?:allowed|permitted)\s+to)\s+(?:exceed|surpass|be\s+(?:more|greater|higher)\s+than)|exceeds?|exceeding|in\s+excess\s+of|more\s+than|greater\s+than|over|above)\b|可以?超过|超过|高于|多于|以上/i;
/**
 * A deadline counted back from an event (v43): "no later than 30 days before
 * renewal" is a minimum lead time — the same as "at least 30 days before" —
 * and "no earlier than 30 days before" a maximum one.
 */
const DEADLINE_BEFORE_RE =
  /\b(?:(no|not)\s+(later|earlier|sooner)\s+than|(at\s+least|at\s+most))\s+([^.;,]{1,30}?)\s+(?:before|prior\s+to|preceding|in\s+advance\s+of)\b|(不晚于|不早于|至少|最迟)[^，。；;]{0,16}?(?:之前|以前|前)/gi;

/** Which way the bounds in `text` run, with deadlines before an event read as lead times (v43). */
function boundDirections(text: string, permissive: boolean): { upper: boolean; lower: boolean } {
  let upper = false;
  let lower = false;
  const rest = text.normalize("NFKC").replace(DEADLINE_BEFORE_RE, (m, _no, dir: string | undefined, atLeastMost: string | undefined, _span, zh: string | undefined) => {
    const minLead =
      dir ? /later/i.test(dir) : atLeastMost ? /least/i.test(atLeastMost) : zh ? /不晚于|至少|最迟/.test(zh) : false;
    if (minLead) lower = true;
    else upper = true;
    return " ".repeat(m.length);
  });
  const sansUpper = rest.replace(UPPER_BOUND_RE, (m) => {
    upper = true;
    return " ".repeat(m.length);
  });
  const sansBoth = sansUpper.replace(LOWER_BOUND_RE, (m) => {
    lower = true;
    return " ".repeat(m.length);
  });
  if (permissive && PERMISSIVE_ABOVE_RE.test(sansBoth)) lower = true;
  return { upper, lower };
}

const PERIOD_TOKEN_RE =
  /\b(?:FY\s*)?(19\d{2}|20\d{2})\b|(19\d{2}|20\d{2})年|\b(Q[1-4](?:\s*(?:FY\s*)?(?:19|20)?\d{2})?)\b|\b(H[12](?:\s*(?:FY\s*)?(?:19|20)?\d{2})?)\b/gi;

const ROLE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["buyer", "seller"],
  ["purchaser", "supplier"],
  ["licensor", "licensee"],
  ["lessor", "lessee"],
  ["landlord", "tenant"],
  ["borrower", "lender"],
  ["client", "vendor"],
  ["customer", "provider"],
  ["party a", "party b"],
  ["甲方", "乙方"],
  ["买方", "卖方"],
  ["采购方", "供应方"],
  ["出租人", "承租人"],
  ["许可方", "被许可方"],
  ["借款人", "贷款人"],
  ["委托方", "受托方"],
  ["委托人", "受托人"],
  ["转让方", "受让方"],
  ["发包方", "承包方"],
  ["出卖人", "买受人"],
  ["assignor", "assignee"],
  ["employer", "contractor"],
];

/**
 * Roles that are the tail of another role (v43): 许可方 inside 被许可方. A
 * role is read only where it is not the tail of a longer one.
 */
function roleRe(role: string): string {
  const r = escapeRe(role);
  const longer = ROLE_PAIRS.flat().filter((other) => other !== role && other.endsWith(role));
  const guards = longer.map((other) => `(?<!${escapeRe(other.slice(0, other.length - role.length))})`).join("");
  return `${guards}${r}`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function elidedNegationsMissingFromClaim(skipped: readonly string[] | undefined, claim: string): string[] {
  if (!skipped?.length) return [];
  const claimLower = claim.normalize("NFKC").toLowerCase();
  const claimHasNegation = ELIDED_NEGATION_RE.test(claimLower);
  ELIDED_NEGATION_RE.lastIndex = 0;
  if (claimHasNegation) return [];
  const omitted: string[] = [];
  for (const gap of skipped) {
    const cleaned = gap.normalize("NFKC").replace(NON_NEGATING_ELISION_RE, " ");
    for (const m of cleaned.matchAll(ELIDED_NEGATION_RE)) {
      const word = m[0]!;
      if (!omitted.includes(word)) omitted.push(word);
    }
  }
  return omitted;
}

function extractPeriods(text: string): string[] {
  const out: string[] = [];
  for (const m of text.normalize("NFKC").matchAll(PERIOD_TOKEN_RE)) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").toUpperCase().replace(/\s+/g, " ").trim();
    if (raw && !out.includes(raw)) out.push(raw);
  }
  return out;
}

const BASELINE_BEFORE_RE =
  /(?:\b(?:from|vs\.?|versus|compared\s+(?:with|to)|against|than)|较|比|相比|由|从)\s*(?:the\s+|a\s+|an\s+)?(?:(?:prior|previous|last|preceding)[- ](?:year|period|quarter)(?:['’]s)?\s+)?(?:(?:level|figure|total|amount)\s+of\s+)?$/i;
const BASELINE_AFTER_RE =
  /^\s*(?:(?:in|for|during)\s+(?:the\s+)?(?:prior|previous|preceding)\s+(?:year|period|quarter)|a\s+year\s+(?:earlier|before|ago)|the\s+year\s+before|last\s+year|上年|去年|上期)/i;

/**
 * Catch period/column swaps inside structured multi-period tables (e.g. claiming
 * 2024's revenue figure as 2025's revenue, 42.0). Only fires when the claim
 * names exactly ONE of the table's period columns, avoiding false positives on
 * multi-period comparisons.
 */
function tableColumnMismatch(claim: string, slice: TableSlice | null | undefined): string[] {
  if (!slice || slice.headers.length < 2) return [];
  const colPeriods = slice.headers.map((h) => extractPeriods(h));
  const distinctPeriods = [...new Set(colPeriods.flat())];
  if (distinctPeriods.length < 2) return [];

  const claimPeriods = extractPeriods(claim).filter((p) => distinctPeriods.includes(p));
  if (claimPeriods.length !== 1) return [];
  const namedPeriod = claimPeriods[0]!;
  const namedIndices = colPeriods
    .map((ps, idx) => (ps.includes(namedPeriod) ? idx : -1))
    .filter((idx) => idx >= 0);
  if (namedIndices.length === 0) return [];

  const bannerPrefix = slice.banner ? `${slice.banner}\n` : "";
  const namedText = `${bannerPrefix}${namedIndices.map((idx) => `${slice.headers[idx] ?? ""} ${slice.cells[idx] ?? ""}`).join(" ")}`;
  const namedQs = quantities(namedText, { implicit: true });
  // Also include scaled values when a table banner is present via unstatedQuantities.
  const otherCols = colPeriods
    .map((ps, idx) => ({ period: ps[0] ?? "", idx }))
    .filter(({ idx, period }) => period && period !== namedPeriod && !namedIndices.includes(idx));
  if (otherCols.length === 0) return [];

  const namedYearNum = /^\d{4}$/.test(namedPeriod) ? Number(namedPeriod) : null;
  const normClaim = claim.normalize("NFKC");
  const reasons: string[] = [];
  for (const q of quantities(claim)) {
    if (q.dimension === "date" || q.dimension === "quarter" || q.dimension === "clock") continue;
    if (namedYearNum !== null && q.kind === "" && (q.dimension === null || q.dimension === "month") && q.value === namedYearNum) {
      continue;
    }
    if (statedIn(q, namedQs) || unstatedQuantities(q.text, namedText).length === 0) continue;
    // v43: a figure the claim puts as the baseline of a comparison ("up from
    // $100.0M", "vs $100.0M last year") is the other period's by the claim's
    // own words, not attributed to the named one.
    if (q.start !== undefined && q.end !== undefined) {
      if (BASELINE_BEFORE_RE.test(normClaim.slice(Math.max(0, q.start - 48), q.start))) continue;
      if (BASELINE_AFTER_RE.test(normClaim.slice(q.end, q.end + 48))) continue;
    }
    // Check if this figure actually belongs to a different period column in the same row.
    for (const other of otherCols) {
      const otherText = `${bannerPrefix}${slice.headers[other.idx] ?? ""} ${slice.cells[other.idx] ?? ""}`;
      if (unstatedQuantities(q.text, otherText).length === 0) {
        reasons.push(`${q.text} (${other.period}, not ${namedPeriod})`);
        break;
      }
    }
  }
  return reasons;
}

/**
 * Where one clause of a passage ends and the next begins (v43): a sentence
 * end, a semicolon, or a coordinated clause with a party of its own — "… of
 * invoice and the Supplier shall not charge interest". v42 read 120
 * characters back and 80 forward across `;`, so a nearby "shall not" flagged
 * an unrelated claim about the quoted words.
 */
const CLAUSE_BREAK_RE =
  /[。！？!?\n;；]|(?<!\d)\.(?=\s|$)|,?\s+(?:and|but|while|whereas)\s+(?=(?:the\s+|each\s+|either\s+)?[A-Z][\w-]*(?:\s+[A-Z][\w-]*)?\s+(?:shall|must|may|will|agrees?|is|are|has|have|bears?|pays?|can|cannot)\b)|[，,]\s*(?:但|并且|且|而)(?=[^，。；]{0,12}(?:应|须|不得|可以|有权))/g;

/** The clause of `passage` the quote sits in (v43: one clause, see `CLAUSE_BREAK_RE`). */
function localClauseAroundQuote(passage: string, quote: string | null | undefined): string {
  const normP = passage.normalize("NFKC");
  const normQ = (quote ?? "").normalize("NFKC").trim().replace(/^(?:…|\.{3})\s*|\s*(?:…|\.{3})$/g, "");
  if (!normQ) return normP;
  const at = normP.toLowerCase().indexOf(normQ.toLowerCase().slice(0, 32));
  if (at < 0) return normQ;
  const quoteEnd = Math.min(normP.length, at + normQ.length);
  const quotedSlice = normP.slice(at, quoteEnd).replace(/["'”’)\]]+\s*$/, "");
  const quoteEndsSentence =
    /[。！？!?\n;；]$/.test(quotedSlice) ||
    (quotedSlice.endsWith(".") && !/\d\.$/.test(quotedSlice) && (quoteEnd >= normP.length || /\s/.test(normP[quoteEnd]!)));

  const windowStart = Math.max(0, at - 240);
  let start = windowStart;
  // After the last break before the quote; a coordinated clause keeps its own
  // party (the break's lookahead stops before "the Supplier").
  for (const m of normP.slice(windowStart, at).matchAll(CLAUSE_BREAK_RE)) start = windowStart + m.index! + m[0].length;
  let end = quoteEnd;
  if (!quoteEndsSentence) {
    const ahead = normP.slice(quoteEnd, quoteEnd + 240);
    CLAUSE_BREAK_RE.lastIndex = 0;
    const m = CLAUSE_BREAK_RE.exec(ahead);
    CLAUSE_BREAK_RE.lastIndex = 0;
    end = m ? quoteEnd + m.index : Math.min(normP.length, quoteEnd + 240);
  }
  return normP.slice(start, end);
}

/** Catch claims that drop a hard prohibitive/exculpatory negation from the quoted clause (42.0). */
function clauseNegationMismatch(claim: string, passage: string, quote: string | null | undefined): string[] {
  const local = localClauseAroundQuote(passage, quote);
  const m = PROHIBITIVE_PREDICATE_RE.exec(local.replace(SAFE_CLAUSE_NEG_RE, " "));
  if (!m) return [];
  if (claimNegates(claim)) return [];
  // "requires the Seller's consent" restates "shall not … without the Seller's consent" (v43).
  if (PROHIBITED_WITHOUT_CONSENT_RE.test(local) && CLAIM_REQUIRES_CONSENT_RE.test(claim.normalize("NFKC"))) return [];
  return [m[0]];
}

/** Catch upper/lower bound direction flips on the same stated quantity (42.0; v43: more bound phrases, permissive claims, deadlines). */
function boundDirectionMismatch(claim: string, passage: string, quote: string | null | undefined): string[] {
  const local = localClauseAroundQuote(passage, quote);
  const p = boundDirections(local, false);
  if (p.upper === p.lower) return [];
  const c = boundDirections(claim, true);
  if (c.upper === c.lower) return [];
  if ((p.upper && c.lower) || (p.lower && c.upper)) {
    // Confirm both sides talk about at least one shared quantity value.
    const cQs = quantities(claim);
    const pQs = quantities(local, { implicit: true });
    if (cQs.some((q) => statedIn(q, pQs))) {
      return [p.upper ? "upper bound flipped to lower" : "lower bound flipped to upper"];
    }
  }
  return [];
}

function isActiveObligationSubject(text: string, role: string): boolean {
  const isCjk = /[\u4e00-\u9fff]/.test(role);
  const r = roleRe(role);
  if (isCjk) {
    return (
      new RegExp(
        `${r}(?:[（(][^）)]{1,12}[）)])?\\s*(?:(?:应|应当|须|必须)(?!\\s*(?:由|被|获得|享有|收到|接收))|负责|承担|支付|赔偿|保证)`,
      ).test(text) ||
      // v43: the agent of a passive — 运输费用由买方承担 — is who bears it.
      new RegExp(`由\\s*${r}(?:[（(][^）)]{1,12}[）)])?\\s*(?:负责|承担|支付|赔偿|垫付)`).test(text)
    );
  }
  return (
    new RegExp(
      `\\b${r}\\b(?:\\s*\\([^)]{1,18}\\))?\\s+(?:(?:shall|must)(?!\\s+(?:be\\b|receive\\b|obtain\\b|get\\b|have\\s+the\\s+right\\b))|agrees?\\s+to(?!\\s+be\\b)|is\\s+(?:responsible|liable)\\s+for|bears?|pays?|has\\s+to(?!\\s+be\\b)|needs?\\s+to(?!\\s+be\\b)|will\\s+(?:pay|bear|reimburse|indemnify))`,
      "i",
    ).test(text) ||
    // v43: "All shipping costs are borne by the Buyer": the agent of a passive
    // charge is the party who pays it.
    new RegExp(
      `\\b(?:borne|paid|payable|covered|reimbursed|assumed|indemnified)\\s+(?:solely\\s+|entirely\\s+|in\\s+full\\s+)?by\\s+(?:the\\s+)?${r}\\b`,
      "i",
    ).test(text)
  );
}

/** Catch active-voice obligation swaps between binary contractual counterparties (42.0). */
function roleSwapMismatch(claim: string, passage: string, quote: string | null | undefined): string[] {
  const local = localClauseAroundQuote(passage, quote);
  const normClaim = claim.normalize("NFKC");
  const normLocal = local.normalize("NFKC");
  for (const [a, b] of ROLE_PAIRS) {
    const pA = isActiveObligationSubject(normLocal, a);
    const pB = isActiveObligationSubject(normLocal, b);
    if (pA === pB) continue;
    const cA = isActiveObligationSubject(normClaim, a);
    const cB = isActiveObligationSubject(normClaim, b);
    if (cA === cB) continue;
    if (pA && cB) return [`role swap: ${b} vs ${a}`];
    if (pB && cA) return [`role swap: ${a} vs ${b}`];
  }
  return [];
}

export interface ClaimEvaluationOptions {
  skipped?: readonly string[];
  tableSlice?: TableSlice | null;
  struckOnly?: boolean;
  /** Struck-out spans the quote covers (v43): a claim that leans on them is not supported by the live text. */
  struckWords?: readonly string[];
  siblingNumericContext?: string;
  /** Optional concise structured matrix value displayed alongside `claim` (42.0). */
  value?: string;
}

/** Latin words (lowercased) and single CJK characters of `text`. */
function wordTokens(text: string): string[] {
  return [...text.normalize("NFKC").toLowerCase().matchAll(/[a-z][a-z']*|[\u4e00-\u9fff]/g)].map((m) => m[0]);
}

/**
 * Whether `claim` leans on wording the quote covered but the page struck out
 * (v43): most of a struck span's words are in the claim, and one of them is
 * nowhere in the live passage — "The Seller is not liable" over `Seller shall
 * <s>not</s> be liable`. A struck figure is left to the number check, and a
 * struck word the claim leaves out ("promptly") costs nothing.
 */
function leansOnStruckWords(claim: string, passage: string, struck: readonly string[] | undefined): boolean {
  if (!struck?.length) return false;
  const claimWords = new Set(wordTokens(claim));
  const liveWords = new Set(wordTokens(passage));
  return struck.some((span) => {
    const words = wordTokens(span);
    if (words.length === 0) return false;
    const inClaim = words.filter((w) => claimWords.has(w));
    return inClaim.length * 2 >= words.length && inClaim.some((w) => !liveWords.has(w));
  });
}

/**
 * Shared deterministic verification of a claim (and optional structured matrix
 * `value`) against its located source passage, quote, table slice, and redline
 * status (42.0). Used by both answer citation verification (`withClaim`) and
 * Record finding placement (`placeFinding`).
 */
export function evaluateClaimAgainstPassage(
  claim: string,
  passage: string,
  quote: string | null | undefined,
  options: ClaimEvaluationOptions = {},
): string[] {
  const reasons: string[] = [];
  const isHistorical = Boolean(options.struckOnly && REVISION_ACK_RE.test(claim));
  if (options.struckOnly && !isHistorical) {
    reasons.push("struck-out text");
  } else if (!REVISION_ACK_RE.test(claim) && leansOnStruckWords(claim, passage, options.struckWords)) {
    reasons.push("struck-out text");
  }
  // Prefer the located passage (already stripped of struck-out runs on revised
  // pages) over raw `quote` so a deleted figure inside a redline quote cannot
  // silently validate a claim about active terms (42.0). When the claim
  // explicitly describes the historical/deleted wording, include the located
  // deleted quote as numeric evidence so truthful historical claims pass.
  const baseContext = passage.trim().length > 0 ? passage : (quote ?? "");
  const historicalContext = isHistorical && quote ? `\n${quote}` : "";
  const numericContext = `${baseContext}${historicalContext}${options.siblingNumericContext ?? ""}`;
  reasons.push(...unstatedQuantities(claim, numericContext).map((q) => q.text));
  reasons.push(...elidedNegationsMissingFromClaim(options.skipped, claim));
  reasons.push(...tableColumnMismatch(claim, options.tableSlice));
  reasons.push(...clauseNegationMismatch(claim, passage, quote));
  reasons.push(...boundDirectionMismatch(claim, passage, quote));
  reasons.push(...roleSwapMismatch(claim, passage, quote));
  const val = options.value?.trim();
  if (val) {
    reasons.push(...unstatedQuantities(val, numericContext).map((q) => q.text));
    reasons.push(...tableColumnMismatch(val, options.tableSlice));
    reasons.push(...boundDirectionMismatch(val, passage, quote));
  }
  return [...new Set(reasons)];
}

/**
 * A located check, read against the sentence it supports: `mismatch` when the
 * sentence states a number the passage around the quote does not (15.0), when
 * an elided quote (`…`) omits a negation/exception absent from the claim (41.0),
 * or when it quotes struck-out text without noting the revision, swaps table
 * period columns, drops a hard prohibitive negation, flips a bound direction,
 * or swaps binary contractual roles (42.0).
 * When a short quote appears more than once on the cited page, disambiguates
 * across all candidate passages on that page before flagging a mismatch.
 * When multiple citations co-sign the exact same claim span, verified (`located`)
 * sibling quotes/passages pool exclusively for numeric coverage (30.0).
 */
export function withClaim(
  check: CitationCheck | null,
  claim: string,
  quote?: string | null,
  path?: string,
  siblings?: ReadonlyArray<Pick<Citation, "pages" | "quote">>,
  lookup: typeof cachedCitationCheck = cachedCitationCheck,
): CitationCheck | null {
  if (!check || check.status !== "located" || !claim) return check;
  const docPath = path ?? check.path;
  const candidates =
    check.candidates && check.candidates.length > 0
      ? check.candidates
      : [
          {
            rects: check.rects ?? [],
            passage: check.passage ?? "",
            ...(check.skipped ? { skipped: check.skipped } : {}),
            ...(check.tableSlice ? { tableSlice: check.tableSlice } : {}),
          },
        ];

  let siblingNumericContext = "";
  if (docPath && siblings && siblings.length > 0) {
    const parts: string[] = [];
    for (const sib of siblings) {
      if (!sib.quote) continue;
      const sibCheck = lookup(docPath, sib);
      if (sibCheck?.status === "located") parts.push(sibCheck.passage ?? "", sib.quote);
    }
    if (parts.length > 0) siblingNumericContext = `\n${parts.join("\n")}`;
  }

  let firstReasons: string[] | null = null;
  for (const cand of candidates) {
    const reasons = evaluateClaimAgainstPassage(claim, cand.passage, quote, {
      skipped: cand.skipped,
      tableSlice: cand.tableSlice,
      struckOnly: check.struckOnly,
      struckWords: check.struckWords,
      siblingNumericContext,
    });
    if (reasons.length === 0) {
      return cand.passage === check.passage && cand.rects === check.rects
        ? check
        : {
            ...check,
            rects: cand.rects,
            passage: cand.passage,
            skipped: cand.skipped,
            tableSlice: cand.tableSlice,
          };
    }
    if (firstReasons === null) firstReasons = reasons;
  }
  if (check.doubtful) {
    return { ...check, status: "unconfirmed" };
  }
  return { ...check, status: "mismatch", unstated: firstReasons ?? [] };
}

export type CitationStatus =
  /** The quoted words are on a page the citation names. */
  | "located"
  /** Every named page has text, and none of them has these words. */
  | "unlocated"
  /**
   * The quoted words are on the page, but a number in the sentence they
   * support is not in the passage they were found in (15.0). Found and
   * doubted at once: the reader is told which number.
   */
  | "mismatch"
  /** A named page has no text layer, or could not be read. Unchecked, not doubted. */
  | "unreadable"
  /**
   * Not among the words OCR recognised on a named scanned page (14.0). OCR
   * misreads, so this is not `unlocated`: the reader is asked to look, and the
   * model is not told its citation failed.
   */
  | "unconfirmed"
  /** No quote: a page to turn to, not a claim to check. */
  | "unchecked"
  /**
   * A quote too short to mean anything (20.0): under `MIN_QUOTE_CHARS`, four
   * characters occur on almost every page, so both "found" and "not found"
   * would be noise. Its own state, so the reader is told the quote is too
   * short rather than being shown nothing at all.
   */
  | "tooShort"
  /** Names a page the document does not have. */
  | "outOfRange";

export interface CitationCheck {
  status: CitationStatus;
  /** Document path the check was resolved against (for struck-out words on its page). */
  path?: string;
  /** Where the words were found. Only for `located`. */
  page?: number;
  /** One rectangle per text run the quote spans, bottom-left origin. Only for `located`. */
  rects?: PdfRect[];
  /** Continuation rectangles on `page + 1` when a located quote spans a page break (28.0). */
  secondPage?: { page: number; rects: PdfRect[] };
  /** The paragraph the quote was found in, as page text. Only for `located`. */
  passage?: string;
  /** Original words skipped by ellipses (`…`) in an elided quote (41.0). */
  skipped?: string[];
  /** Column-aligned table header + cell slice when the quote lands in a table row (42.0). */
  tableSlice?: TableSlice;
  /** True when the quote matched only in struck-out / deleted redline runs (42.0). */
  struckOnly?: boolean;
  /** Struck-out spans the quote's own characters cover, on a quote found with them in (v43). */
  struckWords?: string[];
  /** Additional occurrences of the same quote on `page`, for disambiguating repeated cells/phrases. */
  candidates?: Array<{ rects: PdfRect[]; passage: string; skipped?: string[]; tableSlice?: TableSlice }>;
  /** For `mismatch`: the sentence's numbers/conditions the passage does not support, as written. */
  unstated?: string[];
  /**
   * Located in words OCR read poorly (v31 A7): a disagreement with the claim
   * is reported `unconfirmed`, since the disagreeing word may be a misreading.
   */
  doubtful?: boolean;
}

const results = new Map<string, CitationCheck>();
/** Checks that came back `unreadable` because a read failed rather than because the page has no text. */
const transient = new Set<string>();
/** Unreadable because a page had no words while OCR was off (16.0). */
const readWithoutOcr = new Set<string>();
const pending = new Map<string, Promise<CitationCheck>>();

/**
 * Told when a check lands (20.0), so a reader can re-read what it says.
 *
 * The chips each own their own result, but the margin column draws a
 * *sentence's* state — several checks at once — and has no chip to re-render
 * it: a revision the subscribers watch, bumped whenever a result is stored or
 * cleared.
 */
const listeners = new Set<() => void>();
let revision = 0;

export function subscribeChecks(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function checksRevision(): number {
  return revision;
}

let notifyScheduled = false;

function notifyChecks(immediate = false): void {
  revision += 1;
  if (immediate) {
    notifyScheduled = false;
    for (const listener of [...listeners]) listener();
    return;
  }
  if (notifyScheduled || listeners.size === 0) return;
  notifyScheduled = true;
  queueMicrotask(() => {
    notifyScheduled = false;
    for (const listener of [...listeners]) listener();
  });
}

function key(path: string, c: Pick<Citation, "pages" | "quote">): string {
  return `${path}\n${citationKey(c)}`;
}

/**
 * Bumped when checks are forgotten, not when one lands: a chip holding a check
 * of its own runs it again then (22.0), and only then.
 */
let epoch = 0;

export function checksEpoch(): number {
  return epoch;
}

// Checks of words OCR has since replaced (22.0); the anchors clear their runs.
onOcrTextReplaced((path) => clearCitationChecks(path));

/** Forget every check. Called with `clearFindingAnchors`, when the open document changes. */
export function clearCitationChecks(path?: string): void {
  epoch += 1;
  if (path === undefined) {
    results.clear();
    pending.clear();
    transient.clear();
    readWithoutOcr.clear();
    notifyChecks(true);
    return;
  }
  const prefix = `${path}\n`;
  for (const k of [...results.keys()]) if (k.startsWith(prefix)) results.delete(k);
  for (const k of [...transient]) if (k.startsWith(prefix)) transient.delete(k);
  for (const k of [...readWithoutOcr]) if (k.startsWith(prefix)) readWithoutOcr.delete(k);
  for (const k of [...pending.keys()]) if (k.startsWith(prefix)) pending.delete(k);
  notifyChecks(true);
}

/** The check already worked out for this citation, or null if nobody has asked yet. */
export function cachedCitationCheck(
  path: string,
  c: Pick<Citation, "pages" | "quote">,
): CitationCheck | null {
  return results.get(key(path, c)) ?? null;
}

/** Check one citation against the document at `path`, which has `totalPages` pages. */
export function checkCitation(
  path: string,
  totalPages: number,
  c: Pick<Citation, "pages" | "quote">,
): Promise<CitationCheck> {
  const k = key(path, c);
  const done = results.get(k);
  // Unreadable while OCR was off: turning it on is what could make it readable.
  const stale = readWithoutOcr.has(k) && ocrEnabled();
  if (done && !transient.has(k) && !stale) return Promise.resolve(done);
  const inFlight = pending.get(k);
  if (inFlight) return inFlight;
  const job: Promise<CitationCheck> = resolve(path, totalPages, c).then(({ check, failedRead, emptyPage }) => {
    if (pending.get(k) === job) {
      pending.delete(k);
      results.set(k, check);
      // A failed read may succeed next time; asking again re-checks it. So
      // may a page with no words yet while OCR is on — it has not been read,
      // or its reading timed out (16.0, B10).
      if (failedRead || (emptyPage && ocrEnabled())) transient.add(k);
      else transient.delete(k);
      if (emptyPage && !ocrEnabled()) readWithoutOcr.add(k);
      else readWithoutOcr.delete(k);
      // The margin column draws whole sentences, several checks at once, and
      // has no chip to re-render it (20.0).
      notifyChecks();
    }
    return check;
  });
  pending.set(k, job);
  return job;
}

async function resolve(
  path: string,
  totalPages: number,
  c: Pick<Citation, "pages" | "quote">,
): Promise<{ check: CitationCheck; failedRead: boolean; emptyPage?: boolean }> {
  const settled = (check: CitationCheck) => ({ check, failedRead: false });
  if (totalPages > 0 && c.pages.some((p) => p > totalPages)) return settled({ status: "outOfRange" });
  if (!c.quote) return settled({ status: "unchecked" });

  let sawAbsent = false;
  let sawUnreadable = false;
  let sawRecognised = false;
  let failedRead = false;
  let emptyPage = false;
  for (const page of c.pages) {
    const runs = await pageRuns(path, page);
    if (runs.reason === "failed") {
      sawUnreadable = true;
      failedRead = true;
      continue;
    }
    if (runs.items.length === 0) emptyPage = true;
    // Among active (unstruck) runs first on revised pages, falling back to raw runs flagged `struckOnly` (42.0).
    const { outcome, items, matched, struckOnly, struckWords } = locateOnPage(path, page, runs.items, c.quote);
    if (outcome.status === "located") {
      // v43: every occurrence is looked for among the runs the quote was found
      // in — the raw ones when only its struck wording has it, where the live
      // runs gave no candidates — and each passage read from the live runs.
      const all = locateQuoteAll(matched, c.quote);
      const candidates = all.map((m) => {
        const tableSlice = tableSliceAround(items, m.rects);
        return {
          rects: m.rects,
          passage: passageAround(items, m.rects),
          ...(m.skipped?.length ? { skipped: m.skipped } : {}),
          ...(tableSlice ? { tableSlice } : {}),
        };
      });
      const passage = candidates[0]?.passage ?? passageAround(items, outcome.rects);
      const skipped = candidates[0]?.skipped ?? outcome.skipped;
      const tableSlice = candidates[0]?.tableSlice ?? tableSliceAround(items, outcome.rects) ?? undefined;
      return settled({
        status: "located",
        path,
        page,
        rects: outcome.rects,
        passage,
        ...(skipped?.length ? { skipped } : {}),
        ...(tableSlice ? { tableSlice } : {}),
        ...(struckOnly ? { struckOnly: true } : {}),
        ...(struckWords?.length ? { struckWords } : {}),
        ...(candidates.length > 1 ? { candidates } : {}),
        ...(runs.doubtful ? { doubtful: true } : {}),
      });
    }
    if (outcome.status === "uncheckable") return settled({ status: "tooShort" });
    if (outcome.status === "unreadable") sawUnreadable = true;
    if (outcome.status === "absent") {
      sawAbsent = true;
      if (runs.source === "ocr") sawRecognised = true;
    }
  }
  for (let idx = 0; idx + 1 < c.pages.length; idx += 1) {
    const pA = c.pages[idx]!;
    const pB = c.pages[idx + 1]!;
    if (pB !== pA + 1) continue;
    const runsA = await pageRuns(path, pA);
    const runsB = await pageRuns(path, pB);
    if (runsA.items.length === 0 || runsB.items.length === 0) continue;
    const cross = locateAcrossOnPagesWithItems(path, pA, runsA.items, runsB.items, c.quote);
    if (cross) {
      const passage = `${passageAround(cross.itemsA, cross.located.first.rects)}\n${passageAround(cross.itemsB, cross.located.second.rects)}`;
      return settled({
        status: "located",
        path,
        page: pA,
        rects: cross.located.first.rects,
        secondPage: { page: pB, rects: cross.located.second.rects },
        passage,
        ...(cross.struckOnly ? { struckOnly: true } : {}),
        ...(cross.struckWords?.length ? { struckWords: cross.struckWords } : {}),
        ...(runsA.doubtful || runsB.doubtful ? { doubtful: true } : {}),
      });
    }
  }
  if (sawUnreadable) return { check: { status: "unreadable" }, failedRead, emptyPage };
  // So is one page whose only words are OCR's reading of it.
  if (sawRecognised) return settled({ status: "unconfirmed" });
  return settled(sawAbsent ? { status: "unlocated" } : { status: "unchecked" });
}

export interface CitationTally {
  total: number;
  located: number;
  unlocated: number;
  unreadable: number;
  unconfirmed: number;
  mismatch: number;
  unchecked: number;
  tooShort: number;
  outOfRange: number;
  /** Not resolved yet. */
  pending: number;
}

export function emptyTally(): CitationTally {
  return {
    total: 0,
    located: 0,
    unlocated: 0,
    unreadable: 0,
    unconfirmed: 0,
    mismatch: 0,
    unchecked: 0,
    tooShort: 0,
    outOfRange: 0,
    pending: 0,
  };
}

/**
 * A citation in an answer, read against the sentence it supports: its cached
 * check through `withClaim`, with the sentence and co-citations cut as the
 * chips cut them. Null while the check has not come back.
 */
export function readCitation(
  path: string,
  markdown: string,
  c: Citation,
): CitationCheck | null {
  return withClaim(
    cachedCitationCheck(path, c),
    claimBefore(markdown, c.index),
    c.quote,
    path,
    coCitationsBefore(markdown, c.index),
  );
}

/** Count one answer's citations by what is known about them right now. */
export function tallyCitations(path: string, markdown: string): CitationTally {
  const tally = emptyTally();
  const seen = new Set<string>();
  for (const c of extractCitations(markdown)) {
    // v31 R-20: one per citation *and sentence*. Keyed by the citation alone,
    // a quote cited for two sentences was counted under the first, and a
    // second sentence it does not support never reached the tally.
    const k = `${citationKey(c)}\n${claimBefore(markdown, c.index)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    tally.total += 1;
    const check = readCitation(path, markdown, c);
    if (!check) tally.pending += 1;
    else tally[check.status] += 1;
  }
  return tally;
}

/** Check every citation in an answer; resolves when all are known. */
export async function checkAnswer(path: string, totalPages: number, markdown: string): Promise<CitationTally> {
  await Promise.all(
    extractCitations(markdown).map((c) => checkCitation(path, totalPages, c).catch(() => null)),
  );
  return tallyCitations(path, markdown);
}
