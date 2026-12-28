import { describe, expect, it } from "vitest";
import type { CitationStatus } from "./citation-check";
import type { Trust } from "./finding-trust";
import type { SentenceState } from "./answer-sentences";
import { TRUST_TEXT, briefReasons, longKey, longText, stateKey } from "./trust-text";
import { citationLevel, recordLevel } from "./trust-level";

/** Every trust the record works out, in `finding-trust.ts`'s order. */
const TRUSTS: readonly Trust[] = [
  "confirmed",
  "located",
  "unverified",
  "unlocated",
  "mismatch",
  "unreadable",
  "unconfirmed",
  "stale",
  "retracted",
];

/** Every state a citation's check can end in, plus `pending`. */
const STATUSES: readonly (CitationStatus | "pending")[] = [
  "located",
  "unlocated",
  "unreadable",
  "unconfirmed",
  "mismatch",
  "unchecked",
  "tooShort",
  "outOfRange",
  "pending",
];

/** The reason a sentence with no marker reads (20.0). */
const NO_MARKER = "noMarker" as const;

/** Every state a sentence can settle in, plus the transient `pending` (20.0). */
const STATES: readonly SentenceState[] = [
  "verified",
  "check",
  "notFound",
  "noQuote",
  "unchecked",
  "pending",
];

/**
 * The words and the levels must stay one answer.
 *
 * The chip is coloured by `trust-level.ts` and says its reason from
 * `trust-text.ts`; a table that reads "not found" for something trust-level
 * calls a check is the drift the table exists to stop, and nothing else would
 * notice it.
 */
describe("the trust table", () => {
  it("gives every reason the level trust-level.ts gives it", () => {
    for (const trust of TRUSTS) {
      expect(TRUST_TEXT[trust].level, trust).toBe(recordLevel(trust));
    }
    for (const status of STATUSES) {
      expect(TRUST_TEXT[status].level, status).toBe(citationLevel(status));
    }
    expect(TRUST_TEXT[NO_MARKER].level).toBe("none");
  });

  it("reads every reason in both catalogs, not as the key it asked for", () => {
    for (const locale of ["en", "zh-CN"] as const) {
      for (const [trust, said] of Object.entries(briefReasons(locale))) {
        expect(said.trim().length, `${locale} ${trust}`).toBeGreaterThan(0);
        expect(said, `${locale} ${trust}: a key that did not resolve`).not.toMatch(/^trust\./);
      }
    }
  });

  it("has a sentence for every trust and a one-line label for every status", () => {
    for (const trust of TRUSTS) expect(longKey(trust), trust).toMatch(/^trust\./);
    for (const status of STATUSES) expect(TRUST_TEXT[status].short, status).toBeTruthy();
    for (const trust of TRUSTS.filter((t) => t !== "retracted")) {
      expect(TRUST_TEXT[trust].brief ?? TRUST_TEXT[trust].long, trust).toMatch(/^trust\./);
    }
    // The word for a sentence nothing says the origin of: "not checked".
    expect(longKey(NO_MARKER)).toMatch(/^trust\./);
  });

  it("says a sentence's state in the words the chip and the tally already use", () => {
    // The margin column's card shows a sentence, so it shows the sentence's
    // own word — the three level words the chip's headline is built from, and
    // the two "none" words the footer's tally counts.
    expect(stateKey("verified")).toBe("level.verified");
    expect(stateKey("check")).toBe("level.check");
    expect(stateKey("notFound")).toBe("level.notFound");
    expect(stateKey("noQuote")).toBe("trust.unchecked.short");
    expect(stateKey("unchecked")).toBe("trust.noMarker.short");
    expect(stateKey("pending")).toBe("trust.pending.short");
    // A quote too short to check leaves the sentence in `noQuote`; "too short"
    // is the precise word, and the one the chip's tooltip and the CSV carry.
    expect(stateKey("noQuote", "tooShort")).toBe("trust.tooShort.short");
    // Every state names a word, and none of them is a citation check's own
    // short label — those name the check, not the sentence (the CSV's).
    for (const state of STATES) {
      expect(stateKey(state), state).toMatch(/^(?:level|trust)\./);
      expect(stateKey(state), state).not.toBe("trust.located.short");
      expect(stateKey(state), state).not.toBe("trust.mismatch.short");
      expect(stateKey(state), state).not.toBe("trust.unconfirmed.short");
    }
  });
});

describe("the reasons of a doubt, as the reader is told them (56.0)", () => {
  const t = (key: string, vars?: Record<string, string | number>) => `${key}|${vars?.numbers ?? ""}`;
  const said = (...unstated: string[]) => longText(t, "en", "mismatch", unstated, { page: 1 });
  const OTHER = "cite.popover.reconcileReasonFallback|";

  it("names the figures the passage does not have", () => {
    expect(said("8%", "fifteen business days")).toBe("trust.mismatch.long|8%, fifteen business days");
    expect(said("8%", "role swap: party a vs party b")).toBe("trust.mismatch.long|8%");
    expect(longText(t, "zh-CN", "mismatch", ["三十日", "$5 (USD)", "8%"], {})).toBe("trust.mismatch.long|三十日、8%");
  });

  it("puts the checks' shorthand in words, after the claim's own", () => {
    for (const code of ["role swap: party a vs party b", "from delivery, not acceptance", "upper bound flipped to lower", "struck-out text", "not", "除外"]) {
      expect(said(code), code).toBe(OTHER);
    }
    expect(said("3.8 (of another: 2.1)")).toBe(`3.8 — ${OTHER}`);
    expect(said("$615 (Q3 2024, not Q3 2025)")).toBe(`$615 — ${OTHER}`);
    expect(said("raises (lowers)")).toBe(`raises — ${OTHER}`);
    expect(said()).toBe(OTHER);
  });
});
