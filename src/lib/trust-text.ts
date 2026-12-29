/**
 * The one table of words for what a citation or a record entry turned out to
 * be — the reason behind the level the reader is given (16.0).
 *
 * `trust-level.ts` owns the three answers — verified, check, not found — and
 * works out which one a citation's check or a record's trust lands on. The
 * words under them were four parallel sets, one per reader: the chip's
 * tooltip (`cite.<status>`), the record's line (`record.trust*`), the CSV's
 * "Checked" column (`table.status*`), and the exported brief's reason, which
 * was written out in TypeScript and so was invisible to check-i18n-keys.
 *
 * Same reason, said once. The table is keyed by the internal status and names
 * the i18n key for each of the three readings:
 *
 *   - `short` — one line, for the CSV beside the words it was found from;
 *   - `long`  — the sentence the reader is shown: the chip's tooltip, the
 *               line under a claim in the record;
 *   - `brief` — the reason as the exported brief files it.
 *
 * Since 20.0 there is a fourth reader: the sentence of an answer, whose word
 * (`stateKey` below) the margin column's card shows. It reads the same level
 * and tally keys the chip's headline and the footer already use, so the column
 * cannot say something the rest of the interface does not.
 *
 * A reason with nothing of its own to add to its sentence — "nothing to check
 * against" is the same line in the brief — names no `brief`, and the brief
 * reads `long`. The words themselves stay in `i18n/locales`, so both
 * languages move together, and every one of them is a key the checker sees.
 *
 * `level` is the one thing here `trust-level.ts` already knows; the test
 * beside this file holds the two together, because a reason that says "check
 * the page" while the chip is coloured ✗ is the drift this module exists to
 * stop.
 */
import en from "../i18n/locales/en.json";
import zhCN from "../i18n/locales/zh-CN.json";
import type { Locale } from "../i18n";
import type { CitationStatus } from "./citation-check";
import type { Trust } from "./finding-trust";
import type { TrustLevel } from "./trust-level";
import type { SentenceState } from "./answer-sentences";

/** What a citation's check can end in, plus `pending` while it is still running. */
export type CitationReason = CitationStatus | "pending";

/**
 * Everything the app can say about why: the nine trusts the record works out
 * (`finding-trust.ts`), the nine a citation's check can end in
 * (`citation-check.ts`), and `noMarker` — a sentence of an answer with no
 * marker at all (20.0), whose word is "not checked".
 */
export type TrustReason = Trust | CitationReason | "noMarker";

export interface TrustText {
  /** Which of the three words the reader is shown, once this reason is worked out. */
  level: TrustLevel;
  /** i18n key: the one-line label. Citation statuses only — the record's lines are sentences. */
  short?: string;
  /** i18n key: the reason as the sentence the reader is shown. */
  long: string;
  /** i18n key: the reason as the exported brief files it; `long` when it has none of its own. */
  brief?: string;
}

export const TRUST_TEXT: Record<TrustReason, TrustText> = {
  confirmed: { level: "verified", long: "trust.confirmed.long", brief: "trust.confirmed.brief" },
  located: {
    level: "verified",
    short: "trust.located.short",
    long: "trust.located.long",
    brief: "trust.located.brief",
  },
  unverified: { level: "none", long: "trust.unverified.long" },
  unlocated: { level: "notFound", short: "trust.unlocated.short", long: "trust.unlocated.long" },
  mismatch: {
    level: "check",
    short: "trust.mismatch.short",
    long: "trust.mismatch.long",
    brief: "trust.mismatch.brief",
  },
  unreadable: {
    level: "check",
    short: "trust.unreadable.short",
    long: "trust.unreadable.long",
    brief: "trust.unreadable.brief",
  },
  unconfirmed: {
    level: "check",
    short: "trust.unconfirmed.short",
    long: "trust.unconfirmed.long",
    brief: "trust.unconfirmed.brief",
  },
  stale: { level: "check", long: "trust.stale.long", brief: "trust.stale.brief" },
  retracted: { level: "notFound", long: "trust.retracted.long" },
  unchecked: { level: "none", short: "trust.unchecked.short", long: "trust.unchecked.long" },
  tooShort: { level: "none", short: "trust.tooShort.short", long: "trust.tooShort.long" },
  noMarker: {
    level: "none",
    short: "trust.noMarker.short",
    long: "trust.noMarker.long",
  },
  outOfRange: { level: "notFound", short: "trust.outOfRange.short", long: "trust.outOfRange.long" },
  pending: { level: "none", short: "trust.pending.short", long: "trust.pending.long" },
};

/** The sentence the reader is shown for a reason — the chip's tooltip, the record's line. */
export function longKey(reason: TrustReason, unstated?: readonly string[]): string {
  // Marked by the quick model, or for a party or a "not" (50.0): there is no number to name.
  if (reason === "mismatch" && unstated?.length === 0) return "cite.popover.reconcileReasonFallback";
  return TRUST_TEXT[reason].long;
}

/** A reason in the checks' own shorthand, for the model: "3.8 (of another: 2.1)", "role swap: party a vs party b". */
const SHORTHAND_RE = /^(?:role swap: |from .+, not |(?:upper|lower) bound flipped |struck-out text$)|^(.+?) \([^()]*(?:\([^()]*\)[^()]*)*\)$/;
const FIGURE_RE = /[\d一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟]|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|\w+ty|hundred|thousand|million|billion|half|dozen)\b/i;

/** The claim's own figures and words a check speaks of, without its shorthand (57.0): what the model may be told. */
export function claimedWords(unstated: readonly string[] | undefined): string[] {
  return [...new Set((unstated ?? []).flatMap((r) => (SHORTHAND_RE.test(r) ? (SHORTHAND_RE.exec(r)![1] ?? []) : FIGURE_RE.test(r) ? r : [])))];
}

/**
 * `longKey`'s sentence, filled in (56.0). Only a figure the passage does not have is "not in that passage": the
 * other reasons showed the reader the shorthand the model gets, and said a figure given for something else was
 * nowhere. They say what `reconcileReasonFallback` says, after the claim's own words where the reason has them.
 */
export function longText(
  t: (key: string, vars?: Record<string, string | number>) => string,
  locale: string,
  reason: TrustReason,
  unstated: readonly string[] | undefined,
  vars: Record<string, string | number>,
): string {
  const listed = (words: readonly string[]) => words.join(locale === "zh-CN" ? "、" : ", ");
  const plain = (unstated ?? []).filter((r) => !SHORTHAND_RE.test(r) && FIGURE_RE.test(r));
  if (reason !== "mismatch" || !unstated || plain.length > 0) return t(longKey(reason, unstated), { ...vars, numbers: listed(plain) });
  const own = [...new Set(unstated.flatMap((r) => SHORTHAND_RE.exec(r)?.[1] ?? []))];
  return `${own.length > 0 ? `${listed(own)} — ` : ""}${t(longKey(reason, []))}`;
}

/** The one-line label of a check or a sentence's state, for a chip or a card. */
export function shortKey(reason: TrustReason): string {
  return TRUST_TEXT[reason].short ?? TRUST_TEXT[reason].long;
}

/**
 * The word for a sentence's state (20.0) — the margin column's card, said once.
 *
 * The card shows a *sentence*, so it shows the sentence's own word: the three
 * level words the chip's headline and the CSV's level column use, plus the two
 * "none" words the tally uses — a marker with no quote (`noQuote`), a sentence
 * with no marker at all (`unchecked`) — and `pending` while a check is still
 * running. `tooShort` is the one refinement: a quote under `MIN_QUOTE_CHARS`
 * leaves the sentence in `noQuote`, but "too short" is the precise word the
 * reader is owed, and the one the chip's tooltip and the CSV already carry.
 *
 * A citation's own short label (`shortKey`, "found") names the *check*, not
 * the sentence, and is the CSV's; it must never reach the column.
 */
const SENTENCE_TEXT: Record<SentenceState, string> = {
  verified: "level.verified",
  check: "level.check",
  notFound: "level.notFound",
  noQuote: "trust.unchecked.short",
  unchecked: "trust.noMarker.short",
  pending: "trust.pending.short",
};

/** The word for a sentence's state; `tooShort` when that is why it has no quote. */
export function stateKey(state: SentenceState, reason?: TrustReason): string {
  if (state === "noQuote" && reason === "tooShort") return "trust.tooShort.short";
  return SENTENCE_TEXT[state];
}

/** A trust as the exported brief files it. */
export function briefKey(trust: Exclude<Trust, "retracted">): string {
  return TRUST_TEXT[trust].brief ?? TRUST_TEXT[trust].long;
}

/**
 * The reason lines the brief files each trust under, in the reader's
 * language. `export-brief.ts` runs outside React, so the words are read from
 * the catalogs directly; they carry no placeholders, and so need no filling.
 */
export function briefReasons(locale: Locale): Record<Exclude<Trust, "retracted">, string> {
  return {
    confirmed: said(locale, briefKey("confirmed")),
    located: said(locale, briefKey("located")),
    unverified: said(locale, briefKey("unverified")),
    unlocated: said(locale, briefKey("unlocated")),
    mismatch: said(locale, briefKey("mismatch")),
    unreadable: said(locale, briefKey("unreadable")),
    unconfirmed: said(locale, briefKey("unconfirmed")),
    stale: said(locale, briefKey("stale")),
  };
}

/**
 * What a citation's check found, as a conversation export files it beside the
 * quote (v43.1): the brief's words where the reason has them, else its
 * sentence when that needs no page filled in, else its one-line label. The
 * chat export used to print a quote that was not on the page exactly like one
 * that was.
 */
export function citationExportReason(reason: CitationReason, locale: Locale): string {
  const text = TRUST_TEXT[reason];
  const long = said(locale, text.long);
  const words = text.brief ? said(locale, text.brief) : long.includes("{{") ? said(locale, shortKey(reason)) : long;
  return locale === "en" ? words.charAt(0).toLowerCase() + words.slice(1) : words;
}

const CATALOGS: Record<Locale, unknown> = { en, "zh-CN": zhCN };

/** The words a key holds; the key itself, as `t` does, when a catalog lacks it. */
function said(locale: Locale, key: string): string {
  let words: unknown = CATALOGS[locale];
  for (const part of key.split(".")) {
    words = words && typeof words === "object" ? (words as Record<string, unknown>)[part] : undefined;
  }
  return typeof words === "string" ? words : key;
}
