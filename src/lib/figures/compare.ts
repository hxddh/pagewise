/**
 * Whether a claim's figures stand against the passage it cites (v48).
 *
 * A figure is stated (the passage has it, in any spelling, unit or rounding),
 * derived (one step of arithmetic the claim announces), or neither — and only
 * then is it reported. Where the two are written so that nothing here can line
 * them up, nothing is said: a mark on a correct sentence costs more than a
 * missed one, since a reader who meets it stops believing the rest. The sets
 * that hold this to numbers are `eval/claims/`.
 */
import { annualised, dateWorksOut, ownExample } from "./dates";
import { changeMisworked, paidFor, statedAsDerived, workable } from "./derive";
import { CURRENCY_DIMS, HEDGE_RE, LOSS_RE, currenciesNamed, type Dimension } from "./lexicon";
import { movementOf, profitOrLoss, statementAround } from "./movement";
import { prepareText, quantities, type Quantity } from "./read";

/** Equal but for what arithmetic adds. By their own size (56.0): 0.1 ns and 1 ns are both next to nothing in seconds. */
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1e-6, Math.abs(a), Math.abs(b));

/** A bare four-digit calendar year as written (`2024`), not `2,024` nor `2024.0`. */
export const isBareYear = (c: Quantity) =>
  c.kind === "" && c.value >= 1900 && c.value <= 2100 && /^(?:FY\s*)?\d{4}$/i.test(c.text.trim());
const isWhen = (q: Quantity) => q.dimension === "date" || q.dimension === "clock" || q.dimension === "quarter" || isBareYear(q);
const isMoney = (q: Quantity) => CURRENCY_DIMS.has(q.dimension);

/** Points and percent: 200 bps is 2 percentage points; "rose 2%" is neither; a level of 150 bps is 1.5%. */
function samePercent(q: Quantity, c: Quantity): boolean {
  if (!same(q.value, c.value)) return false;
  if (Boolean(q.points) === Boolean(c.points)) return true;
  const p = q.points ? q : c;
  return p.points === "bp" && !p.change;
}

/** The size of a °F figure in °C when the other side is in °C: a change has no offset. */
const sameTemperature = (q: Quantity, c: Quantity) =>
  q.fahrenheit && c.fahrenheit ? same(q.value, c.value) : same(q.base, c.base);

export function statedIn(q: Quantity, context: readonly Quantity[]): boolean {
  return context.some((c) => {
    if (c.kind !== q.kind || (q.per && c.per && q.per !== c.per)) return false;
    if (q.kind !== "") return samePercent(q, c);
    if ((q.dimension === "date") !== (c.dimension === "date")) return false;
    const readings = (x: Quantity) => (x.alt === undefined ? [x.base] : [x.base, x.alt]);
    const sameBase = readings(q).some((a) => readings(c).some((b) => same(a, b)));
    if (q.dimension !== null && c.dimension !== null) {
      return q.dimension === c.dimension && (q.dimension === "temp" ? sameTemperature(q, c) : sameBase);
    }
    if (q.dimension !== null) {
      // A bare passage figure is the same number in an unwritten unit — never a
      // year, never a count, never through the claim's unit conversion. A
      // currency's scale words are scales of one unit: `5万元` is a bare `50,000`.
      if (isBareYear(c)) return isBareYear(q) && same(c.value, q.value);
      if (c.counted) return false;
      return same(c.value, q.value) || (isMoney(q) && sameBase);
    }
    // "96 million shares" is not "$96 million".
    if (q.counted && isMoney(c)) return false;
    return same(c.value, q.value) || (c.dimension !== "time" && c.dimension !== "month" && sameBase);
  });
}

/** The digits a figure is written in: how many decimals, how many that count, and its size without a scale. */
function precision(q: Quantity): { step: number; significant: number } | null {
  // "just over eight years" is as exact as "8".
  const digits = /\d[\d,]*(?:\.\d+)?/.exec(q.text)?.[0].replace(/,/g, "") ?? String(Math.abs(q.value));
  if (!digits || Number(digits) === 0) return null;
  const decimals = digits.split(".")[1]?.length ?? 0;
  const zeros = decimals > 0 ? 0 : /0*$/.exec(digits)![0].length;
  return {
    step: (Math.abs(q.base) / Number(digits)) * 10 ** (zeros - decimals),
    significant: digits.replace(/^[0.]+/, "").replace(".", "").length - zeros,
  };
}

/** A figure the claim rounded: to three digits or more, or to fewer where it says "about". */
function roundsTo(q: Quantity, claimText: string, context: readonly Quantity[]): boolean {
  const p = isWhen(q) ? null : precision(q);
  if (!p) return false;
  const { head, tail } = statementAround(claimText, q);
  // "more than 41,000" of 41,560: the digits written, and no more than one step under.
  const under = /(?:more\s+than|(?:just\s+)?over|above|超过|逾|超|多于)\s*(?:[$€£¥]\s*)?$/i.test(head) || /^\s*(?:多|余)/.test(tail);
  const over = /(?:less\s+than|under|below|nearly|almost|不足|不到|近|将近)\s*(?:[$€£¥]\s*)?$/i.test(head);
  const hedged = under || over || HEDGE_RE.test(head.slice(-24)) || HEDGE_RE.test(tail.slice(0, 16));
  if (!hedged && (p.significant < 3 || q.counted)) return false;
  return context.some((c) => {
    if (c.kind !== q.kind || Boolean(c.points) !== Boolean(q.points) || (q.per && c.per && q.per !== c.per) || isWhen(c)) return false;
    // "about three months" of 90 days.
    const days = c.dimension === "time" && q.dimension === "month";
    const bare = q.dimension === null && (c.dimension === "time" || c.dimension === "month");
    const [a, b] = days ? [c.base / 86_400 / 30.4, q.base] : [bare ? c.value : c.base, q.base];
    if (!days && !(c.dimension === q.dimension || c.dimension === null || q.dimension === null)) return false;
    const off = Math.abs(a - b);
    if (over && a <= b) return b - a <= 0.1 * Math.abs(a);
    if (under) return a >= b && off < p.step * 1.000001 && off <= 0.1 * Math.abs(a);
    // "About 7%" of 7.4%, "about two years" of 26 months: the nearest in the digits written, a tenth off at most (56.0).
    return off <= (hedged ? Math.max(p.step / 2, 0.02 * Math.abs(b)) : p.step / 2) * 1.000001 && off <= (hedged ? 0.1 : 0.05) * Math.abs(a);
  });
}

/** An explicit plus, also after a currency (`USD +3.2`): the claim's own sign, which excuses nothing. */
const signedPositive = (q: Quantity) => /^[^\d]*\+/.test(q.text.normalize("NFKC"));

/**
 * A loss or a fall written as statements write it, `($1,200,000)` or `−5.2%`,
 * and as sentences do: "Operating loss was $1.2 million", "declined 5.2%".
 * Not a level reached: "fell to 5%" is not −5%.
 */
export function statedAsLoss(q: Quantity, claim: string, context: readonly Quantity[]): boolean {
  if (q.value <= 0 || signedPositive(q)) return false;
  const text = prepareText(claim);
  const move = movementOf(text, q);
  const { head, tail } = statementAround(text, q);
  if (move.role === "to" ? !LOSS_RE.test(head) : move.dir >= 0 && !LOSS_RE.test(head + tail)) return false;
  return statedIn({ ...q, value: -q.value, base: -q.base }, context);
}

/** `(in $ millions)`, `单位：万元`: what a bare cell of the table is worth. */
const BANNER_RE =
  /\bin\s+(?:(\$|US\$|USD|€|EUR|£|GBP|¥|RMB|CNY)\s+)?(thousands|millions|billions)\b|(\$|US\$|USD|€|EUR|£|GBP|¥|RMB|CNY)\s+in\s+(thousands|millions|billions)\b|单位\s*[：:]\s*(?:人民币\s*)?(千元|百万元|万元|亿元|元)|[（(]\s*(?:人民币|US\$|[$€£¥]|USD|EUR|GBP|RMB|CNY)?\s*(千元|百万元|万元|亿元|[万亿](?=[一-鿿])|thousands?|millions?|billions?|mn?|bn)[^)）|]{0,6}\s*[）)]/gi;
const BANNER_SCALE: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9, m: 1e6, mn: 1e6, bn: 1e9, thousands: 1e3, millions: 1e6, billions: 1e9, 千元: 1e3, 百万元: 1e6, 万元: 1e4, 亿元: 1e8, 元: 1, 万: 1e4, 亿: 1e8 };
const BANNER_EXCEPT_RE = /\bexcept\s+[^)\n;]*/gi;
const PER_SHARE_RE = /\b(?:per\s+share|eps)\b|每股/i;

/** The passage's bare cells, read again through the scale its banner declares. Per-share rows keep their own. */
function bannerFigures(context: string, ctx: readonly Quantity[]): Quantity[] {
  const banners = [...context.matchAll(BANNER_RE)].map((m) => ({
    scale: BANNER_SCALE[(m[2] ?? m[4] ?? m[5] ?? m[6])!.toLowerCase()]!,
    dimension: m[5] || /元/.test(m[6] ?? "") ? ("yuan" as Dimension) : ([...currenciesNamed(m[1] ?? m[3] ?? "")][0] as Dimension | undefined) ?? null,
  }));
  // A column headed `Rate (%)` holds percentages.
  const percent = /[（(]\s*[%％]\s*[）)]/.test(context);
  if (banners.length === 0 && !percent) return [];
  const rows = context.normalize("NFKC").replace(BANNER_EXCEPT_RE, (m) => " ".repeat(m.length));
  const bare = ctx.filter((q) => q.kind === "" && q.dimension === null && q.start !== undefined).sort((a, b) => a.start! - b.start!);
  /** A year-like cell is an amount when a figure that is no year sits beside it in its row; a run of years is a header. */
  const isAmount = (q: Quantity, k: number) =>
    !isBareYear(q) ||
    [bare[k - 1], bare[k + 1]].some((n) => {
      if (!n || isBareYear(n)) return false;
      const [a, b] = n.start! < q.start! ? [n, q] : [q, n];
      return /^[ \t|]*$/.test(rows.slice(a.end, b.start)) && !/[\n\r]/.test(rows.slice(a.start, b.end).trimEnd());
    });
  let lineStart = -1;
  let lineEnd = -1;
  let perShare = false;
  return bare.flatMap((q, k) => {
    if (q.start! >= lineEnd) {
      // The row, found once for all its cells: from the last break or sentence end to the next.
      lineStart = Math.max(rows.lastIndexOf("\n", q.start!), rows.lastIndexOf(";", q.start!), rows.lastIndexOf(". ", q.start!)) + 1;
      const next = /[\n;]|\.\s/.exec(rows.slice(q.end));
      lineEnd = next ? q.end! + next.index : rows.length;
      perShare = PER_SHARE_RE.test(rows.slice(lineStart, lineEnd));
    }
    if (perShare || !isAmount(q, k)) return [];
    const cells: Quantity[] = percent ? [{ ...q, kind: "%", base: q.value }] : [];
    return cells.concat(banners.map((b) => ({ ...q, value: q.value * b.scale, base: q.value * b.scale, dimension: b.dimension })));
  });
}

/** A two-digit fiscal year written out: `FY24` → `FY2024`, so every check reads it as the year it is. */
export function withFullFiscalYears(text: string): string {
  return text.replace(/\b(FY\s*)['’]?(\d{2})\b(?![-–/.]\d)/gi, (_, fy: string, yy: string) => `${fy}${Number(yy) < 70 ? "20" : "19"}${yy}`);
}

/** The second day of `2025年10月15日至10月24日`, with the year it shares; "once" as the count it is. */
function impliedDates(text: string): string {
  const days = [...text.matchAll(/(\d{4}\s*年)\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*(?:至|到|[-–—~])\s*(\d{1,2}\s*月\s*\d{1,2}\s*日)/g)].map((m) => m[1]! + m[2]!);
  if (/\bonce\b/i.test(text)) days.push("1次");
  if (/\btwice\b/i.test(text)) days.push("2次");
  // 上年, "a year earlier": the year before the one the passage is about.
  if (/上年|去年|同比|\b(?:prior|previous|last)[\s-]+(?:fiscal\s+)?year|year\s+(?:earlier|ago|before)|year[- ]over[- ]year/i.test(text)) {
    const years = [...text.matchAll(/(?<![\d.,])((?:19|20)\d{2})(?![\d,]|\.\d)/g)].map((m) => Number(m[1]));
    if (years.length > 0) days.push(`${Math.max(...years) - 1}年 ${Math.max(...years) - 1}`);
  }
  return days.length > 0 ? `\n${days.join("\n")}` : "";
}

/**
 * The passage figures a bare figure can stand for: when its own statement
 * names a currency ("10 million pesos"), not an amount in another one. "$5
 * million and 10 million units" names dollars for the first figure only.
 */
function inNamedCurrency(q: Quantity, claimText: string, claimQs: readonly Quantity[], ctx: readonly Quantity[]): readonly Quantity[] {
  if (q.kind !== "" || q.dimension !== null || q.counted || isBareYear(q) || q.start === undefined) return ctx;
  const { head, tail } = statementAround(claimText, q);
  const from = q.start - head.length;
  if (claimQs.some((o) => o !== q && isMoney(o) && o.start! >= from && o.start! < q.end! + tail.length)) return ctx;
  const named = currenciesNamed(`${head} ${q.text} ${tail}`);
  return named.size === 0 ? ctx : ctx.filter((c) => !isMoney(c) || named.has(c.dimension as Dimension & string));
}

const SUPPOSED_CASE_RE = /(?:如果|假如|假设|若|例如|比如|\b(?:if|suppose|say|for\s+example|e\.g\.|assuming|for\s+instance))[^，,。；;]*$/i;

/**
 * Words that say a sentence works its figure out. One step is tried
 * (`workable`); a second ("over five years that comes to…") is not, and a
 * calculation nothing here can redo is no evidence that it is wrong.
 */
const CALCULATES_RE =
  /\b(?:total(?:s|led|ling|ing)?|combined|together|altogether|in\s+all|sum|works?\s+out|comes?\s+to|came\s+to|adds?\s+up|means\s+(?:about|that)|implie[sd]|equivalent|equals?|would|averag(?:e|es|ed|ing)|annuali[sz]e[sd]?|(?:more|fewer|less|higher|lower|longer|shorter|larger|smaller)\s+than|difference|gap|times\s+(?:as|the)|fold|on\s+top\s+of|over\s+the\s+(?:full\s+)?(?:term|year|period))\b|合计|总计|共计|总共|一共|总额|总量|相当于|折合|推算|倒推|推知|算下来|下来|平均|相差|差额|高出|多出|累计|倍|中间值|中点|即(?:大约|约)|比[^，。；]*?[多少高低快慢长短大小重轻]|[多少高低]\d|少收|多收|\b(?:midpoint|span)\b|^\s*(?:如果|假如|若|if\b)/i;
/** Whether the claim works something out. A word the passage has too is a name, not a sum: "8% of the total price" of its "5% of the total price". */
const calculates = (text: string, passage: string) => {
  const said = passage.toLowerCase();
  return [...text.matchAll(new RegExp(CALCULATES_RE, "gi"))].some((m) => !said.includes(m[0].trim().toLowerCase()));
};
const digitsOf = (q: Quantity) => (/\d[\d,]*(?:\.\d+)?/.exec(q.text)?.[0] ?? String(Math.abs(q.value))).replace(/,/g, "").replace(/^0\.0*|\./g, "").replace(/0+$/, "");
/** The same digits in another unit or scale: "$4.2 million" of $4.2 billion is a slip, not a sum. */
const sameDigits = (q: Quantity, ctx: readonly Quantity[]) => {
  const mine = digitsOf(q);
  return mine.length > 1 && ctx.some((c) => !isWhen(c) && digitsOf(c) === mine);
};
/** `214 koz` as "214,000 ounces", `5,000 mAh` as "5 Ah": a metric prefix on a unit this file has no size for. */
const prefixed = (q: Quantity, ctx: readonly Quantity[], text: string) =>
  ctx.some((c) => c.dimension === null && c.end !== undefined && [1e3, 1e-3, 1e6, 1e-6].some((f) => same(c.value * f, q.value)) && /^(?:[-–]\d[\d,.]*)?\s*[kmMGTµ][A-Za-z]{1,4}\b/.test(text.slice(c.end)));
/** A passage figure the claim's could be a wrong copy of: of the same kind and unit, or in the same digits. */
const hasRival = (q: Quantity, ctx: readonly Quantity[]) =>
  sameDigits(q, ctx) ||
  // "30 calendar days" of 30 business days: the number is the passage's, the unit is not.
  ctx.some((c) => q.dimension !== null && c.dimension !== null && c.dimension !== q.dimension && !isWhen(q) && !isWhen(c) && same(c.value, q.value)) ||
  ctx.some((c) => (isWhen(q) || isWhen(c) ? isWhen(q) && isWhen(c) && q.dimension === c.dimension : c.kind === q.kind && (c.dimension === q.dimension || (isMoney(c) && isMoney(q)) || (q.kind === "" && c.dimension === null && !c.counted))));

export interface FigureVerdict {
  /** Nothing in the passage states or yields these, or it states the opposite of a profit or a loss. */
  contradicted: Quantity[];
  /** Not stated, but one step from what is: which step, the claim does not say. Never flagged, never called stated. */
  unsettled: Quantity[];
}

/** Each figure of `claim` that `context` does not state, held against it or left open. */
export function judgeFigures(claim: string, context: string): FigureVerdict {
  const verdict: FigureVerdict = { contradicted: [], unsettled: [] };
  const missing = unstatedQuantities(claim, context);
  if (missing.length === 0) return verdict;
  const full = withFullFiscalYears(context);
  const text = prepareText(withFullFiscalYears(claim));
  const read = quantities(full, { implicit: true });
  const ctx = [...read, ...bannerFigures(full, read)];
  const claimQs = quantities(withFullFiscalYears(claim));
  for (const q of missing) {
    const open = ownExample(q, claimQs, text, read, prepareText(full)) === "open" || annualised(q, claimQs, text, read, prepareText(full)) === "open" || (!ctx.some((c) => statedIn(q, [c])) && ((!hasRival(q, ctx) && !changeMisworked(q, text, read, prepareText(full))) || prefixed(q, ctx, full) || paidFor(q, claimQs, read, prepareText(full)) || workable(q, text, ctx, prepareText(full)) || (calculates(text, full) && !sameDigits(q, ctx))));
    (open ? verdict.unsettled : verdict.contradicted).push(q);
  }
  return verdict;
}

/** The figures of `claim` that `context` neither states nor yields, or states as the opposite of a profit or a loss. */
export function unstatedQuantities(rawClaim: string, rawContext: string): Quantity[] {
  const claim = withFullFiscalYears(rawClaim);
  const context = withFullFiscalYears(rawContext) + impliedDates(rawContext);
  const claimText = prepareText(claim);
  const contextText = prepareText(context);
  const read = quantities(context, { implicit: true });
  const ctx = [...read, ...bannerFigures(context, read)];
  const claimQs = quantities(claim);
  return claimQs.filter((q) => {
    // 第二人民医院, 第二次: no amount, and wrong only beside another of the same.
    if (q.nth && !ctx.some((c) => c.nth === q.nth)) return false;
    // 一次, 一种: an article, not a figure.
    if (q.text === "一" && q.dimension === null) return false;
    // 三项费用, 两款车型: counting what the passage lists.
    if (/^[一二两三四五六七八九十]$/.test(q.text) && /^(?:项|款|条|种|类)/.test(claimText.slice(q.end))) return false;
    // `X200`, `GPT-4`: part of a name the passage has.
    const name = /[A-Za-z][A-Za-z-]*$/.exec(claimText.slice(0, q.start))?.[0];
    if (name && q.kind === "" && contextText.includes(name + claimText.slice(q.start, q.end).trim())) return false;
    // "If delivery is 20 days late": a case the claim supposes.
    if (SUPPOSED_CASE_RE.test(claimText.slice(0, q.start)) && !statedIn(q, ctx) && /^[^，,。]*[，,]/.test(claimText.slice(q.end))) return false;
    // `一年需要支付` is "in a year"; `租期为一年` is a figure.
    if (/^[一二两三四五六七八九十]$/.test(q.text) && q.dimension === "month" && /^\s*年(?:间|来|里|中|内持续)/.test(claimText.slice(q.end))) return false;
    if (q.text === "一" && (q.dimension === "month" || q.dimension === "time") && !/(?:为|是|期|限|内|满|有效|共|约|[过少多]于?)\s*$/.test(claimText.slice(0, q.start))) return false;
    const own = inNamedCurrency(q, claimText, claimQs, ctx);
    const stated = own.filter((c) => statedIn(q, [c]));
    if (stated.length === 0) {
      // `placebo (6.9%)`: brackets around a figure in a sentence, not an accounting negative.
      if (q.value < 0 && /^\(/.test(q.text) && /[A-Za-z一-鿿]\s*$/.test(claimText.slice(0, q.start)) && statedIn({ ...q, value: -q.value, base: -q.base }, own)) return false;
      return (
        !statedAsLoss(q, claim, own) &&
        !roundsTo(q, claimText, own) &&
        !statedAsDerived(q, claimText, own, contextText) &&
        !dateWorksOut(q, claimText, claimQs, read, contextText) &&
        annualised(q, claimQs, claimText, read, contextText) !== "stated" &&
        ownExample(q, claimQs, claimText, read, contextText) !== "stated"
      );
    }
    // "Net loss was $5 million" over "Net income was $5 million": held only when every place that states it says the opposite.
    const mine = isMoney(q) && q.value > 0 && !signedPositive(q) ? profitOrLoss(claimText, q) : 0;
    return mine !== 0 && stated.every((c) => c.value > 0 && profitOrLoss(contextText, c) === -mine);
  });
}

/**
 * A figure both sides state, said to have gone opposite ways: "increased by
 * 10%" over "decreased by 10%", "raised to 16%" over "reduced to 16%". A
 * change is held only against a change and a level reached only against a
 * level reached — growth that "fell to 8%" is still growth of 8% — and only
 * when every place the passage states the figure reads the other way.
 */
export function directionMismatch(claim: string, context: string): string[] {
  const claimText = prepareText(claim);
  const ctxText = prepareText(context);
  const ctx = quantities(context, { implicit: true }).filter((c) => c.start !== undefined);
  const read = (text: string, q: Quantity) => {
    const m = movementOf(text, q);
    // "+12%" in a table is a rise; "+10°C" is a reading.
    const signed = m.dir === 0 && m.role !== "to" && m.role !== "from" && q.value > 0 && q.kind === "%" && signedPositive(q);
    const { head, tail } = statementAround(text, q);
    return { ...(signed ? { role: "change", dir: 1, word: "+" } : m), loss: LOSS_RE.test(head + tail) };
  };
  const claimQs = quantities(claim);
  const roles = claimQs.map((q) => (q.start === undefined || isWhen(q) ? null : movementOf(claimText, q).role));
  const left = claimQs[roles.indexOf("from")];
  const reached = claimQs[roles.indexOf("to")];
  if (left && reached && roles.filter((r) => r === "from").length === 1 && roles.filter((r) => r === "to").length === 1) {
    // "from 59.5% up to 70%" of 70% diluted to 59.5%: the two ends changed places.
    const at = (q: Quantity) => ctx.filter((c) => statedIn(q, [c])).map((c) => movementOf(ctxText, c).role);
    const [a, b] = [at(left), at(reached)];
    if (a.length > 0 && b.length > 0 && a.every((r) => r === "to") && b.every((r) => r === "from")) return [`${left.text} (reached, not left)`];
  }
  return claimQs.flatMap((q) => {
    if (q.start === undefined || q.value <= 0 || isWhen(q)) return [];
    const mine = read(claimText, q);
    if (mine.dir === 0) return [];
    const theirs = ctx.filter((c) => c.value > 0 && statedIn(q, [c])).map((c) => read(ctxText, c));
    // A loss that shrank and a result that rose are the same news.
    const opposite = theirs.length > 0 && theirs.every((t) => t.role === mine.role && t.dir === -mine.dir && t.loss === mine.loss);
    return opposite ? [`${q.text} (${theirs[0]!.word}, not ${mine.word})`] : [];
  });
}
