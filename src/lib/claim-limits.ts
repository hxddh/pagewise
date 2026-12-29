/**
 * What a claim leaves of the limits its passage sets (58.0): "in every case" for "only if", all for some, below for
 * above, no consent for consent, cause for correlation. The words were nearly the passage's own, so nothing else
 * spoke. Only the words that set a limit are listed. Each is held to the one statement that has the claim's other
 * words, and says nothing where the claim is denied, hedged, or in words the passage does not have.
 */
import { statementsOf, subjectsOf } from "./claim-scope";

const CJK = /[一-鿿]/;
const DENIED = /\b(?:not|no|never|none|neither|nor|cannot|without)\b|n['’]t\b|[不未无非没]|禁止/i;
const HEDGED = /\b(?:may|might|could|possibl[ey]|suggests?|likely)\b|可能|或许|也许|提示/i;

interface Statement {
  text: string;
  /** With what stands before and after it in its sentence: a condition may be a clause of its own. */
  before: string;
  after: string;
}

/** The statement of the passage that the claim's own words are in, all that the passage has of them; null when they are spread, or too few. */
function statementOf(claimWords: string, passage: string, least: number): Statement | null {
  const mine = [...subjectsOf(claimWords.toLowerCase())];
  if (mine.length < 2) return null;
  const parts = statementsOf(passage).map((p) => passage.slice(p.start, p.end));
  const of = parts.map((p) => subjectsOf(p.toLowerCase()));
  const all = new Set(of.flatMap((s) => [...s]));
  const there = mine.filter((w) => all.has(w));
  if (there.length < 2 || there.length / mine.length < least) return null;
  const fits = of.flatMap((s, i) => (there.every((w) => s.has(w)) ? [i] : []));
  if (fits.length !== 1) return null;
  const i = fits[0]!;
  const near = (k: number, end: RegExp) => {
    const at = passage.indexOf(parts[Math.min(k, i)]!);
    const between = passage.slice(at, passage.indexOf(parts[Math.max(k, i)]!, at));
    return end.test(between) ? "" : (parts[k] ?? "");
  };
  const STOP = /[。；;!?！？\n]|\.(?=\s|$)/;
  return { text: parts[i]!, before: i > 0 ? near(i - 1, STOP) : "", after: i + 1 < parts.length ? near(i + 1, STOP) : "" };
}

const ALWAYS =
  /\bin\s+(?:every|all|any)\s+(?:case|event|circumstance)s?\b|\bunder\s+(?:all|any)\s+circumstances\b|\balways\b|\bunconditional(?:ly)?\b|\b(?:at\s+any\s+time\s+and\s+)?for\s+any\s+reason\b|\bwhether\s+or\s+not\b|\bregardless\s+of\b|(?:在)?任何情况下?|无条件地?|无论|不论|一律|总是|始终/i;
const CONDITION = /\bonly\s+(?:if|when|where|after|with|in)\b|\bunless\b|\bexcept\b|\bprovided\s+that\b|\bsubject\s+to\b|仅在|仅限|只有|只能在|除非|除[^，。；]{1,40}外|方可(?!以)|为前提/i;
const CONDITION_FIRST = /^\s*(?:only\s+(?:if|when|where)|unless|except|provided|subject\s+to|仅在|只有|除非|除|但)/i;

/** "In every case" where the passage says only if, unless or except. */
function withoutCondition(claim: string, passage: string): string | null {
  const always = ALWAYS.exec(claim);
  if (!always) return null;
  const rest = claim.replace(always[0], " ");
  if (DENIED.test(rest) || CONDITION.test(rest)) return null;
  const s = statementOf(rest, passage, 0.6);
  if (!s || ALWAYS.test(`${s.before} ${s.text} ${s.after}`)) return null;
  const condition = CONDITION.exec(s.text) ?? (CONDITION_FIRST.test(s.before) ? (CONDITION.exec(s.before) ?? CONDITION_FIRST.exec(s.before)) : null) ?? CONDITION_FIRST.exec(s.after);
  return condition ? `${always[0].trim()} (${condition[0].trim()})` : null;
}

const CONSENT = "consent|approval|permission|authori[sz]ation";
const CONSENT_ZH = "同意|批准|许可|授权";
const NEEDLESS = new RegExp(
  `\\bwithout\\s+(?:[\\w'’]+\\s+){0,6}?(?:${CONSENT})\\b|\\bno\\s+(?:prior\\s+|written\\s+)*(?:${CONSENT})\\s+(?:is|are)\\s+(?:needed|required|necessary)|\\bnot\\s+(?:need|require)\\s+(?:[\\w'’]+\\s+){0,6}?(?:${CONSENT})\\b|(?:无需|无须|不需要?|不必|不用|不经|未经)[^，。；]{0,12}?(?:${CONSENT_ZH})`,
  "i",
);
const NEEDED = new RegExp(`\\b(?:with|requires?|needs?|subject\\s+to|obtain)\\s+(?:[\\w'’]+\\s+){0,6}?(?:${CONSENT})\\b|(?:经|取得|征得|获得)[^，。；]{0,12}?(?:${CONSENT_ZH})`, "i");
const FORBIDDEN = /\b(?:may|shall|must|can)\s*not\b|\b(?:neither|no\s+(?:party|person|one))\b|不得|不能|不可|禁止|无权/i;

/** "No consent needed" where the passage asks for it. */
function withoutConsent(claim: string, passage: string): string | null {
  const said = NEEDLESS.exec(claim);
  if (!said || FORBIDDEN.test(claim) || !/^[^?？]*$/.test(claim)) return null;
  const allows = (t: string) => NEEDLESS.test(t) && !FORBIDDEN.test(t);
  const whole = passage.split(/[。；;!?！？\n]|\.(?=\s|$)/);
  if (whole.some(allows)) return null;
  const words = subjectsOf(claim.replace(said[0], " ").toLowerCase());
  const asks = whole.find((t) => {
    if (!(NEEDLESS.test(t) ? FORBIDDEN.test(t) : NEEDED.test(t) && !FORBIDDEN.test(t))) return false;
    const there = subjectsOf(t.toLowerCase());
    return words.size > 0 && [...words].filter((w) => there.has(w)).length / words.size >= 0.6;
  });
  const needs = asks && (NEEDLESS.exec(asks) ?? NEEDED.exec(asks));
  return needs ? `${said[0].trim()} (${needs[0].trim()})` : null;
}

const CAUSES = /\b(?:causes?|caused|leads?\s+to|led\s+to|results?\s+in|resulted\s+in|because\s+of|due\s+to)\b|导致|引起|造成|致使/i;
const GOES_WITH = /\b(?:associated|correlated?|correlates|linked)\s+(?:with|to)\b|\b(?:association|correlation)s?\b|(?:与|和)[^，。；]{1,30}?(?:相关(?!的)|有关|关联)|相关性/i;

/** A cause where the passage has two things go together. */
function madeCause(claim: string, passage: string): string | null {
  const said = CAUSES.exec(claim);
  if (!said || DENIED.test(claim) || HEDGED.test(claim) || CAUSES.test(passage)) return null;
  const s = statementOf(claim.replace(said[0], " "), passage, 0.6);
  const there = s && GOES_WITH.exec(s.text);
  return there ? `${said[0]} (${there[0]})` : null;
}

const ALL = /\b(?:all|every|each)\s+(?:(?:one\s+)?of\s+)?(?:the\s+)?(?:(?:two|three|four|five|six|seven|eight|nine|ten|\d+)\s+)?([a-z]{3,})|(?:所有|全部|全体|每一?[个位名家台项]?)(?:的)?([一-鿿]{2})/gi;
const SOME =
  /\b(?:some|several|most|many|a\s+few|(?:one|two|three|four|five|six|seven|eight|nine|\d+)\s+(?:out\s+)?of)\s+(?:of\s+)?(?:the\s+)?(?:(?:two|three|four|five|six|seven|eight|nine|ten|\d+)\s+)?([a-z]{3,})|(?:大?部分|有些|有的|某些|一些|多数|少数)(?:的)?([一-鿿]{2})/gi;
const singular = (w: string) => w.toLowerCase().replace(/ies$/, "y").replace(/s$/, "");
const counted = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => ({ said: m[0], thing: singular(m[1] ?? m[2]!) }));

/** All of them where the passage says some. */
function madeAll(claim: string, passage: string): string | null {
  if (DENIED.test(claim)) return null;
  for (const mine of counted(claim, ALL)) {
    if (counted(passage, ALL).some((x) => x.thing === mine.thing)) continue;
    const s = statementOf(claim, passage, 0.75);
    const some = s && counted(s.text, SOME).find((x) => x.thing === mine.thing);
    if (some) return `${mine.said} (${some.said})`;
  }
  return null;
}

const NUMBER = "(?:[$€£¥]\\s*)?(\\d[\\d,]*(?:\\.\\d+)?|[一二三四五六七八九十百千万]+)";
const OVER = new RegExp(`(\\bnot\\s+|\\bno\\s+|不)?(?:\\b(?:above|over|exceed(?:s|ed|ing)?|(?:more|greater|higher|longer|later)\\s+than)\\b|超过|高于|大于|多于)\\s*${NUMBER}`, "gi");
const UNDER = new RegExp(`(\\bnot\\s+|\\bno\\s+|不)?(?:\\b(?:below|under|(?:less|fewer|lower|shorter|earlier)\\s+than)\\b|低于|少于|小于|不足|不到)\\s*${NUMBER}`, "gi");
const AFTER = new RegExp(`${NUMBER}\\s*[一-鿿]{0,3}?(以上|以下)`, "g");

const SCALE = /\b(?:hundred|thousand|million|billion|percent)\b/gi;

/** On which side of each figure `text` stands: 1 above, -1 below. */
function sides(text: string): Array<{ n: string; side: 1 | -1; said: string }> {
  const read = (re: RegExp, side: 1 | -1) =>
    [...text.matchAll(re)].map((m) => ({ n: m[2]!.replace(/,/g, ""), side: (m[1] ? -side : side) as 1 | -1, said: m[0] }));
  return [...read(OVER, 1), ...read(UNDER, -1), ...[...text.matchAll(AFTER)].map((m) => ({ n: m[1]!.replace(/,/g, ""), side: (m[2] === "以上" ? 1 : -1) as 1 | -1, said: m[0] }))];
}

/** Below a figure where the passage says above it, of the same thing. */
function otherSideOf(claim: string, passage: string): string | null {
  for (const mine of sides(claim)) {
    const rest = claim.replace(mine.said, " ").replace(SCALE, " ");
    if (DENIED.test(rest)) continue;
    const s = statementOf(rest, passage, 0.8);
    if (!s || DENIED.test(s.text.replace(/不(?:超过|高于|低于|少于|足|到)/g, " "))) continue;
    const there = sides(s.text).filter((x) => x.n === mine.n);
    // "Bids must be under 3 million" beside "bids over 3 million are rejected": the passage says another thing of its side.
    const its = subjectsOf(s.text.replace(there[0]?.said ?? "", " ").replace(SCALE, " ").toLowerCase());
    const said = subjectsOf(rest.toLowerCase());
    if ([...its].filter((w) => said.has(w)).length < its.size * 0.6) continue;
    if (there.length === 1 && there[0]!.side !== mine.side) return `${mine.said.trim()} (${there[0]!.said.trim()})`;
  }
  return null;
}

/** The limit of `passage` that `claim` drops or turns round, in words the reader can check; at most one. */
export function limitMismatch(claim: string, passage: string): string[] {
  if (passage.includes("|") || CJK.test(claim) !== CJK.test(passage)) return [];
  const [c, p] = [claim.normalize("NFKC"), passage.normalize("NFKC")];
  const found = withoutCondition(c, p) ?? withoutConsent(c, p) ?? madeCause(c, p) ?? madeAll(c, p) ?? otherSideOf(c, p);
  return found ? [found] : [];
}
