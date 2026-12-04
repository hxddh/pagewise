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
  find: (messageId: string) => HTMLElement | null = findAnswerCard,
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
    let lastTop: number | null = null;
    let still = 0;
    let stopped = false;
    const stop = () => {
      stopped = true;
      cancelAnimationFrame(frame);
      for (const type of READER_MOVES) window.removeEventListener(type, stop, true);
    };
    const look = () => {
      if (stopped) return;
      const card = find(messageId);
      const top = card ? card.getBoundingClientRect().top : null;
      still = top !== null && top === lastTop ? still + 1 : 0;
      lastTop = top;
      if (card && still >= 2 && !inViewport(card)) {
        stop();
        card.scrollIntoView({ block: "center", behavior: "smooth" });
        return;
      }
      if ((tries += 1) < 120) frame = requestAnimationFrame(look);
      else stop();
    };
    for (const type of READER_MOVES) window.addEventListener(type, stop, true);
    look();
    return stop;
  }, [busy, messageId, find]);
}

const READER_MOVES = ["wheel", "touchmove", "keydown", "pointerdown"] as const;

function findAnswerCard(messageId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `.gutter-note[data-gutter-kind="answer"][data-gutter-id="${CSS.escape(messageId)}"]`,
  );
}

export function inViewport(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < window.innerHeight;
}
