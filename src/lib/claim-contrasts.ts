/**
 * Claims that say the opposite of their passage in words the other checks do not read (54.0): "in arrears"
 * over "in advance", a warranty counted from delivery over one counted from acceptance, no cap where there
 * is one. Each rule names two things that exclude each other and speaks only where the passage says one and
 * never the other: a mark on a correct sentence costs more than a missed one.
 */
import { everydayOpposite } from "./claim-opposites";
import { prepareText, quantities, type Quantity } from "./figures/read";
import { statedIn } from "./figures/compare";

const CJK = /[一-鿿]/;
const DENIES = /\b(?:not|no|nothing|none|never|nor|neither|without|cannot|rather\s+than|instead\s+of|unlike)\b|n['’]t\b|不|非|无|未|没有|而不是/i;
const CHANGED = /\b(?:previous(?:ly)?|former(?:ly)?|originally|used\s+to|earlier|instead)\b|原来|原先|此前|曾/i;

/** Two readings of one term, each with every way it is written: a claim of the one over a passage of the other. */
const OPPOSITES: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/\bin\s+arrears?\b|后付(?:费|制)|期末支付/i, /\bin\s+advance\b|\bprepaid\b|\bup[\s-]?front\b|预付|先付|提前支付|期初支付/i],
  [/(?<!\bnon[-\s]?)\bexclusive\b(?!\s+of)|(?<!非)(?:独家|排他)/i, /\bnon[-\s]?exclusive\b|非独家|非排他/i],
  [/(?<!ir)\brevocable\b|(?<!不)可撤[销回]/i, /\birrevocabl[ey]\b|不可撤[销回]/i],
  [/\bfixed\b|固定/i, /\bfloating\b|\bvariable\b|浮动/i],
  [/(?<!不)含税|\binclusive\s+of\s+(?:\w+\s+)?(?:tax|VAT)\b|\btax[-\s]inclusive\b/i, /不含税|\bexclusive\s+of\s+(?:\w+\s+)?(?:tax|VAT)\b|\b(?:before|excluding|plus)\s+(?:tax|VAT)\b/i],
  [/\boral(?:ly)?\b|\bverbal(?:ly)?\b|口头/i, /\bwritten\b|\bin\s+writing\b|书面/i],
  [/\bfree\s+of\s+charge\b|\bfor\s+free\b|\bat\s+no\s+(?:extra\s+|additional\s+)?(?:cost|charge)\b|免费|无偿/i, /\bfor\s+a\s+fee\b|\bcharge\s+(?:any|a)\b|\bat\s+(?:its|their|the\s+\w+['’]s)\s+(?:own\s+)?(?:cost|expense)\b|收费|有偿|另行计费/i],
  [/\boptional\b|可选|自愿/i, /\bmandatory\b|\bcompulsory\b|强制|必须|必选/i],
  [/\bjointly\b|连带/i, /\bseverally\s+(?:and|but)\s+not\s+jointly\b|按份/i],
  [/\bwhichever\s+(?:comes|occurs|is)\s+(?:first|earlier|sooner)\b|以(?:先|较早)|孰早/i, /\bwhichever\s+(?:comes|occurs|is)\s+(?:last|later)\b|以较晚|孰晚/i],
  [/\bhigher\s+of\b|\bgreater\s+of\b|孰高/i, /\blower\s+of\b|\blesser\s+of\b|孰低/i],
  [/\bapprov(?:ed|es)\b|(?<!不予|未获|未经|未)批准/i, /\breject(?:ed|s)\b|\bturned\s+down\b|否决|驳回|不予批准/i],
  [/增产/, /减产/],
  [/加息/, /降息/],
];

/** How often: a claim that names one and a passage that names another. */
const OFTEN: readonly RegExp[] = [
  /\bdaily\b|每日|每天|按日/i, /\bweekly\b|每周|按周/i, /\bmonthly\b|每月|按月/i, /\bquarterly\b|每季度?|按季/i,
  /\b(?:semi-?annually|half-?yearly|twice\s+a\s+year)\b|每半年/i, /\b(?:annually|yearly|once\s+a\s+year)\b|每年|按年/i,
];

const UNCAPPED = /\b(?:unlimited|uncapped)\b|\bno\s+(?:upper\s+)?(?:limit|cap|maximum|ceiling)\b|(?:没有|无|不设)(?:任何)?(?:上限|封顶|限额)|不封顶/i;
const CAPPED = /\b(?:not\s+exceed|exceed(?:ing)?|capped\s+at|limited\s+to|no\s+more\s+than|not\s+more\s+than|up\s+to|at\s+most|maximum\s+of)\b|不超过|不得超过|不高于|至多|最多|最高|为限|上限|封顶/i;

/** The Internet standards' words of obligation: SHOULD is not MUST. */
const MUST = /\b(?:must|shall|(?:is|are)\s+(?:required|obliged|forbidden|prohibited)|never|under\s+no\s+circumstances)\b|必须|严禁|禁止|不得|绝不/i;
const ADVISES = /\b(?:SHOULD|RECOMMENDED|OPTIONAL|MAY)\b/;
const REQUIRES = /\b(?:MUST|SHALL|REQUIRED)\b/;

const EVENTS: ReadonlyArray<readonly [string, RegExp]> = [
  ["delivery", /\bdeliver(?:y|ed)\b|\breceipt\s+of\s+(?:the\s+)?goods\b|签收|交付|交货|到货|运抵|收货/i],
  ["acceptance", /\baccept(?:ance|ed)\b|验收/i],
  ["signing", /\bsign(?:ing|ed|ature)\b|\bexecution\b|签订|签署|签字|签约/i],
  ["taking effect", /\beffective\s+date\b|\btak(?:es|ing)\s+effect\b|生效/i],
  ["the end", /\bterminat\w*|\bexpir\w*|终止|届满|期满|解除/i],
  ["the invoice", /\binvoice\w*|发票/i],
  ["notice", /\bnotice\b|\bnotif\w*|通知/i],
  ["purchase", /\bpurchase\w*|购买|购机/i],
  ["installation", /\binstall\w*|安装/i],
  ["completion", /\bcomplet\w*|完工|竣工|完成/i],
];
/** What a period or a transfer is counted from. */
const COUNTED_FROM =
  /(?:自|从|为|于|在(?=[^，。；;,]{2,10}之日起))([^，。；;,自从为于]{1,20}?)(?:之日|之时|当日|时|后)?(?:起|开始|即?转移|算)|\b(?:from|after|upon|on|following|starting\s+(?:on|at|with)|begin(?:s|ning)\s+(?:on|at|with|from)?)\s+((?:the\s+)?(?:date\s+of\s+|day\s+of\s+)?(?:[a-z]+\s+){0,2}[a-z]+)/gi;

const PARTY = /\b(?:part(?:y|ies)|buyer|seller|supplier|vendor|customer|client|contractor|tenant|lessee|landlord|lessor|lender|borrower|employ(?:er|ee)|licens(?:or|ee)|insurer|insured|provider|company|agent|guarantor)s?\b|[甲乙丙]方|双方|[买卖供需]方|(?:出租|承租|发包|承包|委托|受托|出借|借款|许可|被许可|保证|投保|保险)[人方]|用人单位|劳动者|员工|公司|客户|供应商/i;

/** How much a sentence turns on what no rule reads well (59.0): a denial, most of all on one side alone, who does it, and what it is counted from. */
export function hardToTell(claim: string, passage: string): number {
  const denied = Number(DENIES.test(claim)) + Number(DENIES.test(passage));
  return (denied === 1 ? 2 : denied ? 1 : 0) + Number(PARTY.test(claim)) + Number(EVENTS.some(([, re]) => re.test(claim)));
}

const FILLER = new Set("the and for with that this from was were are its has had have not but which their shall must may will can been any all such upon after into under than being also only days day date".split(" "));

/** What a text is about: Latin words by their first letters, Chinese by pairs. */
function terms(text: string): Set<string> {
  const out = new Set<string>();
  for (const [w] of text.toLowerCase().matchAll(/[a-z][a-z'-]{2,}/g)) if (!FILLER.has(w)) out.add(w.slice(0, 5));
  for (const [run] of text.matchAll(/[一-鿿]+/g)) for (let i = 0; i + 2 <= run.length; i += 1) out.add(run.slice(i, i + 2));
  return out;
}
const shared = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].filter((t) => b.has(t)).length;
const clauses = (text: string) => text.split(/[。；;!?！？\n]|\.(?=\s|$)/).filter((c) => c.trim());

/** The clause that says most of what `about` does, or null when two tie or none does. */
function clauseAbout(about: ReadonlySet<string>, list: readonly string[], least = 2): string | null {
  const scored = list.map((c) => ({ c, n: shared(about, terms(c)) })).sort((a, b) => b.n - a.n);
  return scored[0] && scored[0].n >= least && scored[0].n > (scored[1]?.n ?? 0) ? scored[0].c : null;
}

function opposite(claim: string, passage: string): string | null {
  const says = (re: RegExp, text: string) => re.exec(text)?.[0];
  for (const [a, b] of OPPOSITES) {
    // The price with its tax, of one given without: another sum, which the figures' check reads (59.0).
    if (a.source.includes("含税") && quantities(passage).some((q) => q.kind === "%") && quantities(claim).some((q) => q.kind === "" && !statedIn(q, quantities(passage)))) continue;
    for (const [mine, theirs] of [[a, b], [b, a]] as const) {
      const said = says(mine, claim);
      const stated = says(theirs, passage);
      if (said && stated && !says(theirs, claim) && !says(mine, passage)) return `${said} (${stated})`;
    }
  }
  const mine = OFTEN.filter((re) => re.test(claim));
  const theirs = OFTEN.filter((re) => re.test(passage));
  return mine.length === 1 && theirs.length === 1 && mine[0] !== theirs[0] ? `${says(mine[0]!, claim)} (${says(theirs[0]!, passage)})` : null;
}

function uncapped(claim: string, passage: string): string | null {
  const m = UNCAPPED.exec(claim);
  if (!m || UNCAPPED.test(passage)) return null;
  const about = terms(claim.replace(m[0], " "));
  return clauses(passage).some((c) => CAPPED.test(c) && shared(about, terms(c)) >= 2) ? m[0] : null;
}

function firmer(claim: string, passage: string): string | null {
  const m = MUST.exec(claim);
  if (!m || CJK.test(claim) || /\bshould\b|recommend/i.test(claim)) return null;
  const clause = clauseAbout(terms(claim), clauses(passage));
  return clause && ADVISES.test(clause) && !REQUIRES.test(clause) ? `${m[0]} (${ADVISES.exec(clause)![0]})` : null;
}

function eventsIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(COUNTED_FROM)) for (const [name, re] of EVENTS) if (re.test(m[1] ?? m[2] ?? "")) out.add(name);
  return out;
}

/** The same in another language (56.0): the period is known by its length, and the claim's event is nowhere in the passage. */
function startAcross(claim: string, passage: string, event: string): string | null {
  if (EVENTS.find(([name]) => name === event)![1].test(passage)) return null;
  const said = quantities(claim).filter((q) => q.dimension === "month" || q.dimension === "time" || q.dimension === "workday");
  const theirs = clauses(passage).filter((c) => said.some((q) => statedIn(q, quantities(c))));
  const events = theirs.length === 1 ? [...eventsIn(theirs[0]!)] : [];
  // Signed and in effect are taken for one another.
  if (events.length === 1 && /signing|effect/.test(event) && /signing|effect/.test(events[0]!)) return null;
  return events.length === 1 ? `from ${event}, not ${events[0]!}` : null;
}

/** The same period or transfer, counted from another event. */
function otherStart(claim: string, passage: string): string | null {
  const mine = eventsIn(claim);
  if (mine.size !== 1) return null;
  if (CJK.test(claim) !== CJK.test(passage)) return startAcross(claim, passage, [...mine][0]!);
  const about = terms(claim.replace(COUNTED_FROM, " "));
  const dated = clauses(passage).filter((c) => eventsIn(c).size > 0);
  const clause = dated.length === 1 ? (shared(about, terms(dated[0]!)) >= 2 ? dated[0]! : null) : clauseAbout(about, dated);
  if (!clause) return null;
  const event = [...mine][0]!;
  // The event anywhere in that clause may be what the claim goes by.
  if (EVENTS.find(([name]) => name === event)![1].test(clause.replace(/[（(][^）)]*[）)]/g, ""))) return null;
  return `from ${event}, not ${[...eventsIn(clause)].join(", ")}`;
}

/** Named as left out where the passage lists it as included. */
function leftOut(claim: string, passage: string): string | null {
  const m =
    /([一-鿿]{2,10}?)(?:并)?不(?:在|属于)[^，。；]{0,12}(?:范围|之内|之列|内)/.exec(claim) ??
    /(?:不包括|不包含|不含)([一-鿿]{2,8})/.exec(claim) ??
    /\b([a-z]{4,})\s+(?:is|are)\s+(?:not\s+(?:covered|included)|excluded)\b/i.exec(claim);
  if (!m) return null;
  // 球管等核心部件: the part it begins with.
  const thing = m[1]!.toLowerCase().replace(/(?<=[一-鿿]{2})等[一-鿿]*$/, "");
  const inside = new RegExp(`(?<!不)(?:包括|包含|涵盖|\\binclud(?:es?|ing)\\b|\\bcovers?\\b)(?:(?!除外|不包括|不含|\\bexcept|\\bexclud|\\bnot\\b)[^。；;.]){0,80}?${thing}(?![^。；;.]{0,20}除外)`, "i");
  const outside = new RegExp(`(?:不包括|不包含|不含|除|\\bexcept\\b|\\bexclud\\w*|\\bnot\\s+(?:cover|include))[^。；;.]{0,80}?${thing}`, "i");
  return inside.test(passage) && !outside.test(passage) ? m[0] : null;
}

/** Not the doer though it stands before the deed: whom it is done to, or for, or with. */
const TO_WHOM = /(?:向|对|给|为|与|从|经|通知|未经)$|\b(?:to|for|with|from|of|by|against|notify|between)\s+(?:the\s+)?$/i;
const JOINED = /(?:\b(?:and|or)\s+(?:the\s+)?|[和与及或、])$/i;
const MODALS_ZH = /^\s*(?:应当|应|须|必须|可以|可|有权|不得|负责|自行|单方|统一|在[^，。；]{1,16}?[内后前时])*/;
const MODALS_EN = /^(?:\s+(?:shall|must|may|will|can|not|(?:has|have)\s+(?:\d+\s+\w+\s+)?to|is|are|be|the|an?|entitled|required|allowed|responsible|to|also|immediately|promptly)\b)*\s*/i;

/** English: is what the verb ending at `end` is done to spoken of in `other` too? "includes delivery" says nothing of taxes. */
function sameObject(text: string, end: number, other: string): boolean {
  const after = /^\w*((?:\s+[\w'’-]+){0,5})/.exec(text.slice(end))![1]!;
  const object = terms(after);
  return object.size === 0 || shared(object, terms(other)) >= object.size / 2;
}

/** The two sides a duty can be on, by every name a contract or a rule gives them. */
const SIDES: ReadonlyArray<readonly [string, string]> = [
  ["buyer|purchaser|customer|client", "seller|supplier|vendor|provider"],
  ["disclosing party", "receiving party"],
  ["employee", "employer|company"],
  ["controller", "supervisory authority|processor"],
  ["processor", "supervisory authority"],
  ["borrower|issuer", "lender|bank"],
  ["insured|policyholder", "insurer"],
  ["投资方", "公司"],
  ["业主", "物业公司"],
  ["投保人|被保险人", "保险公司|保险人"],
  ["劳动者|员工", "用人单位"],
];
/** No duty, or none of it: who has it is then another question. */
const EXCUSED = /无需|无须|不必|没有|不承担|不负|双方|\b(?:neither|either|both|each|no|nor|need\s+not|(?:do|does|is|are)\s+not)\b/i;

/** Done by the other party: 由乙方组织 over 甲方…组织, "the Buyer warrants" over "the Seller warrants". */
function otherAgent(claim: string, passage: string, parties: ReadonlyArray<readonly [string, string]>): string | null {
  if (CJK.test(claim) !== CJK.test(passage) || EXCUSED.test(claim)) return null;
  const bare = (t: string) => t.replace(/[（(][^）)]*[）)]/g, "");
  const [said, there] = [bare(claim), bare(passage)];
  for (const [a, b] of [...parties, ...SIDES]) {
    if (CJK.test(a) !== CJK.test(claim)) continue;
    const party = new RegExp(CJK.test(a) ? `${a}|${b}` : `\\b(?:${a}|${b})\\b(?!['’]s)`, "gi");
    const first = [...said.matchAll(party)].find((m) => !TO_WHOM.test(said.slice(0, m.index).replace(/由$/, "")));
    if (!first) continue;
    const self = first[0].toLowerCase();
    const rest = said
      .slice(first.index + first[0].length)
      .replace(new RegExp(`(?:向|对|给|为|与)(?:${a}|${b})`), "")
      .replace(CJK.test(a) ? MODALS_ZH : MODALS_EN, "");
    const run = CJK.test(a) ? (/^[一-鿿]{2,10}/.exec(rest)?.[0] ?? "") : "";
    const deeds = run
      ? Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2))
      : (/^[a-z]{4,}/i.exec(rest)?.[0] ? [`\\b${/^[a-z]{4,}/i.exec(rest)![0].toLowerCase().replace(/(?:ies|es|s|ed|e)$/, "")}`] : []);
    for (const deed of deeds) {
      const verb = run ? null : new RegExp(deed, "i").exec(said.slice(first.index + first[0].length));
      const verbEnd = verb ? first.index + first[0].length + verb.index + verb[0].length : 0;
      const doers = there.split(/[。；;\n]|\.(?=\s|$)/).flatMap((s) =>
        (verb && !sameObject(said, verbEnd, s) ? [] : [...s.matchAll(new RegExp(deed, "gi"))]).map((at) => {
          // In the passive the one named before it has it done to them.
          if (/(?:被|\bbe(?:en)?\s+)$/.test(s.slice(0, at.index)) || /^\w*\s+by\b/.test(s.slice(at.index))) return self;
          const before = [...s.slice(0, at.index).matchAll(party)];
          const [one, last] = [before.at(-2), before.at(-1)];
          // "The Buyer and the Seller shall": either of them.
          if (one && last && s.slice(one.index + one[0].length, last.index).length < 12 && JOINED.test(s.slice(one.index + one[0].length, last.index))) return self;
          return before.filter((m) => !TO_WHOM.test(s.slice(0, m.index))).at(-1)?.[0].toLowerCase();
        }),
      );
      if (doers.length === 0) continue;
      const side = (name: string) => new RegExp(`^(?:${a})$`, "i").test(name);
      if (doers.every((d) => d !== undefined && side(d) !== side(self))) return `role swap: ${self} vs ${doers[0]!}`;
      break;
    }
  }
  return null;
}

/** Up and down, most and least, first and last: figures have their own check (`directionMismatch`); these have none. */
const WAYS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/上升|增长|提高|提升|上涨|增加|增产|走高|加息/, /下降|降低|下滑|下跌|减少|减产|降至|回落|走低|降息|缩短/],
  [/最高|最大|最多/, /最低|最小|最少/],
  [/高于/, /低于/],
  [/\b(?:largest|highest|greatest|strongest)\b/i, /\b(?:smallest|lowest|weakest)\b/i],
  [/\b(?:rose|rises?|risen|increas\w+|grew|grow\w*|climb\w*|accelerat\w+)\b/i, /\b(?:fell|falls?|fallen|decreas\w+|declin\w+|drop\w*|slow\w*|eas(?:e|ed|ing)|narrow\w*)\b/i],
];

const MORE = /^\s*(?:percent(?:age)?\s+)?(?:points?\s+)?(?:above|more|higher|greater|larger|longer|faster)\b|^[个]?(?:百分点)?(?:以上)?(?:更?高|更?多)/i;
const LESS = /^\s*(?:percent(?:age)?\s+)?(?:points?\s+)?(?:below|fewer|less|lower|smaller|shorter|slower)\b|^[个]?(?:百分点)?(?:更?低|更?少)/i;

/** "18% above" over "18% below": one figure, said the other way each time the passage gives it. */
function otherSide(claim: string, passage: string): string | null {
  if (/\bthan\b|比/i.test(claim) !== /\bthan\b|比/i.test(passage)) return null;
  const way = (text: string, q: Quantity) => (MORE.test(text.slice(q.end)) ? 1 : LESS.test(text.slice(q.end)) ? -1 : 0);
  const [mine, theirs] = [prepareText(claim), prepareText(passage)];
  const there = quantities(passage).filter((q) => q.end !== undefined);
  for (const q of quantities(claim)) {
    const w = q.end === undefined ? 0 : way(mine, q);
    const same = w === 0 ? [] : there.filter((p) => p.text === q.text).map((p) => way(theirs, p));
    if (same.length > 0 && same.every((x) => x === -w)) return `${q.text} (the other way)`;
  }
  return null;
}

/** The other way in the one clause that says nearly all the claim does. */
function otherWay(claim: string, passage: string): string | null {
  if (CJK.test(claim) !== CJK.test(passage) || quantities(claim).some((q) => !/^(?:19|20)\d{2}/.test(q.text))) return null;
  for (const [up, down] of WAYS) {
    const mine = up.test(claim) ? up : down.test(claim) ? down : null;
    if (!mine || (up.test(claim) && down.test(claim))) continue;
    const theirs = mine === up ? down : up;
    const about = terms(claim.replace(new RegExp(mine.source, "gi"), " "));
    // One thing at a time: 拨备覆盖率…上升 beside 不良贷款率…下降.
    // A most and a least in one sentence are of two things.
    const parts = /最|est\b/.test(mine.exec(claim)![0]) ? /[。；;!?！？\n，,]|\.(?=\s|$)/ : /[。；;!?！？\n]|\.(?=\s|$)|,\s+(?:but|while|whereas)\s/;
    const clause = clauseAbout(about, passage.split(parts));
    if (!clause || shared(about, terms(clause)) < about.size * 0.6) continue;
    if (theirs.test(clause) && !mine.test(clause) && !DENIES.test(clause)) return `${mine.exec(claim)![0]} (${theirs.exec(clause)![0]})`;
  }
  return null;
}

/** Bounds and set phrases, whose 不 denies nothing. */
const NO_DENIAL = /不(?:超过|低于|高于|少于|多于|大于|小于|晚于|早于|迟于|同|仅|但|论|管|断|可抗力|良|足|得|能|满|动产|限)|无(?:论|形|菌|线|人)|非(?:常|洲)|未(?:来|成年)|\bnot\s+(?:less|more|later|earlier|only|limited|(?:[a-z]+\s+){0,3}exceed\w*)\b|\bno\s+(?:less|more|later|earlier|fewer)\b/gi;
const CONDITION = /\b(?:only|unless|except|until|without|if|when|than)\b|除|未经|仅|只|如|若|的，/i;

/** What one side denies and the other says outright, in the same words. */
function deniedOrNot(claim: string, passage: string, parties: ReadonlyArray<readonly [string, string]>): string | null {
  if (CJK.test(claim) !== CJK.test(passage) || /\bneed\s+not\b|\bnot\s+(?:required|obliged|bound)\b/i.test(claim)) return null;
  // "The Licensee owns no IP" is what "the Licensor owns all of it" says.
  const named = (t: string, name: string) => new RegExp(CJK.test(name) ? name : `\\b(?:${name})\\b`, "i").test(t);
  if ([...parties, ...SIDES].some(([a, b]) => (named(claim, a) && !named(passage, a) && named(passage, b)) || (named(claim, b) && !named(passage, b) && named(passage, a)))) return null;
  const mask = (t: string) => t.replace(NO_DENIAL, (x) => "·".repeat(x.length));
  const [mine, theirs] = [mask(claim), mask(passage)];
  /** The words `denier` negates; those `sayer` has, and has nowhere negated. */
  const against = (denier: string, sayer: string): string | null => {
    if (CJK.test(denier)) {
      for (const m of denier.matchAll(/(?:没有|不会|无需|不|无|非|未)((?:予)?[一-鿿A-Za-z]{4,})/g)) {
        const said = m[1]!.slice(0, 4);
        const at = [...sayer.matchAll(new RegExp(said, "g"))];
        if (at.length > 0 && at.every((x) => !/[不无非未没禁勿免]/.test(sayer.slice(Math.max(0, x.index - 4), x.index)))) return m[0].slice(0, 8);
      }
      return null;
    }
    for (const m of denier.matchAll(/\b(?:not|never|no)\s+(?:be\s+|yet\s+|the\s+|any\s+|significant(?:ly)?\s+)*([a-z]{4,})|\bnon-?([a-z]{5,})/gi)) {
      const word = (m[1] ?? m[2]!).toLowerCase().slice(0, 6);
      if (!sameObject(denier, m.index + m[0].length, sayer)) continue;
      const at = [...sayer.toLowerCase().matchAll(new RegExp(`\\b${word}`, "g"))];
      if (at.length > 0 && at.every((x) => !/\b(?:no|not|nothing|none|never|nor|neither|without|cannot)\b|n['’]t\b/.test(sayer.toLowerCase().slice(Math.max(0, x.index - 40), x.index)))) return m[0];
    }
    return null;
  };
  const list = clauses(theirs);
  const clause = clauseAbout(terms(mine), list, 2);
  if (!clause || CONDITION.test(clause) || CONDITION.test(mine)) return null;
  const about = terms(mine);
  if (shared(about, terms(clause)) < about.size * 0.5) return null;
  const denied = (t: string) => DENIES.test(t) || /\b(?:prohibit|forbid|forbidden|bar|barred|exclud|prevent|refrain|fail|lack|ban)\w*|禁|免|拒/i.test(t);
  if (denied(clause) && !denied(mine)) return against(clause, mine);
  if (denied(mine) && !denied(clause) && !denied(theirs)) return against(mine, clause);
  return null;
}

const FORBIDS = /\b(?:must\s+not|may\s+not|shall\s+not|cannot|can['’]?t|(?:is|are)\s+not\s+(?:allowed|permitted)\s+to|(?:is|are)\s+(?:prohibited|forbidden)\s+from)\s+([a-z]{3,})|(?:不得|不能|不可以|禁止|无权)([一-鿿]{2})/i;
const HAS_LIMIT = /\b(?:only|if|unless|except|provided|without|until|before|subject\s+to)\b|仅|只|除非|除外|如|若|未经|之前|但/i;

/** Forbidden where the passage permits it outright. */
function forbidsPermitted(claim: string, passage: string): string | null {
  const m = FORBIDS.exec(claim);
  if (!m || HAS_LIMIT.test(claim)) return null;
  const verb = (m[1] ?? m[2]!).toLowerCase().replace(/(?:ing|e)$/, "");
  const permits = m[1]
    ? new RegExp(`\\b(?:free\\s+to|may|can|(?:permitted|allowed|entitled)\\s+to)\\s+(?:\\w+ly\\s+)?${verb}`, "i")
    : new RegExp(`(?:可以|有权|可|允许)(?:自行|随时)?${verb}`);
  const said = clauses(passage).filter((c) => new RegExp(verb, "i").test(c));
  return said.length > 0 && said.every((c) => permits.test(c) && !HAS_LIMIT.test(c) && !DENIES.test(c)) ? m[0] : null;
}

const STARTED = /\b(?:from|prior|previous(?:ly)?|before|earlier|last|than|compared|versus|vs|original(?:ly)?|initial(?:ly)?|start(?:ed|ing)?|baseline|ago|had\s+been|was\s+once|down|up)\b|从|由|自|原|上年|上期|去年|前|此前|初|比|较|同比/i;

/** "from $30.1 million to $27.9 million" in 2023: the first is not what 2023 came to. */
function startAsResult(claim: string, passage: string): string | null {
  if (STARTED.test(claim) || CHANGED.test(claim)) return null;
  const text = prepareText(passage);
  const [mine, all] = [quantities(claim), quantities(passage).filter((q): q is Quantity & { start: number; end: number } => q.start !== undefined && q.end !== undefined)];
  const years = (t: string) => new Set([...t.matchAll(/(?<!\d)(?:19|20)\d{2}(?!\d)/g)].map((m) => m[0]));
  const [said, there] = [years(claim), years(passage)];
  if (said.size !== 1 || there.size !== 1 || !there.has([...said][0]!)) return null;
  for (let i = 0; i + 1 < all.length; i += 1) {
    const [a, b] = [all[i]!, all[i + 1]!];
    if (!/(?:\bfrom|从|由|自)\s*(?:RMB|US\$|人民币)?\s*$/i.test(text.slice(0, a.start)) || !/^\s*(?:to|(?:[一-鿿]{0,4})[至到为])\s*$/i.test(text.slice(a.end, b.start))) continue;
    if (mine.some((q) => statedIn(q, [a])) && !mine.some((q) => statedIn(q, [b])) && !all.some((q, k) => k !== i && statedIn(a, [q]))) return `${a.text} (of before; ${b.text})`;
  }
  return null;
}

/** What `claim` contradicts of `passage`, in words the reader can check; at most one. */
export function contrastMismatch(claim: string, passage: string, parties: ReadonlyArray<readonly [string, string]>): string[] {
  if (passage.includes("|")) return [];
  const [c, p] = [claim.normalize("NFKC"), passage.normalize("NFKC")];
  const found =
    uncapped(c, p) ??
    leftOut(c, p) ??
    firmer(c, p) ??
    forbidsPermitted(c, p) ??
    otherAgent(c, p, parties) ??
    deniedOrNot(c, p, parties) ??
    (DENIES.test(c) || CHANGED.test(c) ? null : (opposite(c, p) ?? otherStart(c, p) ?? otherWay(c, p))) ??
    (DENIES.test(c) ? null : otherSide(c, p)) ??
    startAsResult(c, p) ??
    everydayOpposite(c, p);
  return found ? [found] : [];
}
