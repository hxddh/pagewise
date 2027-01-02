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
import { clearedOf, readingOf } from "./second-reading-store";
import { contrastMismatch } from "./claim-contrasts";
import { limitMismatch } from "./claim-limits";
import { grantsAndDenies, standsInPassage, statedElsewhere } from "./claim-scope";
import { misattributed } from "./figures/attribution";
import { pageRuns } from "./finding-anchors";
import { ocrEnabled } from "./ocr/ocr-service";
import { locateQuoteAll } from "./quote-locate";
import {
  citationKey,
  extractCitations,
  quoteTooLong,
  type Citation,
} from "./citations";
import {
  cachedCitationCheck,
  checkKey,
  notifyChecks,
  pending,
  readWithoutOcr,
  results,
  transient,
  type CitationCheck,
} from "./citation-check-store";
import { statementAround } from "./figures/movement";
import { claimBefore, coCitationsBefore } from "./answer-tables";
import { passageAround, tableSliceAround, type TableSlice } from "./passage";
import {
  directionMismatch,
  isBareYear,
  prepareText,
  quantities,
  statedIn,
  judgeFigures,
  unstatedQuantities,
  withFullFiscalYears,
  type Quantity,
} from "./quantities";
import { locateAcrossOnPagesWithItems, locateOnPage } from "./struck-runs";

/** Latin party roles a prohibition can name as its subject ("No Licensee shall", v44). */
const ROLE_WORDS =
  "buyers?|sellers?|purchasers?|suppliers?|licensors?|licensees?|lessors?|lessees?|landlords?|tenants?|borrowers?|lenders?|clients?|vendors?|customers?|providers?|contractors?|employers?|assignors?|assignees?";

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
  /\b(?:(?:(?:shall|must|will|may)\s+)?not\s+(?:(?:to\s+)?(?:exceed|surpass)|be\s+(?:more|greater|less|fewer|higher|lower|later|earlier)\s+than)|not\s+(?:only|merely|just|less\s+than|more\s+than|later\s+than|earlier\s+than|limited\s+to)|no\s+(?:later|less|more|fewer|earlier)\s+than|no\s+(?:further|additional)\s+(?:cost|charge|fee)|without\s+(?:limitation|limiting|prejudice|delay|prior\s+notice|charge)|(?:cannot|can\s*not|can't|will\s+not|won't)\s+(?:[a-z]+\s+){0,3}?(?:more|less|fewer|greater|higher|lower|longer|later|earlier|sooner)\s+than|(?:in\s+no\s+event|under\s+no\s+circumstances)[^.;]{0,80}?\b(?:exceed|surpass|than)|not\s+(?:be\s+)?unreasonably\s+(?:withheld|delayed|conditioned|refused))\b|无故障|不(?:得|能|可|应)?(?:超过|低于|高于|少于|多于|晚于|早于)|不超过|不少于|不低于|不高于|不晚于|不限于|不止|不仅|无限制/gi;

/** Hard prohibitive / exculpatory obligation predicates in a source clause (42.0). */
const PROHIBITIVE_PREDICATE_RE =
  /\b(?:shall\s+not|must\s+not|may\s+not|will\s+not\s+be\s+liable|is\s+not\s+liable|are\s+not\s+liable|not\s+responsible|no\s+warranty|without\s+warranty|non[- ]refundable|is\s+prohibited|are\s+prohibited|strictly\s+forbidden|never\s+be\s+liable|exempt\s+from\s+liability|disclaims?\s+all\s+warrant(?:y|ies))\b|不得|严禁|禁止|不承担(?:任何)?(?:责任|义务|赔偿)|不予退还|不可退还|概不负责|免除(?:其)?(?:责任|义务)/i;

/**
 * Prohibitions put on the subject or the event rather than the verb (v44):
 * "will not", "cannot", "Neither party may", "No party shall", "in no event",
 * 不能 / 不可以 / 均不 / 在任何情况下…不. Looser than `PROHIBITIVE_PREDICATE_RE`
 * ("cannot" also describes), so a claim is held to one only when it states
 * the verb the prohibition governs (`prohibitedVerbs`).
 */
const SUBJECT_PROHIBITION_RE = new RegExp(
  String.raw`\b(?:will\s+not|won't|cannot|can\s*not|can't|neither\s+(?:party|of\s+the\s+parties|the\s+\w+\s+nor\s+the\s+\w+)|no\s+(?:other\s+)?(?:party|parties|person|one|individual|entity|employee|member|director|officer|${ROLE_WORDS})|in\s+no\s+event|under\s+no\s+circumstances)\b|不能|不可以|不可(?!抗力|分割|或缺|避免|思议)|不应(?:当)?|均不|在任何情况下[^，。；;]{0,16}?不`,
  "i",
);

/** A prohibition lifted by a condition in its own clause (v44): "cannot assign without consent", "not … until delivery". */
const PROHIBITION_CONDITION_RE =
  /\b(?:without|unless|except|other\s+than|until|before|prior\s+to|absent|save\s+(?:as|with))\b|未经|除非|除外|之前|以前|方可|才能/i;
/** An exception a prohibition names for itself (v44): "except the Supplier", "other than", 除外. */
const PROHIBITION_EXCEPTION_RE = /\b(?:except|excepting|other\s+than|save\s+(?:as|for|with))\b|除外|但[^。；;]{0,20}?除外/i;
/** "at" that names no condition (v44): "may assign at any time" grants the act outright. */
const UNCONDITIONAL_AT_RE = /\bat\s+(?:any\s+time|all\s+times|will|(?:its|their|his|her)\s+(?:sole\s+)?discretion)\b/gi;

/**
 * A prohibition until an event, restated as the event (v44, Codex on #229):
 * "Revenue is recognised at delivery" over "cannot be recognised before
 * delivery". Timing only: "may assign with notice" still contradicts "shall
 * not assign without consent".
 */
const PROHIBITION_TIMING_RE = /\b(?:until|before|prior\s+to)\b|之前|以前/i;
const CLAIM_TIMING_RE = /\b(?:at|on|upon|after|once|when|following|from|as\s+of)\b|时|后|起/i;
function restatesTiming(after: string, claim: string): boolean {
  if (!PROHIBITION_TIMING_RE.test(after)) return false;
  return CLAIM_TIMING_RE.test(claim.normalize("NFKC").replace(UNCONDITIONAL_AT_RE, " "));
}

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
  /\b(?:not|never|neither|nor|no|none|nothing|nobody|cannot|can't|won't|wouldn't|shouldn't|mustn't|isn't|aren't|doesn't|don't|didn't|wasn't|weren't|unable|exclud(?:e[ds]?|ing)|prohibit\w*|forbid\w*|ban(?:ned|s)?|barred|disallow\w*|preclud\w*|disclaim\w*|exempt\w*|waive[sd]?|non[- ]?(?:refundable|transferable|assignable|cancell?able|returnable|negotiable|compete|solicit\w*))\b|不(?!动产|可抗力|良|当得利|定期|特定|锈钢|仅|但|止|限于|少于|低于|超过|高于|晚于|早于|多于)|未(?!来|成年|满)|无(?:权|需|须|法|义务|责任)|并非|非经|没有|没|禁止|严禁|免(?:除|于|责)/i;

function claimNegates(claim: string): boolean {
  return CLAIM_NEG_RE.test(claim.normalize("NFKC").replace(CLAIM_NEG_IDIOM_RE, " "));
}

/**
 * A claim that restates a prohibition as a restriction (v44, Codex on #229):
 * "Assignment is restricted", "Disclosure is limited", "requires consent",
 * 转让受到限制. It keeps the prohibition, so it is no contradiction of one.
 * "unrestricted" and "unlimited" are not read: `\b` does not start inside them.
 */
const CLAIM_RESTRICTS_RE =
  /\b(?:restrict(?:s|ed|ion|ions)?|limit(?:s|ed)|requires?\s+(?:[\w'’]+\s+){0,4}?(?:consent|approval|permission|authori[sz]ation)|subject\s+to\s+(?:[\w'’]+\s+){0,4}?(?:consent|approval|permission|authori[sz]ation))\b|受到?限制|受限|限制|须经|需经|须(?:事先)?(?:取得|获得|征得)[^。；;]{0,20}?同意/i;

/** Whether the claim keeps a prohibition: it negates the verb, or states a restriction (v44). */
function claimKeepsProhibition(claim: string): boolean {
  return claimNegates(claim) || CLAIM_RESTRICTS_RE.test(claim.normalize("NFKC"));
}

/**
 * "shall not assign … without the Seller's written consent" is "assignment
 * requires the Seller's consent" (v43): a prohibition lifted by consent is a
 * consent requirement, and a claim that says so states it honestly.
 */
const PROHIBITED_WITHOUT_CONSENT_RE =
  /\b(?:shall|must|may|will)\s+not\b[^.;]{0,120}?\bwithout\b[^.;]{0,60}?\b(?:consent|approval|permission|authori[sz]ation|agreement)\b|未经[^。；;]{0,30}?(?:同意|批准|许可|授权)[^。；;]{0,6}?不得/i;
const CLAIM_REQUIRES_CONSENT_RE =
  /\b(?:requires?|required|subject\s+to|conditional\s+(?:up)?on|needs?|only\s+with|must\s+(?:first\s+)?(?:obtain|get|seek|have))\b[^.;]{0,60}?\b(?:consent|approval|permission|authori[sz]ation|agreement)\b|(?:须|需|需要|必须|应当?)(?:事先|预先|先)?(?:经|取得|获得|征得|得到|拿到)[^。；;]{0,20}?(?:同意|批准|许可|授权)/i;

const UPPER_BOUND_RE =
  /\b(?:at\s+most|up\s+to|not\s+(?:to\s+)?exceed|(?:shall|must|may|will|does|do|can)\s*not\s+exceed|cannot\s+exceed|can't\s+exceed|no\s+more\s+than|not\s+more\s+than|no\s+greater\s+than|maximum(?:\s+of)?|max\.?|a\s+cap\s+of|cap(?:ped)?\s+(?:at|of)|capped|ceiling\s+of|limited\s+to|no\s+later\s+than|not\s+later\s+than)\b|不[得能可应会]?(?:超过|高于|晚于|多于|大于)|至多|最多|最高|上限|封顶/gi;
const LOWER_BOUND_RE =
  /\b(?:at\s+least|no\s+less\s+than|not\s+less\s+than|no\s+fewer\s+than|not\s+fewer\s+than|minimum(?:\s+of)?|min\.?|at\s+a\s+minimum|a\s+floor\s+of|floor\s+of)\b|不[得能可应会]?(?:低于|少于|早于|小于)|至少|最少|最低|下限/gi;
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
  for (const m of withFullFiscalYears(text.normalize("NFKC")).matchAll(PERIOD_TOKEN_RE)) {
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

const YEAR_TOKEN_RE = /\b(?:FY\s*)?((?:19|20)\d{2})\b(?!\s*[-–/.]\s*\d)|((?:19|20)\d{2})\s*年(?!\s*\d{1,2}\s*月)/gi;
/** A year written right after a figure (v44): "$10 million in 2024", "$8M for fiscal 2023" — not "in 2024 and 2023", nor a price base ("in 2023 dollars"). */
const YEAR_AFTER_FIGURE_RE =
  /^\s*\)?\s*(?:in|for|during|as\s+of|at\s+the\s+end\s+of|by\s+the\s+end\s+of)\s+(?:the\s+)?(?:(?:fiscal|financial|calendar)\s+(?:year\s+)?|FY\s*|year\s+)?((?:19|20)\d{2})\b(?!\s*(?:,|and|or|to|through|-|–|\/)\s*(?:FY\s*)?(?:19|20)\d{2})(?!\s*(?:constant\s+|real\s+)?(?:dollars?|euros?|pounds?|yen|yuan|RMB|prices?|money|terms)\b)/i;
/** A year that opens the figure's clause (v44): "In 2024, revenue was $10 million", "2024年营业收入为1000万元". */
const YEAR_BEFORE_FIGURE_RE =
  /(?:\b(?:in|for|during)\s+(?:the\s+)?(?:(?:fiscal|financial|calendar)\s+(?:year\s+)?|FY\s*|year\s+)?((?:19|20)\d{2})\b|((?:19|20)\d{2})\s*年(?:度)?(?!(?:不变|可比)?价))([^\d.;:!?。；：\n]{0,40})$/i;
/** Words that put a figure against another period, so the year before it is not its own (v44). */
const YEAR_BREAK_RE =
  /\b(?:and|or|from|than|versus|vs|compared|against|up|down|respectively|prior|previous|last|before|after|while|whereas)\b|较|比|相比|从|由|增长|下降|分别|而/i;

/** The year `q` is bound to in `text` by the words beside it, or null (v44). */
function boundYear(text: string, q: Quantity): string | null {
  if (q.start === undefined || q.end === undefined) return null;
  const after = YEAR_AFTER_FIGURE_RE.exec(text.slice(q.end, q.end + 48))?.[1];
  const m = YEAR_BEFORE_FIGURE_RE.exec(text.slice(Math.max(0, q.start - 72), q.start));
  const before = m && !YEAR_BREAK_RE.test(m[3] ?? "") ? (m[1] ?? m[2]) : undefined;
  // Two different years around one figure name two events ("In 2024 … approved $10M for 2025"):
  // which one the figure belongs to is not read from words (Codex on #229).
  if (after && before && after !== before) return null;
  return after ?? before ?? null;
}

/**
 * A figure put in the wrong year in prose (v44): "$10 million in 2023" over
 * "Revenue was $10 million in 2024 and $8 million in 2023". The table check
 * reads columns; MD&A sentences pair a figure with a year by the words beside
 * it. Held only when the claim names one year and binds the figure to it,
 * and every place the passage states the figure binds it to another year the
 * passage also names.
 */
function proseYearMismatch(rawClaim: string, rawContext: string, slice: TableSlice | null | undefined): string[] {
  if (slice) return [];
  const claim = withFullFiscalYears(rawClaim.normalize("NFKC"));
  const context = withFullFiscalYears(rawContext.normalize("NFKC"));
  const claimText = prepareText(claim);
  const years = new Set([...claimText.matchAll(YEAR_TOKEN_RE)].map((m) => m[1] ?? m[2]!));
  if (years.size !== 1 || /\brespectively\b|分别/i.test(claimText)) return [];
  const [year] = [...years] as [string];
  const claimQs = quantities(claim);
  if (claimQs.some((q) => q.dimension === "date")) return [];
  const ctxText = prepareText(context);
  if (!ctxText.includes(year)) return [];
  const ctxQs = quantities(context).filter((c) => c.start !== undefined && !isBareYear(c) && c.dimension !== "date");
  const reasons: string[] = [];
  for (const q of claimQs) {
    if (isBareYear(q) || q.dimension === "clock" || q.dimension === "quarter") continue;
    if (boundYear(claimText, q) !== year) continue;
    const matches = ctxQs.filter((c) => statedIn(q, [c]));
    if (matches.length === 0) continue;
    const bound = matches.map((c) => boundYear(ctxText, c));
    if (bound.every((y) => y !== null && y !== year)) reasons.push(`${q.text} (${bound[0]}, not ${year})`);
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
  // Several sentences and a claim in another language: no telling which one it restates (v48).
  const cjk = (t: string) => /[一-鿿]/.test(t);
  if (cjk(claim) !== cjk(local) && (/[.;](?=\s+\S)|[。；](?=\s*\S)/.test(local) || grantsAndDenies(local))) return [];
  const safe = local.replace(SAFE_CLAUSE_NEG_RE, (x) => " ".repeat(x.length));
  const m = PROHIBITIVE_PREDICATE_RE.exec(safe);
  if (!m) return subjectProhibitionMismatch(claim, safe);
  if (claimKeepsProhibition(claim)) return [];
  // "must not exceed 16 bar" is "16 bar is the highest" (v48).
  if (/\b(?:exceed(?:s|ed|ing)?|above|over|more\s+than)\b|超过|高于/i.test(safe.slice(m.index)) && /\b(?:highest|maximum|max|most|limit|cap|ceiling)\b|最高|最多|最大|上限/i.test(claim)) return [];
  // About something else in the clause: "three years' rent comes to…" beside 不得转租 (v48).
  // Not a claim that allows something: "may subcontract 50%" over "shall not sublet 50%" (48.0).
  const allows = /\b(?:may|can|could|allowed|permitted|entitled|free)\b|可以|可(?!能)|允许|有权/i.test(claim);
  const verbs = prohibitedVerbs(safe, m.index);
  if (!allows && /\d/.test(claim) && verbs.length > 0 && !claimStatesVerb(claim, verbs)) return [];
  if (restatesTiming(safe.slice(m.index), claim)) return [];
  // A named exception ("except to an Affiliate", 除外) is not judged, as in the subject check (v44).
  if (PROHIBITION_EXCEPTION_RE.test(safe.slice(m.index))) return [];
  // "requires the Seller's consent" restates "shall not … without the Seller's consent" (v43).
  if (PROHIBITED_WITHOUT_CONSENT_RE.test(local) && CLAIM_REQUIRES_CONSENT_RE.test(claim.normalize("NFKC"))) return [];
  return [m[0]];
}

/** Words between a prohibition and the verb it governs (v44): modals, articles, the subject, "be". */
const AUX_WORDS = new Set(
  (
    "shall will may must can could would should might be been being is are was were have has had to the a an any " +
    "such ever also either each party parties other its their his her it they he she we you otherwise"
  ).split(" "),
);
const CJK_MODAL = /^[得能可以应当会再予被均都]+/;
/** An adverb between a modal and its verb ("shall not unreasonably withhold"), not `apply` / `rely`. */
const isAdverb = (w: string) => w.length > 4 && /ly$/.test(w) && !/ply$/.test(w);
const CJK_PREP = /^[对向就为与]/;

/** Latin content words (lowercased) of `text`, as written. */
function latinWords(text: string): string[] {
  return [...text.toLowerCase().matchAll(/[a-z][a-z'-]*/g)].map((m) => m[0]);
}

/** Whether two words share a stem (v44): `assign` / `assignment`, `subcontract` / `subcontracting`. */
function sameStem(a: string, b: string): boolean {
  const n = Math.min(a.length, b.length);
  if (n < 4) return a === b;
  let k = 0;
  while (k < n && a[k] === b[k]) k += 1;
  return k >= Math.min(5, n) || (k >= 4 && k === n);
}

/**
 * The verbs a prohibition at `at` in `text` governs (v44): the first content
 * word after it, past modals, the subject and adverbs ("Under no circumstances
 * may the Supplier subcontract" → subcontract); for Chinese, the two
 * characters after it, or every pair after a preposition (均不对…承担).
 */
function prohibitedVerbs(text: string, at: number): string[] {
  const rest = text.slice(at);
  if (/^[\u4e00-\u9fff]/.test(rest)) {
    const tail = rest.replace(/^在任何情况下[^，。；;]{0,16}?不|^(?:不能|不可以|不可|不应当?|均不)/, "").replace(CJK_MODAL, "");
    const run = /^[\u4e00-\u9fff]{2,16}/.exec(tail)?.[0] ?? "";
    if (!CJK_PREP.test(run)) return run.length >= 2 ? [run.slice(0, 2)] : [];
    const pairs: string[] = [];
    for (let i = 1; i + 2 <= run.length; i += 1) pairs.push(run.slice(i, i + 2));
    return pairs;
  }
  const words = [...rest.matchAll(/[A-Za-z][A-Za-z'-]*/g)].map((m) => m[0]);
  // The prohibition's own words.
  const own = latinWords(rest.slice(0, (SUBJECT_PROHIBITION_RE.exec(rest)?.[0] ?? "").length)).length;
  for (const w of words.slice(own, own + 8)) {
    const lw = w.toLowerCase();
    if (AUX_WORDS.has(lw) || isAdverb(lw) || /^[A-Z]/.test(w)) continue;
    return lw.length >= 3 ? [lw] : [];
  }
  return [];
}

/** Whether `claim` states one of `verbs` (v44). */
function claimStatesVerb(claim: string, verbs: readonly string[]): boolean {
  const norm = claim.normalize("NFKC");
  if (verbs.some((v) => /[\u4e00-\u9fff]/.test(v))) return verbs.some((v) => norm.includes(v));
  const words = latinWords(norm);
  return verbs.some((v) => words.some((w) => sameStem(v, w)));
}

/**
 * A claim that states as allowed what the clause prohibits on its subject
 * (v44): "Either party may assign" over "Neither party may assign". Only an
 * unconditional prohibition, and only when the claim states the governed verb
 * and does not negate or restrict it. A prohibition with an exception or a
 * condition ("except the Supplier", "without consent", "until delivery") is not
 * judged: whether a claim keeps it cannot be read from words reliably, and a
 * false alarm costs more than a miss (Codex on #229, three cases).
 */
function subjectProhibitionMismatch(claim: string, safeLocal: string): string[] {
  const m = SUBJECT_PROHIBITION_RE.exec(safeLocal);
  if (!m) return [];
  if (claimKeepsProhibition(claim)) return [];
  const verbs = prohibitedVerbs(safeLocal, m.index);
  if (verbs.length === 0 || !claimStatesVerb(claim, verbs)) return [];
  if (PROHIBITION_CONDITION_RE.test(safeLocal.slice(m.index))) return [];
  if (permittedElsewhere(safeLocal, m.index, verbs)) return [];
  return [m[0]];
}

/** A negation just before a verb (v44). */
const NEGATED_BEFORE_RE = /(?:\b(?:not|never|cannot|can't|won't|no)\b[^.;,]{0,24}|[不未无禁]\S{0,3})$/i;

/**
 * Whether `text` states one of `verbs` without a negation anywhere but where
 * the prohibition at `at` governs it (v44): "The Supplier may disclose…, but
 * the Customer cannot disclose…", "will not disclose customer data and will
 * disclose product specifications". Which actor or object a claim means is
 * not read from words, so such a passage is not judged (Codex on #229).
 */
function permittedElsewhere(text: string, at: number, verbs: readonly string[]): boolean {
  const spots: number[] = [];
  if (verbs.some((v) => /[一-鿿]/.test(v))) {
    for (const v of verbs) for (let i = text.indexOf(v); i >= 0; i = text.indexOf(v, i + 1)) spots.push(i);
  } else {
    for (const w of text.matchAll(/[A-Za-z][A-Za-z'-]*/g)) {
      if (verbs.some((v) => sameStem(v, w[0].toLowerCase()))) spots.push(w.index);
    }
  }
  // Chinese pairs after a preposition (均不对…承担) are all the prohibition's own, to its clause end.
  const cjkEnd = at + (/^[^，。；;]*/.exec(text.slice(at))?.[0].length ?? 0);
  const governed = spots.filter((i) => i >= at).sort((a, b) => a - b)[0];
  const own = (i: number) => i === governed || (/[\u4e00-\u9fff]/.test(text[i] ?? "") && i >= at && i < cjkEnd);
  return spots.some((i) => !own(i) && !NEGATED_BEFORE_RE.test(text.slice(Math.max(0, i - 32), i)));
}

/** A negator in a claim and what follows it (v44). */
const CLAIM_NEGATOR_RE =
  /\b(?:not|never|cannot|can't|won't|wouldn't|shouldn't|mustn't|isn't|aren't|doesn't|don't|didn't|wasn't|weren't)\b|\bnon-?([a-z]{4,})\b|(?:不得|不能|不可以|不可|不应当?|不会|不需要?|不必|无权|禁止|严禁)(?!抗力|分割|或缺|避免|思议|超过|低于|高于|少于|多于|晚于|早于)([\u4e00-\u9fff]{2,8})/gi;
/** A claim negation that states an exception rather than a flat denial (v44): "may not sublet without consent". */
const CLAIM_EXCEPTION_RE =
  /\b(?:without|unless|except|other\s+than|until|absent|before|prior\s+to|beyond|only)\b|未经|除非|除外|之前|以前|仅|只/i;
/** A source clause that limits what it allows (v44): "may disclose only to auditors", "if", "subject to". */
const CLAUSE_LIMIT_RE =
  /\b(?:only|solely|exclusively|if|provided|subject\s+to|upon|unless|except|until|with(?:\s+the)?\s+[\w']+\s+(?:consent|approval|permission))\b|仅|只|须|需|经|方可|除非|除外/i;

/** A negation that lifts a duty rather than forbids (v44): "need not", "not required to", 不必, 无需. */
const NO_DUTY_RE =
  /\b(?:needn't|need\s+not|(?:does|do|did)\s*n[o']t\s+(?:need|have)\s+to|(?:is|are|was|were)\s*n[o']t\s+(?:required|obliged|obligated|bound)\s+to|not\s+(?:required|obliged|obligated)\s+to|under\s+no\s+obligation)\b|不必|不需要?|无需|无须|没有义务|无义务/i;

/** A clause that denies by its verb (v44): "prevents the Supplier from disclosing", 阻止, 禁止 (Codex on #229). */
const CLAUSE_DENIES_RE =
  /\b(?:prevent|prohibit|forbid|bar|preclude|restrict|restrain|stop|ban)(?:s|ed|ing)?\b|\bforbade\b|\bforbidden\b|\brefrains?\s+from\b|\b(?:fail|refuse|decline|neglect|omit)(?:s|ed|ing)?\s+to\b|\bfailure\s+to\b|阻止|禁[止用忌]|忌用|限制|不允许|未能|拒绝/i;

/**
 * The verb a claim negates (v44): the first content word after `not`, past
 * auxiliaries and adverbs, with the content words that follow it.
 */
function negatedPhrase(m: RegExpExecArray, claim: string): { verb: string; rest: string[]; text: string } | null {
  if (m[2]) {
    const tail = m[2].replace(CJK_MODAL, "");
    const verb = tail.slice(0, 2);
    return tail.length >= 2 ? { verb, rest: [], text: `${m[0].slice(0, m[0].length - m[2].length)}${verb}` } : null;
  }
  if (m[1]) return { verb: m[1].toLowerCase(), rest: [], text: m[0] };
  const after = claim.slice(m.index + m[0].length);
  const words = (/^[^.;,:!?]*/.exec(after)?.[0] ?? "").match(/[A-Za-z][A-Za-z'-]*/g) ?? [];
  let k = 0;
  while (k < words.length && (AUX_WORDS.has(words[k]!.toLowerCase()) || isAdverb(words[k]!.toLowerCase()))) k += 1;
  const verb = words[k]?.toLowerCase();
  if (!verb || verb.length < 4) return null;
  const rest = words
    .slice(k + 1, k + 7)
    .map((w) => w.toLowerCase())
    .filter((w) => w.length >= 4 && !AUX_WORDS.has(w));
  return { verb, rest, text: `${m[0]} ${verb}` };
}

/**
 * A claim that adds a negation its clause does not have (v44): "Employees may
 * not disclose information" over "Employees may disclose information", "not
 * transferable" over "transferable". Held only when the clause states the
 * negated verb with no negation and no limit of its own ("only", "if"), every
 * other content word the claim negates is in the passage, and nowhere in the
 * passage is that verb or its object negated — a passage that says so in
 * another sentence supports the claim.
 */
function negationAddedMismatch(claim: string, passage: string, quote: string | null | undefined): string[] {
  const local = localClauseAroundQuote(passage, quote);
  const localScan = local.normalize("NFKC").replace(CLAIM_NEG_IDIOM_RE, " ");
  if (CLAIM_NEG_RE.test(localScan) || ELIDED_NEGATION_RE.test(localScan) || CLAUSE_LIMIT_RE.test(localScan) || CLAUSE_DENIES_RE.test(localScan)) {
    ELIDED_NEGATION_RE.lastIndex = 0;
    return [];
  }
  ELIDED_NEGATION_RE.lastIndex = 0;
  const normClaim = claim.normalize("NFKC").replace(CLAIM_NEG_IDIOM_RE, (x) => " ".repeat(x.length));
  if (CLAIM_EXCEPTION_RE.test(normClaim) || REVISION_ACK_RE.test(normClaim)) return [];
  const localWords = latinWords(local);
  const passageWords = latinWords(passage);
  const sentences = passage.normalize("NFKC").split(/[.;!?。；！？\n]+/);
  for (const m of normClaim.matchAll(CLAIM_NEGATOR_RE)) {
    // "need not", "does not have to", 不必: no duty, not a prohibition (Codex on #229).
    if (NO_DUTY_RE.test(normClaim.slice(Math.max(0, m.index - 16), m.index + m[0].length + 24))) continue;
    const phrase = negatedPhrase(m, normClaim);
    if (!phrase) continue;
    // The passage states the same negated term itself ("Non-current assets
    // include current investments"): the claim adds nothing (Codex on #229).
    const fold = (t: string) => t.normalize("NFKC").toLowerCase().replace(/[\s-]+/g, "");
    if (fold(passage).includes(fold(phrase.text))) continue;
    const cjk = /[\u4e00-\u9fff]/.test(phrase.verb);
    const inClause = cjk ? local.includes(phrase.verb) : localWords.some((w) => sameStem(phrase.verb, w));
    if (!inClause) continue;
    if (!phrase.rest.every((w) => passageWords.some((p) => sameStem(w, p)))) continue;
    // The passage negates the verb or its object elsewhere: the claim may rest on that sentence.
    const touched = [phrase.verb, ...phrase.rest];
    const negatedElsewhere = sentences.some((sent) => {
      const scan = sent.replace(CLAIM_NEG_IDIOM_RE, " ");
      if (!CLAIM_NEG_RE.test(scan) && !PROHIBITIVE_PREDICATE_RE.test(scan)) return false;
      if (cjk) return touched.some((t) => sent.includes(t));
      const ws = latinWords(sent);
      return touched.some((t) => ws.some((w) => sameStem(t, w)));
    });
    if (negatedElsewhere) continue;
    return [`${phrase.text.trim()} (negation added)`];
  }
  return [];
}

/**
 * The same flip read figure by figure (v48), so a clause with a floor on one
 * figure and a cap on another ("不少于五年，年租金不超过120万元") is held to both.
 */
function figureBoundFlipped(claim: string, local: string): string | null {
  const [claimText, text] = [prepareText(claim), prepareText(local)];
  const bound = (t: string, q: Quantity, permissive: boolean) => {
    const { head, tail } = statementAround(t, q);
    const d = boundDirections(`${head}${t.slice(q.start, q.end)}${tail}`, permissive);
    return d.upper === d.lower ? 0 : d.upper ? 1 : -1;
  };
  const ps = quantities(local, { implicit: true }).filter((p) => p.start !== undefined);
  for (const q of quantities(claim)) {
    const mine = bound(claimText, q, false);
    if (mine === 0) continue;
    const theirs = ps.filter((p) => statedIn(q, [p])).map((p) => bound(text, p, false));
    if (theirs.length > 0 && theirs.every((t) => t === -mine)) return mine < 0 ? "upper bound flipped to lower" : "lower bound flipped to upper";
  }
  return null;
}

/** Catch upper/lower bound direction flips on the same stated quantity (42.0; v43: more bound phrases, permissive claims, deadlines). */
function boundDirectionMismatch(claim: string, passage: string, quote: string | null | undefined): string[] {
  const local = localClauseAroundQuote(passage, quote);
  const flipped = figureBoundFlipped(claim, local);
  if (flipped) return [flipped];
  // A table's "Max power" bounds its own row, which the figure check above has read.
  if (local.includes("|")) return [];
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

/**
 * The Chinese name of a Latin role and back (v44): a Chinese answer about an
 * English contract says 买方 for "the Buyer". Only names with one reading.
 */
const ROLE_TRANSLATIONS: Readonly<Record<string, readonly string[]>> = {
  buyer: ["买方"],
  seller: ["卖方"],
  purchaser: ["采购方"],
  supplier: ["供应方"],
  licensor: ["许可方"],
  licensee: ["被许可方"],
  lessor: ["出租人", "出租方"],
  lessee: ["承租人", "承租方"],
  landlord: ["出租人", "出租方"],
  tenant: ["承租人", "承租方"],
  borrower: ["借款人"],
  lender: ["贷款人"],
  assignor: ["转让方"],
  assignee: ["受让方"],
  "party a": ["甲方"],
  "party b": ["乙方"],
};
function roleNames(role: string): string[] {
  const out = [role, ...(ROLE_TRANSLATIONS[role] ?? [])];
  for (const [latin, zh] of Object.entries(ROLE_TRANSLATIONS)) if (zh.includes(role)) out.push(latin);
  return [...new Set(out)];
}
function anyActive(text: string, role: string): boolean {
  return roleNames(role).some((name) => isActiveObligationSubject(text, name));
}

/** A party that owns or holds title (v44): "The Licensor owns all IP", 许可方享有…知识产权. */
function ownsAfter(text: string, role: string): string | null {
  const r = roleRe(role);
  const m = /[\u4e00-\u9fff]/.test(role)
    ? new RegExp(`${r}(?:[（(][^）)]{1,12}[）)])?\\s*(?:拥有|享有|保留)([^，。；;]{1,24})`).exec(text)
    : new RegExp(
        `\\b${r}\\b(?:\\s*\\([^)]{1,18}\\))?\\s+(?:(?:solely\\s+|exclusively\\s+)?owns|retains\\s+(?:all\\s+)?(?:ownership|title|rights?)|holds\\s+(?:all\\s+)?(?:title|ownership)|is\\s+the\\s+(?:sole\\s+|exclusive\\s+)?owner)\\b([^.;,]{1,60})`,
        "i",
      ).exec(text);
  return m ? m[1]! : null;
}

/** A denial in a claim about ownership (v44): "owns no", "does not own", "is not the owner", 不拥有, 无. */
const OWNERSHIP_DENIED_RE = /\b(?:no|none|not|never|neither|nor|doesn't|isn't|lacks?)\b|不|无|没有|并非/i;

/** "Each party retains ownership of its …", 双方各自拥有 (v44): ownership that is not one party's. */
const EACH_OWNS_RE =
  /\b(?:each|either|both)\s+part(?:y|ies)\b[^.;]{0,40}?\b(?:owns?|retains?|holds?|keeps?)\b|(?:各方|双方|每一方)(?:各自|均|分别)?[^。；;]{0,12}?(?:拥有|享有|保留)/i;
/** An owned object named by a possessive (v44): "its background IP", 其自有数据 — each owner's own. */
function ownPossessive(object: string): boolean {
  return /^\s*(?:(?:all\s+(?:of\s+)?)?(?:its|their|his|her)\b|own\b)|^\s*(?:其|自己的|自有|各自)/i.test(object);
}

/** Whether two owned objects share a word (v44): "all IP" / "all IP in the Software". */
function sameObject(a: string, b: string): boolean {
  if (/[\u4e00-\u9fff]/.test(a + b)) {
    for (let i = 0; i + 2 <= a.length; i += 1) if (/^[\u4e00-\u9fff]{2}$/.test(a.slice(i, i + 2)) && b.includes(a.slice(i, i + 2))) return true;
    return false;
  }
  const bw = latinWords(b).filter((w) => w.length >= 2 && !AUX_WORDS.has(w) && w !== "all");
  return latinWords(a).some((w) => w.length >= 2 && !AUX_WORDS.has(w) && w !== "all" && bw.some((x) => sameStem(w, x)));
}

/** Catch active-voice obligation swaps between binary contractual counterparties (42.0; v44: across languages, and ownership). */
function roleSwapMismatch(claim: string, passage: string, quote: string | null | undefined): string[] {
  const local = localClauseAroundQuote(passage, quote);
  const normClaim = claim.normalize("NFKC");
  const normLocal = local.normalize("NFKC");
  const cjk = (t: string) => /[一-鿿]/.test(t);
  for (const [a, b] of ROLE_PAIRS) {
    // Both parties act in the passage, and the claim is in another language: no telling which clause it restates (v48).
    if (cjk(normClaim) !== cjk(normLocal) && [a, b].every((x) => roleNames(x).some((n) => roleRe(n) && new RegExp(roleRe(n), "i").test(normLocal)))) continue;
    const pA = anyActive(normLocal, a);
    const pB = anyActive(normLocal, b);
    if (pA === pB) continue;
    const cA = anyActive(normClaim, a);
    const cB = anyActive(normClaim, b);
    if (cA === cB) continue;
    if (pA && cB) return [`role swap: ${b} vs ${a}`];
    if (pB && cA) return [`role swap: ${a} vs ${b}`];
  }
  // v44: who owns, held to the same object — "The Licensee owns all IP" over "The Licensor owns all IP".
  // Not where each party owns its own ("Each party retains its background IP"): there the
  // possessive names a different thing for each owner (Codex on #229).
  if (EACH_OWNS_RE.test(passage.normalize("NFKC"))) return [];
  // A claim that denies ownership ("The Licensee owns no IP") keeps, not swaps, the owner (Codex on #229).
  if (OWNERSHIP_DENIED_RE.test(normClaim)) return [];
  for (const [a, b] of ROLE_PAIRS) {
    const own = (text: string, role: string) => roleNames(role).map((n) => ownsAfter(text, n)).find((x) => x !== null) ?? null;
    const pA = own(normLocal, a);
    const pB = own(normLocal, b);
    if ((pA === null) === (pB === null)) continue;
    const cA = own(normClaim, a);
    const cB = own(normClaim, b);
    if ((cA === null) === (cB === null)) continue;
    if (pA !== null && cB !== null && sameObject(cB, pA) && !ownPossessive(cB)) return [`role swap: ${b} vs ${a}`];
    if (pB !== null && cA !== null && sameObject(cA, pB) && !ownPossessive(cA)) return [`role swap: ${a} vs ${b}`];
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

export interface ClaimReasons {
  /** Settled by the page itself: a figure it contradicts, a limit turned about, words it has struck out. */
  hard: string[];
  /** Read from words, which can be read wrongly: a hint for the reader, and no ground for a correction by itself (57.0). */
  wording: string[];
}

/**
 * Shared deterministic verification of a claim (and optional structured matrix
 * `value`) against its located source passage, quote, table slice, and redline
 * status (42.0). Used by both answer citation verification (`withClaim`) and
 * Record finding placement (`placeFinding`).
 */
export function claimReasons(
  claim: string,
  passage: string,
  quote: string | null | undefined,
  options: ClaimEvaluationOptions = {},
): ClaimReasons {
  const hard: string[] = [];
  const isHistorical = Boolean(options.struckOnly && REVISION_ACK_RE.test(claim));
  if (options.struckOnly && !isHistorical) {
    hard.push("struck-out text");
  } else if (!REVISION_ACK_RE.test(claim) && leansOnStruckWords(claim, passage, options.struckWords)) {
    hard.push("struck-out text");
  }
  // Prefer the located passage (already stripped of struck-out runs on revised
  // pages) over raw `quote` so a deleted figure inside a redline quote cannot
  // silently validate a claim about active terms (42.0). When the claim
  // explicitly describes the historical/deleted wording, include the located
  // deleted quote as numeric evidence so truthful historical claims pass.
  const baseContext = passage.trim().length > 0 ? passage : (quote ?? "");
  const historicalContext = isHistorical && quote ? `\n${quote}` : "";
  const numericContext = `${baseContext}${historicalContext}${options.siblingNumericContext ?? ""}`;
  hard.push(...judgeFigures(claim, numericContext).contradicted.map((q) => q.text));
  hard.push(...tableColumnMismatch(claim, options.tableSlice));
  hard.push(...proseYearMismatch(claim, numericContext, options.tableSlice));
  hard.push(...boundDirectionMismatch(claim, passage, quote));
  hard.push(...directionMismatch(claim, numericContext));

  const wording: string[] = [];
  let stands: boolean | undefined;
  /** What a wording rule finds, unless the passage says what the claim does: word for word, or in another statement. */
  const read = (rule: (text: string, words: string | null | undefined) => string[]) => {
    const found = rule(passage, quote);
    if (found.length === 0) return;
    stands ??= standsInPassage(claim, passage);
    if (!stands && !statedElsewhere(claim, passage, (part) => rule(part, null).length > 0)) wording.push(...found);
  };
  const omitted = elidedNegationsMissingFromClaim(options.skipped, claim);
  if (omitted.length > 0) read((text) => (omitted.some((w) => text.toLowerCase().includes(w)) || text === passage ? omitted : []));
  read((text, words) => clauseNegationMismatch(claim, text, words));
  read((text, words) => negationAddedMismatch(claim, text, words));
  read((text, words) => roleSwapMismatch(claim, text, words));
  if (hard.length + wording.length === 0) read((text) => contrastMismatch(claim, text, ROLE_PAIRS));
  // A limit is read with the whole passage: one statement alone does not have its condition.
  if (hard.length + wording.length === 0 && !standsInPassage(claim, passage)) wording.push(...limitMismatch(claim, passage));
  if (hard.length + wording.length === 0 && !options.tableSlice) wording.push(...misattributed(claim, numericContext, statedIn));

  const val = options.value?.trim();
  if (val) {
    hard.push(...judgeFigures(val, numericContext).contradicted.map((q) => q.text));
    hard.push(...tableColumnMismatch(val, options.tableSlice));
    hard.push(...boundDirectionMismatch(val, passage, quote));
  }
  return { hard: [...new Set(hard)], wording: [...new Set(wording)] };
}

/** Every reason, hard ones first. */
export function evaluateClaimAgainstPassage(
  claim: string,
  passage: string,
  quote: string | null | undefined,
  options: ClaimEvaluationOptions = {},
): string[] {
  const { hard, wording } = claimReasons(claim, passage, quote, options);
  return [...new Set([...hard, ...wording])];
}

/** The passages of a sentence's other citations, once found. */
function siblingText(
  path: string | undefined,
  siblings: ReadonlyArray<Pick<Citation, "pages" | "quote">> | undefined,
  lookup: typeof cachedCitationCheck,
): string {
  if (!path || !siblings) return "";
  const parts: string[] = [];
  for (const sib of siblings) {
    if (!sib.quote) continue;
    const sibCheck = lookup(path, sib);
    if (sibCheck?.status === "located") parts.push(sibCheck.passage ?? "", sib.quote);
  }
  return parts.length > 0 ? `\n${parts.join("\n")}` : "";
}

/**
 * What a sentence is compared with when the quick model reads it (50.0), or
 * null when that is left to the rules: struck-out words, table cells (the rules
 * know the columns), words OCR read poorly, a quote that is on the page more
 * than once, and a "sentence" too short to be one.
 */
export function comparedText(
  check: CitationCheck,
  claim: string,
  path?: string,
  siblings?: ReadonlyArray<Pick<Citation, "pages" | "quote">>,
  lookup: typeof cachedCitationCheck = cachedCitationCheck,
): string | null {
  if (check.status !== "located" || !check.passage?.trim() || check.tableSlice || check.struckOnly || check.struckWords?.length) return null;
  if (check.doubtful || (check.candidates?.length ?? 0) > 1 || claim.trim().length < 6) return null;
  return `${check.passage}${siblingText(path, siblings, lookup)}`;
}

type Verdict = { reasons: string[]; wordingOnly: boolean; open: string[] };

/** What was found for a sentence, by the check it was held to: gone with the check (55.0). */
const verdicts = new WeakMap<CitationCheck, Map<string, Verdict>>();

/**
 * A sentence held to one of its check's passages, once: the chip, the strip above the answer, its footer
 * and the margin each ask, and a conversation of forty answers froze the window for a second as it opened.
 */
function verdictOf(
  check: CitationCheck,
  cand: Pick<NonNullable<CitationCheck["candidates"]>[number], "passage" | "skipped" | "tableSlice">,
  claim: string,
  quote: string | null | undefined,
  siblingNumericContext: string,
): Verdict {
  let known = verdicts.get(check);
  if (!known) verdicts.set(check, (known = new Map()));
  const key = [claim, quote ?? "", siblingNumericContext, check.candidates?.indexOf(cand as never) ?? -1].join("\0");
  let verdict = known.get(key);
  if (!verdict) {
    const { hard, wording } = claimReasons(claim, cand.passage, quote, {
      skipped: cand.skipped,
      tableSlice: cand.tableSlice,
      struckOnly: check.struckOnly,
      struckWords: check.struckWords,
      siblingNumericContext,
    });
    const reasons = [...new Set([...hard, ...wording])];
    const open = reasons.length > 0 ? [] : judgeFigures(claim, `${cand.passage}${siblingNumericContext}`).unsettled.map((q) => q.text);
    known.set(key, (verdict = { reasons, wordingOnly: hard.length === 0, open }));
  }
  return verdict;
}

/** Whether the page itself is against the sentence: of a check with one passage, as those compared by the model are. */
export function hardAgainst(
  check: CitationCheck,
  claim: string,
  quote?: string | null,
  path?: string,
  siblings?: ReadonlyArray<Pick<Citation, "pages" | "quote">>,
  lookup: typeof cachedCitationCheck = cachedCitationCheck,
): boolean {
  const only = check.candidates?.[0] ?? { passage: check.passage ?? "", skipped: check.skipped, tableSlice: check.tableSlice };
  const { reasons, wordingOnly } = verdictOf(check, only, claim, quote, siblingText(path, siblings, lookup));
  return reasons.length > 0 && !wordingOnly;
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
  // The quick model's reading of these very words, when there is one, stands for the rules (50.0).
  const compared = comparedText(check, claim, docPath, siblings, lookup);
  const wrong = compared === null ? undefined : readingOf(claim, compared);
  // Against a figure or a limit one letter does not stand (62.0): it let go 6 wrong sentences of 43 to be right about 4.
  if (compared !== null && (hardAgainst(check, claim, quote, docPath, siblings, lookup) ? clearedOf(claim, compared) : wrong === false)) return check;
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

  const siblingNumericContext = siblingText(docPath, siblings, lookup);

  let first: Verdict | null = null;
  for (const cand of candidates) {
    const verdict = verdictOf(check, cand, claim, quote, siblingNumericContext);
    const { reasons, open } = verdict;
    if (reasons.length === 0 && wrong) return { ...check, status: "mismatch", unstated: [] };
    if (reasons.length === 0) {
      return cand.passage === check.passage && cand.rects === check.rects
        ? open.length > 0
          ? { ...check, unsettled: open }
          : check
        : {
            ...check,
            ...(open.length > 0 ? { unsettled: open } : {}),
            rects: cand.rects,
            passage: cand.passage,
            skipped: cand.skipped,
            tableSlice: cand.tableSlice,
          };
    }
    first ??= verdict;
  }
  if (check.doubtful) {
    return { ...check, status: "unconfirmed" };
  }
  return { ...check, status: "mismatch", unstated: first?.reasons ?? [], ...(first?.wordingOnly && !wrong ? { wordingOnly: true } : {}) };
}

// The result store and its subscription live in `citation-check-store.ts`, so
// the app shell can clear, read and subscribe without loading this engine.
export {
  cachedCitationCheck,
  checksEpoch,
  checksRevision,
  clearCitationChecks,
  subscribeChecks,
  type CitationCheck,
  type CitationStatus,
} from "./citation-check-store";

/** Check one citation against the document at `path`, which has `totalPages` pages. */
export function checkCitation(
  path: string,
  totalPages: number,
  c: Pick<Citation, "pages" | "quote">,
): Promise<CitationCheck> {
  const k = checkKey(path, c);
  const done = results.get(k);
  // Unreadable while OCR was off: turning it on is what could make it readable.
  const stale = readWithoutOcr.has(k) && ocrEnabled();
  if (done && !transient.has(k) && !stale) return Promise.resolve(done);
  const inFlight = pending.get(k);
  if (inFlight) return inFlight;
  const job: Promise<CitationCheck> = resolveCitation(path, totalPages, c).then(({ check, failedRead, emptyPage }) => {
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

/**
 * One citation read against its pages. `read` is where the page runs come
 * from: the app's own pages, or the evaluation's extracted ones — so the
 * scorer (`eval/lib/score.ts`) grades with this function and not a copy of it.
 * It had a copy until v48, which read every citation as not found from 40.0 on.
 */
export async function resolveCitation(
  path: string,
  totalPages: number,
  c: Pick<Citation, "pages" | "quote">,
  read: typeof pageRuns = pageRuns,
): Promise<{ check: CitationCheck; failedRead: boolean; emptyPage?: boolean }> {
  const settled = (check: CitationCheck) => ({ check, failedRead: false });
  if (totalPages > 0 && c.pages.some((p) => p > totalPages)) return settled({ status: "outOfRange" });
  if (!c.quote) return settled({ status: "unchecked" });
  // Longer than a citation can be (v47): not checked on a part of it, which
  // would pass an invented tail on the strength of a real head.
  if (quoteTooLong(c.quote)) return settled({ status: "unchecked" });

  let sawAbsent = false;
  let sawUnreadable = false;
  let sawRecognised = false;
  let failedRead = false;
  let emptyPage = false;
  for (const page of c.pages) {
    const runs = await read(path, page);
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
    const runsA = await read(path, pA);
    const runsB = await read(path, pB);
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
