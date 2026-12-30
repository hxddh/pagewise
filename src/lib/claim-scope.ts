/**
 * Whether what a passage denies is what the claim says (57.0). The wording rules compare predicates: "a deposit is
 * refundable before work starts, and not after" has a "not", and the true half of it was marked, then "corrected"
 * into a false one. Two questions stand before every such mark: is the claim there in the passage's own words, and
 * does another statement of the passage say what the claim does?
 */
const CJK = /[一-鿿]/;
const SENTENCE_END = /[。；;!?！？\n]|\.(?=\s|$)/;
/** Where one statement may end and another begin. */
const BREAK = /[。；;!?！？\n，,]|\.(?=\s|$)|\s(?:and|but|while|whereas|yet|although|though)\s|但是?|而(?![且是已])|同时|并(?![非不未])/gi;
/** 不可抗力, 不动产, "not only", "no less than": their "not" denies nothing. */
const NO_DENIAL =
  /不(?:可抗力|动产|锈钢|仅|但|止|限于|[得应能可]?(?:超过|少于|低于|多于|高于|晚于|早于|迟于))|无(?:论|形|线|人机)|非(?:常|洲)|未(?:来|成年)|\b(?:not|no)\s+(?:only|merely|limited|less|more|fewer|later|earlier)\b|\bnot\s+(?:to\s+)?exceed\b/gi;
const DENIAL = /\b(?:not|no|never|neither|nor|none|nothing|cannot|non|prohibit\w*|forbid\w*|exclud\w*)\b|n['’]t\b|[不未无非]|没有?|禁止|严禁/i;
/** A condition the claim has to carry too. */
const LIMIT = /\b(?:only|solely|unless|except|if|provided|subject\s+to|as\s+long\s+as)\b|除非|除外|如果|若|假如|倘若|仅|只有|只能|只可|方可(?!以)|才[可能]|须经|条件下|前提下|情况下/i;
/** What is forbidden without consent is allowed with it; what is allowed without it is allowed. */
const LIFTED = /\bwithout\b|未经/i;
const limits = (t: string, denied: boolean) => LIMIT.test(t) || (denied && LIFTED.test(t));
const LIMIT_FIRST = /^\s*(?:and\s+|but\s+|but\s+then\s+|then\s+)?(?:only|solely|unless|except|if|provided|subject\s+to|as\s+long\s+as)\b|^\s*(?:但|且|并)?(?:除非|除|如|若|假如|倘若|当|仅|只有|只能|只可|须|需|应?经)/i;
/** Said of the whole statement before it: "…, which is no longer the case". */
const TAKEN_BACK = /\b(?:not|no\s+longer)\s+(?:the\s+case|true|correct|valid|apply|applicable|in\s+force)\b|不(?:成立|正确|存在|属实|再适用|适用)|已(?:取消|废止|失效)/i;

const plain = (t: string) => t.replace(NO_DENIAL, (m) => "·".repeat(m.length));
const denies = (t: string) => DENIAL.test(plain(t));
const lastEnd = (text: string, re: RegExp) => {
  let end = 0;
  for (const m of text.matchAll(new RegExp(re.source, "gi"))) end = m.index + m[0].length;
  return end;
};
const firstBreak = (text: string, re: RegExp) => {
  const at = text.search(new RegExp(re.source, "i"));
  return at < 0 ? text.length : at;
};

/**
 * Whether the words of `text` from `start` to `end` hold as they stand: nothing round them denies them ("定金可退的情形不存在",
 * "no clause says that …") or sets a condition the claim is silent about.
 */
function holdsAlone(text: string, start: number, end: number, claim: string): boolean {
  if (/[被非不无未]$/.test(text.slice(0, start)) || /\bnon[-\s]?$/i.test(text.slice(0, start))) return false;
  const from = lastEnd(text.slice(0, start), SENTENCE_END);
  const head = text.slice(from, start);
  const rest = text.slice(end, end + firstBreak(text.slice(end), SENTENCE_END));
  const before = head.slice(lastEnd(head, BREAK));
  const cut = firstBreak(rest, BREAK);
  const [after, next] = [rest.slice(0, cut), rest.slice(cut)];
  if (denies(before) || denies(after)) return false;
  // "The Tenant shall not: (a) …; (b) …": the denial is before the colon.
  const lead = /[^。!?！？]*[:：](?=[^。!?！？]*$)/.exec(text.slice(Math.max(0, start - 400), start))?.[0];
  if (lead && !/\.\s/.test(lead.slice(lead.search(/[:：]/))) && denies(lead.slice(lastEnd(lead, /[。!?！？\n]|\.(?=\s)/)))) return false;
  const following = next.replace(new RegExp(`^(?:${BREAK.source})`, "i"), "");
  const nextOwn = following.slice(0, firstBreak(following, BREAK));
  if (TAKEN_BACK.test(nextOwn)) return false;
  const denied = denies(claim);
  if (limits(claim, denied)) return true;
  const earlier = head.slice(0, head.length - before.length).split(new RegExp(BREAK.source, "i"));
  return !limits(before, denied) && !limits(after, denied) && !LIMIT_FIRST.test(nextOwn) && !earlier.some((x) => x && (LIMIT_FIRST.test(x) || (denied && LIFTED.test(x))));
}

/** `text` without spaces and punctuation, and where each character of it stood. */
function bare(text: string): { letters: string; at: number[] } {
  let letters = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (/[\s\p{P}\p{S}]/u.test(text[i]!)) continue;
    letters += text[i]!;
    at.push(i);
  }
  return { letters, at };
}
const fold = (t: string) => t.normalize("NFKC").toLowerCase();

/** The claim is a run of the passage, word for word but for spaces, width and punctuation, and holds there. */
export function standsInPassage(claim: string, passage: string): boolean {
  const [said, text] = [fold(claim), fold(passage)];
  const mine = bare(said).letters;
  if (mine.length < (CJK.test(mine) ? 4 : 8)) return false;
  const { letters, at } = bare(text);
  for (let i = letters.indexOf(mine); i >= 0; i = letters.indexOf(mine, i + 1)) {
    const [start, end] = [at[i]!, at[i + mine.length - 1]! + 1];
    const cutsWord = /[a-z0-9]/.test(mine[0]!) && /[a-z0-9]/.test(text[start - 1] ?? "") || (/[a-z0-9]/.test(mine.at(-1)!) && /[a-z0-9]/.test(text[end] ?? ""));
    if (!cutsWord && holdsAlone(text, start, end, said)) return true;
  }
  return false;
}

const OWN_PREDICATE = /\b(?:may|can|could|shall|must|will|would|should|is|are|was|were|has|have|had|do|does|did|cannot|not|no|never|neither)\b|n['’]t\b|[可能应须由是为有属享免禁不未无]|负责|承担|包含|包括|支持|需要/i;

/** The statements of a passage. A piece that only goes on with a list ("assign, transfer or pledge") stays with what governs it. */
export function statementsOf(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let start = 0;
  let joined = false;
  const close = (end: number, ends: boolean) => {
    const piece = text.slice(start, end);
    const last = out.at(-1);
    if (!piece.trim()) {
      if (ends) joined = false;
      return;
    }
    const own = OWN_PREDICATE.test(piece);
    // "Cats and | dogs may not": the first has no predicate yet, so the next completes it.
    const open = last && joined && !OWN_PREDICATE.test(text.slice(last.start, last.end)) && !CJK.test(piece);
    if (last && joined && (open || (!own && denies(text.slice(last.start, last.end))))) last.end = end;
    else out.push({ start, end });
    joined = !ends;
  };
  for (const m of text.matchAll(BREAK)) {
    close(m.index, SENTENCE_END.test(m[0]) || m[0] === ".");
    start = m.index + m[0].length;
  }
  close(text.length, true);
  return out;
}

const FILLER = new Set(
  ("the a an and or of in on at to for with by from as into than that this these those it its their his her our your they them he she we you which who whom whose there any all each every such both " +
    "either be been being is are was were am do does did has have had may can could shall must will would should might also only just not no nor never neither none cannot without if unless except when while but yet").split(" "),
);
/** 还 beside 退, 费 beside 用: half of a word said shorter or longer. */
const FILLER_ZH = /[的了在于由被可以能应当须得有会予等及和与或其该本也都均还所为是且并而但不未无非没要需行进向对给将把用费]/g;
const stem = (w: string) => w.replace(/['’]s$/, "").replace(/ies$/, "y").replace(/(?<=[a-z]{3})(?:able|ible|ment|ing|ed|es|s|e)$/, "");

/** What a statement is of: Latin words by their stem, Chinese by the character. */
export function subjectsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const [w] of text.matchAll(/[a-z][a-z'’]+/g)) if (!FILLER.has(w)) out.add(stem(w));
  for (const [c] of text.replace(FILLER_ZH, " ").matchAll(/[一-鿿]/g)) out.add(c);
  return out;
}

/**
 * Another statement of the passage says what the claim does: it has every word of the claim that the contradicting
 * one has, more of them, and does not contradict it. With the subject exchanged ("tenants may keep dogs") the word
 * that tells them apart is in the contradicting statement alone, and the mark stays. A contradicting statement with
 * none of the claim's words is about something else as soon as another has a fair part of them.
 */
export function statedElsewhere(claim: string, passage: string, contradicts: (statement: string) => boolean): boolean {
  if (passage.includes("|")) return false;
  const [said, text] = [fold(claim), passage.normalize("NFKC")];
  const parts = statementsOf(text);
  if (parts.length < 2) return false;
  const mine = subjectsOf(said);
  if (mine.size === 0) return false;
  const has = (p: { start: number; end: number }) => new Set([...subjectsOf(fold(text.slice(p.start, p.end)))].filter((w) => mine.has(w)));
  const read = parts.map((p) => ({ p, words: has(p), against: contradicts(text.slice(p.start, p.end)) }));
  const against = read.filter((r) => r.against);
  if (against.length === 0) return false;
  if (against.every((r) => r.words.size === 0) && read.some((r) => !r.against && r.words.size >= Math.max(2, mine.size / 3))) return true;
  return read.some(
    ({ p, words, against: bad }) =>
      !bad &&
      denies(text.slice(p.start, p.end)) === denies(said) &&
      (limits(said, denies(said)) || !limits(text.slice(p.start, p.end), denies(said))) &&
      words.size >= mine.size / 2 &&
      against.every((r) => [...r.words].every((w) => words.has(w)) && (words.size > r.words.size || words.size >= mine.size * 0.8)) &&
      holdsAlone(text, p.start, p.end, said),
  );
}

/** A claim in another language than a passage that both grants and denies: no telling which of the two it restates. */
export function grantsAndDenies(passage: string): boolean {
  const text = passage.normalize("NFKC");
  const parts = statementsOf(text).filter((p) => OWN_PREDICATE.test(text.slice(p.start, p.end)));
  return parts.some((p) => denies(text.slice(p.start, p.end))) && parts.some((p) => !denies(text.slice(p.start, p.end)));
}
