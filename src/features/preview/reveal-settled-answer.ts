import { useEffect, useRef } from "react";

/**
 * Bring a margin answer into view when it settles (37.0).
 *
 * Once an answer asked from the margin has settled, its reply card gives way
 * to the answer's card in the page margin (`margin-reply.ts`). That card sits
 * beside the words it cites, which can be below the fold: the reply card went
 * away and the reader, still looking at the composer, saw nothing at all.
 *
 * Only the moment of settling counts — busy, then not — so opening a document
 * with an old conversation, or scrolling away later, never moves the page.
 */
export function useRevealSettledAnswer(
  messageId: string | null,
  busy: boolean,
  find: (messageId: string) => readonly HTMLElement[] = findAnswerCards,
  replyShown: () => boolean = marginReplyShown,
): void {
  const wasBusy = useRef(busy);
  useEffect(() => {
    const settled = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (!settled || !messageId) return;
    // The card is placed once the answer's citations are checked, and the
    // margin measures the page more than once: a card has drawn at y=56 for
    // two frames and then sat at y=1349. So watch for two seconds, and act the
    // first time the card holds still outside the window. A reader who scrolls
    // or presses a key meanwhile has chosen where to look; leave them there.
    let frame = 0;
    let tries = 0;
    let lastTops = "";
    let still = 0;
    let stopped = false;
    const stop = () => {
      stopped = true;
      cancelAnimationFrame(frame);
      for (const type of READER_MOVES) window.removeEventListener(type, stop, true);
    };
    const look = () => {
      if (stopped) return;
      // An answer citing two pages has a card on each, and the scroller
      // mounts neighbouring pages too: one already on screen means the reader
      // is looking at the answer, and otherwise the nearest one is brought in.
      // While the reply card still holds the answer — it cites only a
      // neighbouring page, or its checks are not in — the reader has it.
      const cards = replyShown() ? [] : find(messageId);
      const tops = cards.map((c) => c.getBoundingClientRect().top).join(",");
      still = cards.length > 0 && tops === lastTops ? still + 1 : 0;
      lastTops = tops;
      // A card in view is not a reason to stop watching: one has drawn there
      // for two frames before moving down.
      if (still >= 2 && !cards.some(inViewport)) {
        stop();
        nearest(cards).scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
        return;
      }
      if ((tries += 1) < 120) frame = requestAnimationFrame(look);
      else stop();
    };
    for (const type of READER_MOVES) window.addEventListener(type, stop, true);
    look();
    return stop;
  }, [busy, messageId, find, replyShown]);
}

const READER_MOVES = ["wheel", "touchmove", "keydown", "pointerdown"] as const;

function findAnswerCards(messageId: string): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      `.gutter-note[data-gutter-kind="answer"][data-gutter-id="${CSS.escape(messageId)}"]`,
    ),
  ];
}

// Module-level, like findAnswerCards: a default made per render would restart the watch.
function marginReplyShown(): boolean {
  return document.querySelector(".margin-reply-card") !== null;
}

/** The card the shortest scroll away from what the reader sees. */
function nearest(cards: readonly HTMLElement[]): HTMLElement {
  const distance = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const port = scrollport(el);
    const gap = (lo: number, hi: number, from: number, to: number) => Math.max(0, from - hi, lo - to);
    return Math.hypot(gap(r.top, r.bottom, port.top, port.bottom), gap(r.left, r.right, port.left, port.right));
  };
  return cards.reduce((best, c) => (distance(c) < distance(best) ? c : best));
}

/** The pages scroll inside `.pdf-scroller`, below the toolbar, which clips them — both ways when zoomed past the width. */
function scrollport(el: Element): { top: number; bottom: number; left: number; right: number } {
  const port = el.closest(".pdf-scroller")?.getBoundingClientRect();
  return {
    top: Math.max(0, port?.top ?? 0),
    bottom: Math.min(window.innerHeight, port?.bottom ?? window.innerHeight),
    left: Math.max(0, port?.left ?? 0),
    right: Math.min(window.innerWidth, port?.right ?? window.innerWidth),
  };
}

export function inViewport(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const port = scrollport(el);
  return r.bottom > port.top && r.top < port.bottom && r.right > port.left && r.left < port.right;
}
