import { memo, useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { dollarFormulas } from "../lib/formula-text";
import type { UIMessage } from "ai";
import { Copy, RotateCcw, BookmarkPlus, BookmarkCheck, MoreHorizontal, ShieldCheck } from "lucide-react";
import { AnswerSources, hasAnswerSources, useVerifyItems, useVerifyToggle, VerificationCard } from "./MessageContent";
import {
  ATTENTION_STATES,
  SENTENCE_STATES,
  sentenceStates,
  sentenceTally,
  verifiedSentences,
  type VerifiedSentence,
} from "../lib/answer-sentences";
import { citationExportReason, shortKey, type CitationReason } from "../lib/trust-text";
import { CitationChip, CitationContext } from "./CitationChip";
import { checkAnswer, checksEpoch, readCitation, subscribeChecks, tallyCitations, type CitationTally } from "../lib/citation-check";
import { AnchoredMenu } from "./AnchoredMenu";
import { ListRow } from "./ui/ListRow";
import { useI18n, type Locale } from "../i18n";
import { claimFromAnswer, keepPagesFor } from "../lib/keep-answer";
import { keptFromMessage, MAX_EVIDENCE_TEXT, subscribeFindings } from "../lib/finding-store";
import { citationsToText, stripCitations } from "../lib/citations";
import { useToast } from "../hooks/useToast";
import { answerAsShown } from "../lib/context-echo";
import { readingsRevision } from "../lib/second-reading-store";
import { assistantFooterShown, getPageWiseMetadata, type PageWiseUIMessage } from "../lib/message-metadata";
import { Button } from "./ui/Button";
import { AnswerUsage, hasUsageLine } from "./AnswerUsage";
import { hasAnswerTable, tablesToCsv, type CsvLabels } from "../lib/answer-tables";
import { saveTextFile } from "../lib/save-markdown";

interface MessageAssistantFooterProps {
  message: PageWiseUIMessage;
  live?: boolean;
  canRegenerate?: boolean;
  onRegenerate?: () => void;
  onCopy?: () => void;
  /**
   * Keep this answer in the record. Absent when there is no document open.
   *
   * The claim is the one-line summary; `body` is the whole answer as it was
   * written, and `messageId` is where it came from. Until 12.0 only the
   * claim was kept.
   */
  onKeep?: (claim: string, pages: number[], source: { body: string; messageId: string }) => void;
  /**
   * Keep only the sentences whose citations were found on their pages, each as
   * its own record entry with the words that confirm it. Since 13.0.
   */
  onKeepVerified?: (sentences: VerifiedSentence[], messageId: string) => void;
}

/**
 * Put text on the clipboard, however this webview allows it.
 *
 * `navigator.clipboard` needs a secure context and is not present in every
 * webview a desktop build runs in; when it is missing the async call throws and
 * the button looks like it did nothing. The selection-based path is the older
 * mechanism every engine still implements.
 */
async function writeToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  try {
    area.select();
    const ok = document.execCommand?.("copy");
    if (!ok) throw new Error("clipboard unavailable");
  } finally {
    area.remove();
  }
}

/**
 * The answer for the clipboard: citation markers spelled out, the quote being the only way back.
 * Not the model's thinking, which is no part of the answer; and a quote its check did not find on
 * the page, or whose passage says otherwise, does not leave looking like one it did (51.0).
 */
function extractCopyableText(message: UIMessage, path: string | undefined, locale: Locale): string {
  return message.parts
    .flatMap((part) => (part.type === "text" && part.text?.trim() ? [answerAsShown(part.text)] : []))
    .map((text) =>
      dollarFormulas(
        citationsToText(text, {
          verdict: (c, markdown) => {
            const status = path ? readCitation(path, markdown, c)?.status : undefined;
            return status && NOT_HELD.has(status) ? citationExportReason(status, locale) : null;
          },
        }),
      ),
    )
    .join("\n\n")
    .trim();
}

const NOT_HELD: ReadonlySet<CitationReason> = new Set(["unlocated", "mismatch", "outOfRange"]);

/**
 * Structural signature of everything this footer renders (id + parts shape +
 * the metadata fields it reads), used to skip re-renders driven by the parent
 * re-rendering on every streamed chunk.
 */
function footerSignature(message: PageWiseUIMessage, live = false): string {
  const parts = Array.isArray(message.parts) ? message.parts : [];
  let partsSig = `${parts.length}`;
  for (const p of parts) {
    if (p.type === "text" || p.type === "reasoning") {
      if (live) {
        const txt = p.text ?? "";
        const hasText = txt.trim().length > 0 ? 1 : 0;
        let closedCites = 0;
        for (let i = txt.indexOf("〕"); i !== -1; i = txt.indexOf("〕", i + 1)) {
          closedCites += 1;
        }
        partsSig += `:${p.type}${hasText}:${closedCites}`;
      } else {
        partsSig += `:${p.type}${p.text?.length ?? 0}`;
      }
    } else {
      partsSig += `:${p.type}`;
    }
  }
  const meta = getPageWiseMetadata(message);
  const metaSig = meta ? JSON.stringify(meta) : "";
  return `${message.id}|${partsSig}|${metaSig}`;
}

function MessageAssistantFooterInner({
  message,
  live = false,
  canRegenerate = false,
  onRegenerate,
  onCopy,
  onKeep,
  onKeepVerified,
}: MessageAssistantFooterProps) {
  const { t, locale } = useI18n();
  const { showToast } = useToast();
  const [moreOpen, setMoreOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);

  const metadata = getPageWiseMetadata(message);
  const showFooter = assistantFooterShown(message, live);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== undefined) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const citationEnv = useContext(CitationContext);
  const handleCopy = useCallback(async () => {
    const text = extractCopyableText(message, citationEnv?.path, locale);
    if (!text) return;
    try {
      await writeToClipboard(text);
      setCopied(true);
      onCopy?.();
      if (copyTimerRef.current !== undefined) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard can be unavailable (permissions, insecure context). Surface it
      // instead of leaving the button looking like a silent no-op.
      showToast(t("toast.copyFailed"), "error");
    }
  }, [message, citationEnv?.path, locale, onCopy, showToast, t]);

  // Hooks must run unconditionally — keep this above the early return below.
  const hasCopyable = useMemo(
    () =>
      message.parts.some(
        (p) => p.type === "text" && Boolean(answerAsShown(p.text ?? "").trim()),
      ),
    [message.parts],
  );
  // The answer as written — markdown intact — for the record to keep whole.
  const markdownText = useMemo(
    () =>
      answerAsShown(
        message.parts
          .filter((p): p is { type: "text"; text: string } => p.type === "text")
          .map((p) => p.text)
          .join("\n"),
      ).trim(),
    [message.parts],
  );
  // Every sentence of the answer, in the state its evidence put it in (20.0).
  // The chips check themselves as each marker closes, so this is computed —
  // and shown — while the answer streams: the counts land as the checks do,
  // instead of a line appearing only once the answer has settled.
  // The anchor: the one rule every Keep uses (keep-answer.ts) — the pages the
  // answer cites and the pages its run read or looked at.
  const keepPages = useMemo(
    () => keepPagesFor(markdownText, message.parts, citationEnv?.totalPages ?? Number.MAX_SAFE_INTEGER),
    [markdownText, message.parts, citationEnv?.totalPages],
  );
  const [tally, setTally] = useState<CitationTally | null>(null);
  // Checks forgotten — the page's words were read again (21.1.2): the counts
  // are worked out again with them.
  const checksEpochNow = useSyncExternalStore(subscribeChecks, checksEpoch);
  // Throttle full-answer citation entailment checks during live streaming to ~160ms
  // instead of running 40 full quantity passes per second (29.0).
  const [throttledMarkdown, setThrottledMarkdown] = useState(markdownText);
  const throttleTimerRef = useRef<number | undefined>(undefined);
  const lastThrottleAtRef = useRef(0);
  // The timer takes the answer as it is when it fires (47.0: an effect event, not a ref written during render).
  const catchUp = useEffectEvent(() => setThrottledMarkdown(markdownText));

  useEffect(() => {
    if (!live) {
      if (throttleTimerRef.current !== undefined) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = undefined;
      }
      return;
    }
    // Only re-check during streaming when a closed citation bracket `〕` is present.
    if (!markdownText.includes("〕")) return;
    const elapsed = Date.now() - lastThrottleAtRef.current;
    if (elapsed >= 220) {
      lastThrottleAtRef.current = Date.now();
      setThrottledMarkdown(markdownText);
      return;
    }
    if (throttleTimerRef.current !== undefined) return;
    throttleTimerRef.current = window.setTimeout(() => {
      throttleTimerRef.current = undefined;
      lastThrottleAtRef.current = Date.now();
      catchUp();
    }, 220 - elapsed);
  }, [live, markdownText]);

  useEffect(
    () => () => {
      if (throttleTimerRef.current !== undefined) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = undefined;
      }
    },
    [],
  );

  const effectiveCheckText = live ? throttledMarkdown : markdownText;

  useEffect(() => {
    if (!citationEnv || !effectiveCheckText) {
      setTally(null);
      return;
    }
    let alive = true;
    setTally(tallyCitations(citationEnv.path, effectiveCheckText));
    void checkAnswer(citationEnv.path, citationEnv.totalPages, effectiveCheckText).then(
      (t) => alive && setTally(t),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [citationEnv, effectiveCheckText, checksEpochNow]);
  // `tally` is what changes when a check lands: read again then.
  const readingsNow = useSyncExternalStore(subscribeChecks, readingsRevision);
  const asOf = useMemo(() => ({ tally, readingsNow }), [tally, readingsNow]);
  const sentences = useMemo(
    () => (citationEnv ? sentenceStates(citationEnv.path, effectiveCheckText, asOf) : null),
    [citationEnv, asOf, effectiveCheckText],
  );
  const counts = useMemo(() => (sentences ? sentenceTally(sentences) : null), [sentences]);
  // Keep stays what it was: the verified sentences of a settled answer. A
  // half-written answer has no sentence set worth keeping — the record is
  // append-and-revise, so a partial keep cannot be corrected.
  const verified = useMemo(
    () => (!live && citationEnv && tally?.located ? verifiedSentences(citationEnv.path, markdownText) : []),
    [live, citationEnv, tally, markdownText],
  );

  // The citation stepper opens from the tally (46.0): one row under the answer,
  // not a "Verify citations (N)" bar of its own above it.
  const verifyItems = useVerifyItems(live ? "" : markdownText);
  const verify = useVerifyToggle(verifyItems);

  const hasTable = useMemo(() => !live && hasAnswerTable(markdownText), [live, markdownText]);
  const exportTable = useCallback(async () => {
    if (!citationEnv) return;
    // The citations are checked by now, or checking; wait so the CSV says
    // what was found rather than "pending".
    await checkAnswer(citationEnv.path, citationEnv.totalPages, markdownText).catch(() => undefined);
    const labels: CsvLabels = {
      sources: t("table.sources"),
      checked: t("table.checked"),
      // What each check found, in the one table of those words (trust-text.ts).
      status: {
        located: t(shortKey("located")),
        unlocated: t(shortKey("unlocated")),
        unreadable: t(shortKey("unreadable")),
        unconfirmed: t(shortKey("unconfirmed")),
        mismatch: t(shortKey("mismatch")),
        unchecked: t(shortKey("unchecked")),
        tooShort: t(shortKey("tooShort")),
        outOfRange: t(shortKey("outOfRange")),
        pending: t(shortKey("pending")),
      },
      level: { verified: t("level.verified"), check: t("level.check"), notFound: t("level.notFound") },
      found: (located, total) => t("table.found", { located: String(located), total: String(total) }),
      none: t("table.noQuote"),
    };
    const csv = tablesToCsv(citationEnv.path, markdownText, labels);
    if (!csv) return;
    const base = (citationEnv.path.split(/[/\\]/).pop() ?? "table").replace(/\.[^.]+$/, "");
    try {
      if (await saveTextFile(csv, `${base}-table.csv`, "CSV", ["csv"])) showToast(t("toast.tableExported"), "success");
    } catch {
      showToast(t("toast.exportFailed"), "error");
    }
  }, [citationEnv, markdownText, showToast, t]);

  // Kept or not is read from the record (24.0). Until then the button held it
  // in its own state, which a tab switch unmounted: back on the transcript the
  // answer offered Keep again, and a second press wrote a second identical
  // entry. The record also refuses that copy now (`duplicateFinding`); this is
  // what keeps the button from offering it. A whole answer is kept with no
  // quote; a verified sentence always carries the words its page was found to
  // have, and is matched by those and its page.
  const recordPath = citationEnv?.path ?? null;
  const keptSnapshot = useCallback(() => {
    if (!recordPath) return "";
    const entries = keptFromMessage(recordPath, message.id);
    if (entries.length === 0) return "";
    const whole = entries.some((f) => !f.evidence);
    const allVerified =
      verified.length > 0 &&
      verified.every((s) =>
        entries.some(
          (f) =>
            f.pages.length === 1 &&
            f.pages[0] === s.page &&
            f.evidence === s.quote.trim().slice(0, MAX_EVIDENCE_TEXT),
        ),
      );
    return `${whole ? "w" : ""}${allVerified ? "v" : ""}`;
  }, [recordPath, message.id, verified]);
  const keptState = useSyncExternalStore(subscribeFindings, keptSnapshot);
  const kept = keptState.includes("w");
  const keptVerified = keptState.includes("v");

  const keepWhole = () => {
    if (!onKeep) return;
    onKeep(
      claimFromAnswer(stripCitations(markdownText)),
      keepPages,
      { body: markdownText, messageId: message.id },
    );
  };
  const keepAction =
    onKeepVerified && verified.length > 0
      ? {
          verified: true,
          done: keptVerified,
          label: keptVerified
            ? t("cite.keptVerified", { count: verified.length })
            : t("cite.keepVerified", { count: String(verified.length) }),
          run: () => {
            onKeepVerified(verified, message.id);
          },
        }
      : onKeep && keepPages.length > 0
        ? { verified: false, done: kept, label: kept ? t("record.kept") : t("record.keep"), run: keepWhole }
        : null;

  if (!showFooter) return null;

  const exportInMore = Boolean(citationEnv && hasTable);
  // What the answer cost leads the More menu (45.0), so the row stays one row.
  const usageInMore = !live && hasUsageLine(metadata);
  // The steps it ran and the pages it read (46.0): provenance, one click away.
  const sourcesInMore = !live && hasAnswerSources(message);
  const fullTally = counts
    ? [
        ...SENTENCE_STATES.filter((state) => counts[state] > 0).map((state) =>
          t(`cite.tallyLevel.${state}`, { count: String(counts[state]) }),
        ),
        ...(!live && metadata?.secondReadingLeft ? [t("cite.tallyUnread", { count: String(metadata.secondReadingLeft) })] : []),
        ...(counts.pending > 0 ? [t("cite.tallyChecking", { count: String(counts.pending) })] : []),
      ].join(" · ")
    : "";
  // More holds only what this answer offers; with nothing to offer it is not shown.
  const tallyInMore = !live && fullTally !== "";
  const hasMore = exportInMore || usageInMore || sourcesInMore || tallyInMore;
  // Beside the answer, only what asks for the reader's eyes (48.0): sentences to
  // look at on their page, and quotes not found. The whole count — verified, no
  // quote, not checked — is in More, and is what hovering the line says.
  const concerns = counts
    ? ATTENTION_STATES.filter((state) => counts[state] > 0).map((state, i) => (
        <span key={state} className={`citation-tally-${state} tone-${state}`}>
          {i > 0 ? " · " : ""}
          {t(`cite.tallyLevel.${state}`, { count: String(counts[state]) })}
        </span>
      ))
    : [];

  return (
    <div className="message-assistant-footer">
      <div className="message-assistant-toolbar">
        {/* What is done with an answer waits until it is one (56.0): Copy and Keep took what there was so far. */}
        {!live && (hasCopyable || keepAction || (canRegenerate && onRegenerate) || hasMore) && (
        <div className="message-assistant-actions" role="toolbar" aria-label={t("agent.messageActions")}>
        {/* The two used most carry their word, not only an icon (16.0). No Copy under a question that got no answer (57.0). */}
        {hasCopyable && (
        <Button
          variant="ghost" size="sm" className="message-action-btn message-action-labelled"
          onClick={() => void handleCopy()}
          title={copied ? t("agent.copied") : t("agent.copy")}
          aria-label={copied ? t("agent.copied") : t("agent.copy")}
        >
          <Copy size={14} aria-hidden />
          {copied ? t("agent.copied") : t("agent.copy")}
        </Button>
        )}
        {/* Keep: the verified sentences when there are some — the record is
            for what holds — else the whole answer. The other is in More (16.0). */}
        {keepAction && (
          <Button
            variant="ghost" size="sm" className="message-action-btn message-action-labelled"
            onClick={keepAction.run}
            disabled={keepAction.done}
            title={keepAction.label}
            aria-label={keepAction.label}
          >
            {keepAction.verified ? <BookmarkCheck size={14} aria-hidden /> : <BookmarkPlus size={14} aria-hidden />}
            {keepAction.done ? t("record.keptShort") : t("record.keepShort")}
          </Button>
        )}
        {canRegenerate && onRegenerate && (
          <Button
            variant="ghost" size="sm" icon className="message-action-btn"
            onClick={onRegenerate}
            title={t("agent.regenerate")}
            aria-label={t("agent.regenerate")}
          >
            <RotateCcw size={14} />
          </Button>
        )}
        {hasMore && (
        <Button
          ref={moreBtnRef}
          variant="ghost"
          size="sm"
          icon
          className="message-action-btn"
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((o) => !o)}
          title={t("agent.moreActions")}
          aria-label={t("agent.moreActions")}
        >
          <MoreHorizontal size={14} />
        </Button>
        )}
        </div>
        )}
        {fullTally && (
          <p className="citation-tally" data-quiet={concerns.length > 0 ? undefined : ""} aria-live="polite" title={fullTally}>
            {verifyItems.length > 0 ? (
              // raw-button: the tally is the stepper's handle; a control's padding would break the row
              <button
                type="button"
                className="text-action citation-tally-toggle"
                aria-expanded={verify.open}
                aria-label={`${t("cite.verifyStrip", { count: verifyItems.length })} — ${fullTally}`}
                onClick={verify.toggle}
              >
                <ShieldCheck size={12} aria-hidden />
                {concerns}
              </button>
            ) : (
              concerns
            )}
          </p>
        )}
        {/* No chip says which one it is: the sentence is named (58.0). */}
        {!live && sentences?.filter((r) => r.state === "check" && r.sentence.citations.length === 0).map((r) => (
          <span key={r.sentence.start} className="message-usage message-usage-note">
            {t("agent.uncitedOff", { text: r.sentence.text })}
          </span>
        ))}
        {!live && metadata?.closest && (
          <span className="message-usage message-usage-note">
            {t("agent.closest")} <CitationChip link={{ pages: [metadata.closest.page], quote: metadata.closest.quote }}>{metadata.closest.page}</CitationChip>
          </span>
        )}
        {/* One row per answer (45.0): a cut answer or an ignored setting is
            said here; the model and tokens are in More. */}
        {!live && <AnswerUsage metadata={metadata} only="notes" onRetry={canRegenerate ? onRegenerate : undefined} />}
      </div>
      {verify.open && <VerificationCard items={verifyItems} index={verify.index} onIndex={verify.setIndex} />}

      <AnchoredMenu
        open={moreOpen && hasMore}
        onClose={() => setMoreOpen(false)}
        anchorRef={moreBtnRef}
        className="anchored-popover"
        align="start"
      >
        {tallyInMore && <div className="anchored-menu-note message-usage">{fullTally}</div>}
        {usageInMore && (
          <div className="anchored-menu-note">
            <AnswerUsage metadata={metadata} only="line" />
          </div>
        )}
        {sourcesInMore && (
          <div className="anchored-menu-note answer-sources-note">
            <AnswerSources message={message} />
          </div>
        )}
        {exportInMore && (
          <ListRow
            role="menuitem"
            label={t("table.export")}
            onClick={() => { setMoreOpen(false); void exportTable(); }}
          />
        )}
      </AnchoredMenu>
    </div>
  );
}

/**
 * Prior (finished) assistant footers otherwise re-render on every streamed word
 * of the in-flight reply because the parent re-renders. Skip unless something
 * this footer actually renders changed (its structural signature or `live` /
 * `canRegenerate`); the unstable `onRegenerate`/`onCopy` closures are ignored.
 */
export const MessageAssistantFooter = memo(
  MessageAssistantFooterInner,
  (prev, next) => {
    if (prev.live !== next.live) return false;
    if (prev.canRegenerate !== next.canRegenerate) return false;
    if (prev.message === next.message) return true;
    return footerSignature(prev.message, next.live) === footerSignature(next.message, next.live);
  },
);
