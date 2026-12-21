import { Dialog } from "radix-ui";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import {
  closeOverlay,
  openOverlay,
  popOverlayLayer,
  pushOverlayLayer,
} from "../../lib/overlay-state";
import { isImeComposing } from "../../lib/ime";
import { Panel, type PanelTone } from "./Panel";

/**
 * A modal, in one place.
 *
 * Five modals in this app each wrote the same protocol by hand: a full-bleed
 * backdrop `<button>` with a `raw-button:` reason, an `Escape` listener that
 * consulted the app's own layer stack, a focus trap, and a `useOverlayLock`.
 * Twelve files hand-rolled some part of it, and the parts disagreed — which is
 * what a protocol copied twelve times does.
 *
 * Radix owns the protocol now: Escape, the backdrop and outside-pointer
 * dismissal, focus trapping and restoration, `aria-modal`, and the scroll lock.
 * What is left here is the two things Radix cannot know about this app:
 *
 *   - the *layer*, so global shortcuts stay suspended (`openOverlay`) and the
 *     app's own Escape handlers — the mark note, the preview's region mode —
 *     can see that something modal is above them (`pushOverlayLayer`);
 *   - the *surface*, which is this app's `Panel` and this app's classes. Radix
 *     is headless; nothing here restyles anything.
 *
 * `container` exists for one caller: the in-document search is positioned
 * inside the preview panel rather than over the window, so it portals there.
 */
interface ModalProps {
  open: boolean;
  onClose: () => void;
  /** When false, renders a non-blocking floating bar (e.g. ⌘F search) with no scrim or scroll lock. */
  modal?: boolean;
  /** The full-bleed layer: where the modal sits, and what dims behind it. */
  overlayClassName: string;
  /** The surface's own class — `palette-panel`, `library-drawer`, … */
  className: string;
  /** The app's Panel surface, where the modal is one. */
  tone?: PanelTone;
  /** Where the portal goes. Defaults to `document.body`. */
  container?: HTMLElement | null;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  /** The control the caret should start on, where it is not the first one. */
  initialFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

/**
 * Where each open dialog's focus goes back to, by its content element: what
 * had focus when it opened, and — when that was inside another dialog, as a
 * dialog opened from the command palette — where that dialog's focus would
 * have gone (v47 review: the palette's input was gone by the time the dialog
 * closed, and Escape left the focus on BODY).
 */
interface FocusReturn {
  opener: HTMLElement | null;
  fallback: HTMLElement | null;
}
const focusReturns = new WeakMap<Element, FocusReturn>();

/** Where the dialog that closed last would have sent the focus. */
let lastClosedReturn: HTMLElement | null = null;

function returnTarget(entry: FocusReturn | undefined): HTMLElement | null {
  if (!entry) return null;
  if (entry.opener?.isConnected && entry.opener !== document.body) return entry.opener;
  return entry.fallback?.isConnected ? entry.fallback : null;
}

export function Modal({
  open,
  onClose,
  modal = true,
  overlayClassName,
  className,
  tone,
  container,
  ariaLabel,
  ariaLabelledBy,
  initialFocus,
  children,
}: ModalProps) {
  const returnRef = useRef<FocusReturn>({ opener: null, fallback: null });

  useEffect(() => {
    if (!open) return;
    // A dialog a palette command opens in the same moment finds the reader here.
    return () => {
      lastClosedReturn = returnTarget(returnRef.current);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !modal) return;
    const token = openOverlay();
    const layer = pushOverlayLayer();
    return () => {
      closeOverlay(token);
      popOverlayLayer(layer);
    };
  }, [open, modal]);

  return (
    <Dialog.Root
      open={open}
      modal={modal}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal container={container ?? undefined}>
        <div className={overlayClassName} data-state={open ? "open" : "closed"}>
          {modal && <Dialog.Overlay className="modal-scrim" />}
          <Dialog.Content
            asChild
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            onEscapeKeyDown={(event) => {
              if (isImeComposing(event)) event.preventDefault();
            }}
            onInteractOutside={(event) => {
              if (!modal) event.preventDefault();
            }}
            onOpenAutoFocus={(event) => {
              const opener = document.activeElement as HTMLElement | null;
              const host = opener?.closest?.('[role="dialog"]');
              // Opened from inside a dialog, or once it had already gone (focus on BODY).
              const fallback =
                (host ? returnTarget(focusReturns.get(host)) : null) ??
                (!opener || opener === document.body || host ? lastClosedReturn : null);
              returnRef.current = { opener, fallback };
              if (event.target instanceof Element) focusReturns.set(event.target, returnRef.current);
              if (initialFocus?.current) {
                event.preventDefault();
                initialFocus.current.focus();
              }
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              // Focus already moved on — into the dialog a palette command
              // opened — stays where it is.
              const active = document.activeElement;
              if (active && active !== document.body && active.isConnected) return;
              returnTarget(returnRef.current)?.focus?.();
            }}
          >
            {tone ? (
              <Panel tone={tone} className={className}>
                {children}
              </Panel>
            ) : (
              <div className={className}>{children}</div>
            )}
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
