import { createContext, useContext, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { HoverCard } from "radix-ui";
import { setHoveredHighlight } from "../lib/hover-highlight";
import { isPageInView, peekRegion, renderPeek } from "../lib/page-peek";
import { docCache } from "../lib/doc-cache";
import { useI18n } from "../i18n";
import {
  cachedCitationCheck,
  checkCitation,
  checksEpoch,
  subscribeChecks,
  withClaim,
  type CitationCheck,
} from "../lib/citation-check";
import { citationLabel, type CitationLink } from "../lib/remark-citations";
import { citationLevel } from "../lib/trust-level";
import { useCitationChecks } from "../hooks/useCitationChecks";
import { reconcileReasons } from "../lib/reconcile-reasons";
import { excerptAround } from "../lib/passage-excerpt";
import { longText, type CitationReason } from "../lib/trust-text";
import type { PdfRect } from "../lib/types";
import { CARD_GAP, clearSpot } from "../lib/clear-spot";
import { AnchoredMenu } from "./AnchoredMenu";
import { ListRow } from "./ui/ListRow";

/**
 * What a citation needs from the panel it is drawn in: the document it cites,
 * and how to turn to a page. Absent where no document is open, and then a
 * citation is drawn as plain text — there is nothing to check it against.
 */
export interface CitationEnv {
  path: string;
  totalPages: number;
  /** Turn to `page`; with `rects`, light up where the words are. */
  /**
   * Go to the cited page and light the passage. `notice` is said when there is
   * no passage to light — the words were not found — so the click is not a
   * jump that silently shows nothing (21.0).
   */
  onReveal: (
    page: number,
    rects: PdfRect[] | null,
    notice?: string,
    secondPage?: { page: number; rects: PdfRect[] },
  ) => void;
  /**
   * Open the document search holding `text` (24.0). A red chip's first next
   * step: the words may be on another page, or worded a little differently.
   */
  onSearch?: (text: string) => void;
  /** Put `text` in the composer as the next question (24.0): cite this again. */
  onAsk?: (text: string) => void;
}

export const CitationContext = createContext<CitationEnv | null>(null);

/** The status a chip is drawn in: what its check found, or `pending` until it has run. */
export type CitationChipStatus = CitationReason;

/**
 * What a red chip searches for: the opening words of its quote, not all of it.
 *
 * The search is an exact substring match, and the whole quote is exactly what
 * the check already failed to find — searching for it again would show "no
 * results" and nothing else. The opening few words are usually still verbatim
 * when the rest drifted, and the reader can edit the field (24.0).
 */
export function searchSeed(quote: string): string {
  const text = quote.replace(/\s+/g, " ").trim();
  const words = text.split(" ");
  // Spaced scripts: four words. Unspaced (Chinese, Japanese): a dozen characters.
  if (words.length > 1) return words.slice(0, 4).join(" ").replace(/[,.;:，。；：]+$/, "");
  return Array.from(text).slice(0, 12).join("");
}

/**
 * One citation in an answer, and whether its words are on its page.
 *
 * The chip is the page number, set small against the sentence it supports,
 * in the colour of what the check found. The quote itself is not shown inline
 * — an answer with every passage quoted twice reads as a wall — but it is the
 * chip's title, and clicking turns to the page with the words lit.
 *
 * A red chip — words not found, or a passage the model read as saying
 * otherwise — opens a popover instead (24.0): the quote, why it is red, and
 * the next steps.
 *
 * The check runs once per citation per open document (`citation-check.ts`),
 * so a chip re-created by every streamed chunk costs nothing after the first.
 */
/**
 * The chip's check read against its sentence and co-citations. `readChecks`
 * is not read here — `withClaim` looks them up itself — but it is an argument
 * so a compiled chip reads again when one of them changes.
 */
function readAgainstClaim(
  check: CitationCheck | null,
  link: CitationLink,
  path: string,
  readChecks: readonly unknown[],
): CitationCheck | null {
  void readChecks;
  return withClaim(check, link.claim ?? "", link.quote, path, link.siblings);
}

/** Where on screen the sentence is that a chip stands after: its card does not lie over it (58.0). */
function sentenceBefore(chip: HTMLElement | null): DOMRect[] {
  let el: Element | null = chip?.closest(".cite-tail") ?? chip;
  while (el && !el.classList.contains("cite-claim")) el = el.previousElementSibling;
  return el ? [...el.getClientRects()] : [];
}

export function CitationChip({ link, children }: { link: CitationLink; children?: ReactNode }) {
  const env = useContext(CitationContext);
  const { t, locale } = useI18n();
  const [check, setCheck] = useState<CitationCheck | null>(() => (env ? cachedCitationCheck(env.path, link) : null));
  const pagesKey = link.pages.join(",");
  // Checks forgotten — the page's words were read again (22.0): check again.
  const epoch = useSyncExternalStore(subscribeChecks, checksEpoch);
  // Its own check and its co-citations', which `withClaim` reads (42.x):
  // subscribed to by key, so a chip re-renders when one of *these* changes
  // rather than on every check anywhere in the chat. Its own changes after it
  // has landed when the second reading says otherwise (50.0).
  const readChecks = useCitationChecks(env ? env.path : null, [link, ...(link.siblings ?? [])]);

  // `link` is rebuilt on every render from its URL; its content is the key, so
  // the effect below is keyed on that and reads `link` and `env` through this.
  const runCheck = useEffectEvent(() => {
    if (!env) return undefined;
    let live = true;
    setCheck(cachedCitationCheck(env.path, link));
    checkCitation(env.path, env.totalPages, link).then(
      (c) => live && setCheck(c),
      () => undefined,
    );
    return () => {
      live = false;
    };
  });
  useEffect(() => runCheck(), [env?.path, env?.totalPages, pagesKey, link.quote, epoch]);
  // `link.claim` does not change what is checked, only how it is read.

  // The red chip's popover (24.0), plus quiet non-modal hover card (29.0; Radix's
  // HoverCard since v35 — its delay, placement and dismissal were hand-written here).
  // Declared before the early return below: a hook after one breaks when the document arrives (16.0, B11).
  const [open, setOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  /** The picture of the passage: its room is kept while it is drawn, so the card does not grow under the eye. */
  const [peek, setPeek] = useState<{ ratio: number; url?: string } | null>(null);
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<{ side: "top" | "bottom" | "left" | "right"; sideOffset: number }>({ side: "bottom", sideOffset: CARD_GAP });
  const peekAbortRef = useRef<AbortController | null>(null);
  const hoverLightTimerRef = useRef<number | null>(null);
  const litByMeRef = useRef(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const sentence = useCallback(() => sentenceBefore(chipRef.current), []);

  // Before the card is painted: with no room under the chip it would open upwards, over the sentence it judges.
  useLayoutEffect(() => {
    const chip = chipRef.current?.getBoundingClientRect();
    if (!chip || !card) return;
    const { left, top, right, bottom } = chip;
    const w = card.offsetWidth;
    const words = sentence();
    const spot = clearSpot({ left, top, right: left + w, bottom }, { width: w, height: card.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, words);
    const past = spot && {
      top: top - Math.min(...words.map((r) => r.top)),
      bottom: Math.max(...words.map((r) => r.bottom)) - bottom,
      left: left - Math.min(...words.map((r) => r.left)),
      right: Math.max(...words.map((r) => r.right)) - right,
    }[spot.side];
    setPlace({ side: spot?.side ?? "bottom", sideOffset: CARD_GAP + (past ?? 0) });
  }, [card, sentence, peek]);

  useEffect(
    () => () => {
      if (hoverLightTimerRef.current !== null) window.clearTimeout(hoverLightTimerRef.current);
      peekAbortRef.current?.abort();
      if (litByMeRef.current) {
        litByMeRef.current = false;
        setHoveredHighlight(null);
      }
    },
    [],
  );

  const label = children ?? citationLabel(link.pages);
  if (!env) return <sup className="cite cite-inert">{label}</sup>;

  // Read against the sentence it supports: a number the passage does not state
  // turns a found quote into a doubted one (15.0).
  const read = readAgainstClaim(check, link, env.path, readChecks);
  const status: CitationChipStatus = read?.status ?? "pending";
  const pages = citationLabel(link.pages);
  // The words the check found, from the one table of them (trust-text.ts):
  // the same sentence the record shows for the same state.
  const listed = (figures: readonly string[]) => figures.join(locale === "zh-CN" ? "、" : ", ");
  const said = longText(t, locale, status, read?.unstated, { page: String(read?.page ?? link.pages[0]), pages });
  // A figure worked out from the passage is not flagged, and not passed off as read there either (v48).
  const verdict = read?.unsettled?.length ? `${said} ${t("cite.unsettled", { numbers: listed(read.unsettled) })}` : said;
  // Three levels on screen; the precise reason in the title (16.0).
  const level = citationLevel(status);
  const headline = level === "none" ? "" : `${t(`level.${level}`)} — `;
  const title = (link.quote ? `“${link.quote}”\n${headline}${verdict}` : `${headline}${verdict}`);

  // Red chips (not found) and yellow mismatch chips (claim disagrees with passage)
  // open an actionable comparison popover right beside the chip (24.0/42.0).
  const isMismatch = status === "mismatch";
  const flagged = level === "notFound" || isMismatch;
  const target = read?.page ?? link.pages[0]!;
  // `outOfRange` cites a page the document does not have: nothing to open.
  const canOpen = status !== "outOfRange";

  const clearHover = () => {
    if (hoverLightTimerRef.current !== null) {
      window.clearTimeout(hoverLightTimerRef.current);
      hoverLightTimerRef.current = null;
    }
    litByMeRef.current = false;
    setHoveredHighlight(null);
  };

  // The card opening: the passage itself, small, when its page is not on screen (v34) —
  // the hover lights it on the page, which only helps where the page can be seen.
  const onCardOpenChange = (next: boolean) => {
    setCardOpen(next);
    peekAbortRef.current?.abort();
    peekAbortRef.current = null;
    if (!next) return setPeek(null);
    const peekPage = read?.page;
    const region = peekPage && read?.rects?.length ? peekRegion(read.rects) : undefined;
    if (!peekPage || !region || docCache.get(env.path)?.kind !== "pdf" || isPageInView(peekPage)) return;
    const controller = new AbortController();
    peekAbortRef.current = controller;
    setPeek({ ratio: region.width / region.height });
    void renderPeek(env.path, docCache.get(env.path)?.stamp ?? "", peekPage, region, controller.signal)
      .then((url) => {
        if (!controller.signal.aborted) setPeek((p) => (url && p ? { ...p, url } : null));
      })
      .catch(() => {
        if (!controller.signal.aborted) setPeek(null);
      });
  };

  const reveal = () => {
    clearHover();
    const rects = read?.rects ?? null;
    // A chip whose words were not found has nothing to light, and a yellow
    // `check` chip (mismatch) should also explain why it
    // was flagged when clicked rather than silently lighting the page (29.0).
    const shouldExplain =
      !flagged && ((!rects && status !== "pending" && status !== "located") || level === "check");
    const notice = shouldExplain ? `${headline}${verdict}` : undefined;
    if (read?.secondPage) {
      env.onReveal(target, rects, notice, read.secondPage);
    } else {
      env.onReveal(target, rects, notice);
    }
  };

  const chip = (
    // raw-button: an inline mark inside a sentence — it has to sit on the text line, not read as a control
    <button
      ref={chipRef}
      type="button"
      className={`cite cite-level-${level} tone-${level} cite-${status}`}
      title={title}
      aria-label={title}
      aria-haspopup={flagged ? "dialog" : undefined}
      aria-expanded={flagged ? open : undefined}
      onMouseEnter={() => {
        if (read?.rects?.length && read.page) {
          if (hoverLightTimerRef.current !== null) window.clearTimeout(hoverLightTimerRef.current);
          const targetPage = read.page;
          const targetRects = read.rects;
          const targetSecond = read.secondPage;
          hoverLightTimerRef.current = window.setTimeout(() => {
            hoverLightTimerRef.current = null;
            litByMeRef.current = true;
            setHoveredHighlight({
              kind: "citation",
              path: env.path,
              page: targetPage,
              rects: targetRects,
              secondPage: targetSecond,
            });
          }, 60);
        }
      }}
      onMouseLeave={clearHover}
      onClick={() => {
        clearHover();
        setCardOpen(false);
        if (flagged) setOpen((o) => !o);
        else reveal();
      }}
    >
      {label}
    </button>
  );

  const passageExcerpt = isMismatch && read?.passage ? excerptAround(read.passage, link.quote, read.unstated) : null;
  const words = passageExcerpt ?? link.quote;
  const quoted = words && <blockquote className="cite-popover-quote">“{words}”</blockquote>;
  // Only where the verdict has not named it (58.0): the page was said three times.
  const whichPage = !verdict.includes(pages) && <p className="cite-popover-page">{t("cite.popover.quoted", { pages })}</p>;

  return (
    <>
      <HoverCard.Root open={cardOpen && !open} onOpenChange={onCardOpenChange} openDelay={180} closeDelay={0}>
        {/* A flagged chip gets the focus back as its popover closes: the card would open in its place. */}
        <HoverCard.Trigger asChild onFocus={(e) => flagged && e.preventDefault()}>{chip}</HoverCard.Trigger>
        <HoverCard.Portal>
          <HoverCard.Content
            ref={setCard}
            className="anchored-popover cite-popover cite-hover-card"
            data-level={level}
            aria-hidden="true"
            side={place.side}
            align="start"
            sideOffset={place.sideOffset}
            collisionPadding={12}
            style={{ zIndex: "var(--z-menu)" }}
          >
            <div className="cite-popover-body">
              <p className="cite-hover-verdict">
                {headline}
                {verdict}
              </p>
              {/* The passage as it stands on its page, or its words: not both. The chip's own name has the words. */}
              {peek ? (
                <span className="link-peek-thumb-wrap cite-peek" style={{ aspectRatio: peek.ratio }}>
                  {peek.url && <img src={peek.url} alt={words ?? ""} className="link-peek-thumb" />}
                </span>
              ) : (
                quoted
              )}
              {whichPage}
            </div>
          </HoverCard.Content>
        </HoverCard.Portal>
      </HoverCard.Root>
      {flagged && (
        <AnchoredMenu
          open={open}
          onClose={() => setOpen(false)}
          anchorRef={chipRef}
          // The heading takes the chip's colour (v43.1): a yellow chip's popover is not headed in red.
          className={`anchored-popover cite-popover cite-popover-${level}`}
          align="start"
          role="dialog"
          keepClear={sentence}
        >
          <div className="cite-popover-body" aria-label={t("cite.popover.label")}>
            <p className="cite-popover-verdict">
              {headline}
              {verdict}
            </p>
            {quoted}
            {whichPage}
          </div>
          <div className="cite-popover-actions">
            {canOpen && isMismatch && (
              <ListRow
                label={t("cite.popover.jumpToPage", { page: String(target) })}
                onClick={() => {
                  setOpen(false);
                  reveal();
                }}
              />
            )}
            {env.onAsk && (
              <ListRow
                label={isMismatch ? t("cite.popover.reconcile") : t("cite.popover.ask")}
                onClick={() => {
                  setOpen(false);
                  env.onAsk!(
                    isMismatch
                      ? t("cite.popover.reconcilePrompt", {
                          pages,
                          claim: link.claim || link.quote || "",
                          reasons: reconcileReasons(read?.unstated, locale, t),
                        })
                      : t("cite.popover.askPrompt", { pages, claim: link.claim || link.quote || "" }),
                  );
                }}
              />
            )}
            {link.quote && env.onSearch && (
              <ListRow
                label={t("cite.popover.search")}
                onClick={() => {
                  setOpen(false);
                  env.onSearch!(searchSeed(link.quote!));
                }}
              />
            )}
            {canOpen && !isMismatch && (
              <ListRow
                label={t("cite.popover.open")}
                onClick={() => {
                  setOpen(false);
                  reveal();
                }}
              />
            )}
          </div>
        </AnchoredMenu>
      )}
    </>
  );
}
