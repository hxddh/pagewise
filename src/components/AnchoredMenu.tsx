import { Popover } from "radix-ui";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { clearAlong, wordsInRow } from "../lib/beside-words";
import { around, CARD_EDGE, CARD_GAP, clearSpot, type ClearSpot } from "../lib/clear-spot";

interface AnchoredMenuProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  children: ReactNode;
  className?: string;
  align?: "start" | "end";
  /**
   * ARIA role for the popover container. Defaults to "menu"; pass "listbox" for
   * option lists, or "dialog" for popovers with no focusable menu items (e.g. a
   * read-only stats panel that must still close on Escape).
   */
  role?: "menu" | "listbox" | "dialog";
  /** What the card is about, on screen: it does not lie over it while there is a clear place (56.0). Memoized. */
  keepClear?: () => readonly DOMRect[];
  /** It stands over what `keepClear` names, as the actions of a selection do, and not by its anchor (60.0). */
  over?: boolean;
}

/** What is about to be drawn is waited for this long: a mark just made is placed a moment after its card opens. */
const CLEAR_TRIES = 12;
/** The window's first rows are the toolbar's. */
const TOOLBAR = 48;

/** What the card stands over, or as much of it as leaves the card room in the window. */
function wholeOf(words: () => readonly DOMRect[], card: HTMLElement) {
  const last = { rect: new DOMRect() };
  /** How far to the side it stands, off the words of the line above (61.0): found once, and kept as the page scrolls. */
  let aside: number | null = null;
  const offWords = (own: ReturnType<typeof around>, from: number) => {
    const [width, bottom] = [card.offsetWidth, from - CARD_GAP];
    const top = bottom - card.offsetHeight;
    const edge = window.innerWidth - CARD_EDGE - width;
    const left = Math.max(CARD_EDGE, Math.min(edge, (own.left + own.right - width) / 2));
    return clearAlong({ left, top, right: left + width, bottom }, own, wordsInRow(top, bottom), { left: 0, right: window.innerWidth }) - left;
  };
  return {
    getBoundingClientRect: () => {
      const now = words();
      if (now.length === 0) return last.rect;
      const { left, top, right, bottom } = around(now);
      const room = TOOLBAR + card.offsetHeight + CARD_GAP;
      const from = bottom > window.innerHeight - room ? Math.max(top, room) : top;
      aside ??= offWords({ left, top, right, bottom }, from);
      last.rect = new DOMRect(left + aside, from, right - left, Math.max(0, bottom - from));
      return last.rect;
    },
  };
}

/** The place `clearSpot` chose, as something to anchor to: it follows the words as the page scrolls. */
function anchorAt(spot: ClearSpot, words: () => readonly DOMRect[]) {
  const last = { rect: new DOMRect() };
  return {
    getBoundingClientRect: () => {
      const now = words();
      if (now.length === 0) return last.rect;
      const { left, top, right, bottom } = around(now);
      last.rect =
        spot.side === "top" || spot.side === "bottom"
          ? new DOMRect(spot.along, top, 0, bottom - top)
          : new DOMRect(left, top, right - left, 0);
      return last.rect;
    },
  };
}

/**
 * A small surface anchored to a control: the zoom presets, the chat's overflow
 * menu, the answer's actions, the model list.
 *
 * Placement, outside-pointer dismissal and Escape were written by hand here —
 * a layout effect with its own flip-above-the-anchor arithmetic, a document
 * `mousedown` listener, a scroll/resize pair, a portal, a focus move and a
 * focus restore. Radix's Popover owns all of that now, and the two things it
 * cannot know stay in this file: which element to anchor to (the trigger lives
 * in the caller, so the anchor is registered virtually) and the arrow-key
 * cursor, which is a menu behaviour and not a popover one.
 */
export function AnchoredMenu({
  open,
  onClose,
  anchorRef,
  children,
  className = "anchored-popover",
  align = "end",
  role = "menu",
  keepClear,
  over = false,
}: AnchoredMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<ClearSpot | null>(null);
  const spotRef = useRef<{ getBoundingClientRect: () => DOMRect } | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const getItems = useCallback((): HTMLElement[] => {
    const root = menuRef.current;
    if (!root) return [];
    // A disclosure's summary is a stop too (an answer's sources, 46.0), and
    // what a closed disclosure holds is not: it cannot take focus.
    return Array.from(
      root.querySelectorAll<HTMLElement>('button:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'),
    ).filter((el) => {
      const from = el.tagName === "SUMMARY" ? el.parentElement?.parentElement : el;
      return !from?.closest("details:not([open])");
    });
  }, []);

  // In a frame of its own: after the page has scrolled to what the card is about, and before the card has faded in.
  useEffect(() => {
    if (!open || !keepClear) return;
    let tries = 0;
    let frame = requestAnimationFrame(function look() {
      const words = keepClear();
      const card = menuRef.current;
      const at = anchorRef.current?.getBoundingClientRect();
      // `clearSpot` hangs a card by its right edge.
      const from = at && card && align === "start" ? new DOMRect(at.left, at.top, card.offsetWidth, at.height) : at;
      if ((words.length === 0 || !card || !from) && (tries += 1) < CLEAR_TRIES) {
        frame = requestAnimationFrame(look);
        return;
      }
      if (!card || !from) return;
      if (over) {
        if (words.length > 0) {
          spotRef.current = wholeOf(keepClear, card);
          setSpot({ side: "top", along: 0 });
        }
        return;
      }
      const size = { width: card.offsetWidth, height: card.offsetHeight };
      const next = clearSpot(from, size, { width: window.innerWidth, height: window.innerHeight }, words);
      spotRef.current = next && anchorAt(next, keepClear);
      setSpot(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [open, keepClear, anchorRef, align, over]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Escape and outside-pointer dismissal are Radix's. What is left is the
      // cursor: Home/End/arrows move it, and Tab leaves (WAI-ARIA menu pattern).
      // A dialog's controls are walked with it (60.0).
      if (e.key === "Tab" && role !== "dialog") {
        onClose();
        return;
      }

      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      const items = getItems();
      if (items.length === 0) return;
      const current = document.activeElement as HTMLElement | null;
      const index = current ? items.indexOf(current) : -1;

      // What stands over its words is a row: left and right walk it too.
      switch (e.key) {
        case over ? "ArrowRight" : "":
        case "ArrowDown":
          e.preventDefault();
          items[index < 0 ? 0 : (index + 1) % items.length]?.focus();
          break;
        case over ? "ArrowLeft" : "":
        case "ArrowUp":
          e.preventDefault();
          items[index <= 0 ? items.length - 1 : index - 1]?.focus();
          break;
        case "Home":
          e.preventDefault();
          items[0]?.focus();
          break;
        case "End":
          e.preventDefault();
          items[items.length - 1]?.focus();
          break;
        default:
          break;
      }
    },
    [getItems, onClose, role, over],
  );

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {/* The trigger is the caller's own button, so the anchor is virtual. */}
      <Popover.Anchor virtualRef={spot ? spotRef : anchorRef} />
      <Popover.Portal>
        <Popover.Content
          ref={menuRef}
          className={className}
          role={role}
          tabIndex={-1}
          side={spot?.side ?? "bottom"}
          align={spot ? (over ? "center" : "start") : align}
          sideOffset={CARD_GAP}
          collisionPadding={CARD_EDGE}
          style={{ zIndex: "var(--z-menu)" }}
          // A portal's clicks still reach what rendered it: the page took the focus at each, which closed the card (60.0).
          onClick={(e) => e.stopPropagation()}
          onKeyDown={onKeyDown}
          onOpenAutoFocus={(event) => {
            restoreFocusRef.current = document.activeElement as HTMLElement | null;
            // Radix focuses the first tabbable item, or the container when
            // there is none — which is what this did by hand.
            if (!event.defaultPrevented && getItems().length === 0) {
              event.preventDefault();
              menuRef.current?.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // An item that sent the reader somewhere else — the search field,
            // the composer (24.0, the citation popover) — has already moved
            // focus there; pulling it back to the trigger would undo that.
            const active = document.activeElement;
            const movedAway = active && active !== document.body && !menuRef.current?.contains(active);
            if (movedAway && active !== restoreFocusRef.current) return;
            restoreFocusRef.current?.focus?.();
          }}
          onInteractOutside={(event) => {
            // Clicking the anchor is the caller's toggle, not a dismissal —
            // otherwise the dismiss and the toggle cancel each other out and
            // the menu can never be closed by its own button.
            const target = event.target as Node | null;
            if (target && anchorRef.current?.contains(target)) event.preventDefault();
          }}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
