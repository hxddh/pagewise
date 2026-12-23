/**
 * A claim that says what the passage denies, or denies what it says (v49).
 *
 * "本项目接受联合体投标" over "本项目不接受联合体投标", "combining an ACE
 * inhibitor with an ARB is recommended" over "Do not combine an ACE inhibitor
 * with an ARB": the same words, with the one that turns them round left out.
 * Only the same words count — several in a row, right behind the negation — so
 * a paraphrase is never judged here, and neither is a denial with a condition,
 * which a correct claim may state from the side where it is allowed.
 */
const NEGATED_ZH_RE = /(?:不(?!得|能|可|应|超|少|低|高|多|晚|早|迟|大|小|足|到|满|仅|但|同|过|论|管|断|当|良|动|锈)|未(?!经|来|必)|没有|并非|非(?!常|典|流|金|营|公))([一-鿿A-Za-z0-9]{4,24})/g;
/** What may stand between: the denial holds only in some cases, or is taken back. */
const CONDITION_RE = /除非|除外|未经|如果|若|否则|仅|只|以外|之前|以前|\b(?:unless|except|without|only|until|if|before|other\s+than|merely|solely|necessarily|yet)\b/i;
const NEGATIVE_RE = /[不未无非没禁勿免拒]|\b(?:no|not|never|none|neither|nor|without|cannot|avoid\w*|against|refus\w*|den(?:y|ied|ies)|fail\w*|lack\w*|prohibit\w*|forbid\w*|exclu\w*|rather|un\w{4,})\b|n['’]t\b/i;
const NEGATED_EN_RE = /\b(?:(?:do|does|did|is|are|was|were|will|has|have|had)\s*(?:not|n['’]t)|never)\s+([^.;:!?\n]{8,160})/gi;
const LIGHT = new Set("the a an of in on at to for by with and or as be been being any such that this these those its their it from into".split(" "));
const stem = (w: string) => w.replace(/['’]s$/, "").replace(/(?:ing|ed|es|e|s)$/, "");
/** Numbers and single capitals too: "30 patients", "arm B" and "type 2" are told apart by nothing else. */
const words = (t: string) =>
  [...t.matchAll(/\d+(?:[.,]\d+)*|(?<=[a-z0-9]\s)[A-Z](?![\w'’])|[A-Za-z][\w'’-]+/g)]
    .map((m) => (/^[A-Z]$/.test(m[0]) ? m[0] : m[0].toLowerCase()))
    .filter((w) => !LIGHT.has(w))
    .map(stem);
const numbers = (t: string): string[] => t.match(/\d+(?:[.,]\d+)*/g) ?? [];
const pairs = (t: string) => Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2));
/** A comma between two phrases, not the one in 1,000. */
const COMMA_RE = /[,，](?!\d{3}(?!\d))|[:：]/;
const clauses = (t: string) => t.normalize("NFKC").split(/[。；！？!?;\n]|\.(?=\s|$)/);

/**
 * Whether what stands before a negation, the thing it is said of, is what
 * `saying` speaks of too: "the adult cohort did not …" says nothing about the
 * pediatric one. An instruction ("Do not combine …") names no one; of a list
 * ("A、B 不计入") either will do.
 */
function sameSubject(before: string, saying: string): boolean {
  const own = before.split(COMMA_RE).at(-1)!;
  const theirs = new Set(words(saying));
  if (!words(own).every((w) => theirs.has(w))) return false;
  const listed = own.replace(/[但并也均都尚仍还则而且的]/g, "").split("、").map((t) => t.match(/[一-鿿A-Za-z0-9]+/g)?.filter((r) => /[一-鿿\d]/.test(r)) ?? []);
  return listed.some((run) => run.every((r) => (r.length === 1 ? [r] : pairs(r)).every((part) => saying.includes(part))));
}

/** Where a statement ends inside a sentence: what one part says is not said of the next one's subject. */
const PART_RE = /[,，](?!\d{3}(?!\d))|[;；:：。！？!?\n]|\.(?=\s|$)|\b(?:while|whereas|but)\b|\band\s+(?=(?:the|this|these|those)\b)/i;

/** The words `denying` turns round that one part of `text` states as they are, or null. */
function turnedRound(denying: string, text: string): string | null {
  if (NEGATIVE_RE.test(text)) return null;
  for (const part of text.split(PART_RE)) {
    const found = part.trim() ? deniedIn(denying, part) : null;
    if (found) return found;
  }
  return null;
}

function deniedIn(denying: string, saying: string): string | null {
  for (const clause of clauses(denying)) {
    if (CONDITION_RE.test(clause)) continue;
    for (const m of clause.matchAll(NEGATED_ZH_RE)) {
      const said = m[1]!.slice(0, 4);
      // All of what is denied: "did not include patients with severe …" leaves the mild ones open.
      if (!saying.includes(said) || !pairs(m[1]!).every((pair) => saying.includes(pair))) continue;
      const told = numbers(saying);
      if (!numbers(clause.slice(m.index).split(COMMA_RE)[0]!).every((n) => told.includes(n))) continue;
      // 非独占许可: 非 is part of the word, and what stands before it is not its subject.
      if (!m[0].startsWith("非") && !sameSubject(clause.slice(0, m.index), saying)) continue;
      // Stated without the negation too: which of the two is meant is not told by words.
      if (denying.normalize("NFKC").split(said).length > 2) continue;
      return m[0].slice(0, m[0].length - m[1]!.length) + said;
    }
    for (const m of clause.matchAll(NEGATED_EN_RE)) {
      const [verb, ...rest] = words(m[1]!.split(COMMA_RE)[0]!);
      if (!verb || verb.length < 4 || rest.length < 2 || !sameSubject(clause.slice(0, m.index), saying)) continue;
      const theirs = words(saying);
      if (!theirs.includes(verb) || !rest.every((w) => theirs.includes(w))) continue;
      if (words(denying).filter((w) => w === verb).length > 1) continue;
      return m[0].split(/\s+/).slice(0, 4).join(" ");
    }
  }
  return null;
}

/** What the claim says the other way round from the passage, or nothing. */
export function deniedMismatch(claim: string, passage: string): string[] {
  const says = claim.normalize("NFKC");
  const dropped = turnedRound(passage, says);
  if (dropped) return [dropped];
  // The other way: the claim denies it, and nothing in the clause it restates does.
  for (const clause of clauses(passage)) {
    const added = clause.trim() ? turnedRound(says, clause) : null;
    if (added && !NEGATIVE_RE.test(passage.replace(clause, ""))) return [`${added} (negation added)`];
  }
  return [];
}
