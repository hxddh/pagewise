import type { ReactNode, RefObject } from "react";
import { readingOn, subscribeReadingOn } from "../../lib/read-on";
import { startTransition, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDown } from "lucide-react";
import type { UIMessage } from "ai";
import { useI18n } from "../../i18n";
import { useFlipRows } from "../../hooks/useFlipRows";
import {
  findLastMessage,
  getInFlightAssistantMessage,
  hasSubstantialAnswerText,
} from "../../lib/messages-utils";
import { subscribeWaitingSteer, waitingSteer } from "../../lib/agent-steering";
import { shownWords } from "../../lib/asked-task";
import { splitQuote } from "../../lib/quoted-draft";
import { followAnswer } from "../../lib/follow-answer";
import type { VerifiedSentence } from "../../lib/answer-sentences";
import { Button } from "../../components/ui/Button";
import { MessageRow } from "./MessageRow";

export interface MessageListProps {
  /** The document the conversation is about. */
  path?: string;
  messages: UIMessage[];
  /** Chat history is being read from disk. */
  chatLoading: boolean;
  /** A stream is open (status streaming/submitted). */
  busy: boolean;
  /** Any run at all, including the pre-stream send phase. */
  agentBusy: boolean;
  /** The newest answer is settling after a run (tool outputs being pruned). */
  settling: boolean;
  /** The run's activity line, already translated. */
  activity: string | null;
  /** Anything running: the rows' edit affordances stand down while true. */
  interactionBusy: boolean;
  /** The scroller. Shared with the panel: conversation keys and the send
   *  state machine both read the same "is the reader at the tail" flag. */
  listRef: RefObject<HTMLDivElement | null>;
  stickToBottomRef: RefObject<boolean>;
  /** Scroll to and focus this turn — a record entry pointing back at an answer. */
  reveal: { id: string; nonce: number } | null;
  /** It has been shown: a list drawn again later must not go back to it. */
  onRevealed?: () => void;
  /** Regenerate is available at all (an answer exists and a handler was given). */
  canRegenerate: boolean;
  onRegenerate: (readAll?: boolean) => void;
  onKeep?: (claim: string, pages: number[], source: { body: string; messageId: string }) => void;
  onKeepVerified?: (sentences: VerifiedSentence[], messageId: string) => void;
  onEdit?: (messageId: string, text: string) => Promise<boolean>;
  readEditError: () => string | undefined;
  /** Drawn in place of the rows when the conversation is empty. */
  empty: ReactNode;
}

/**
 * The transcript: which turn is newest, which answer is still being written,
 * whether the activity line should show yet, and where a record entry points
 * back to. The scroll container is passed in — the panel's Alt+Up/Down and the
 * follow-the-tail flag live on it.
 */
/**
 * Turns drawn first when a long conversation opens (46.0); the older ones
 * follow in slices. Opening 100 turns drew every answer before the
 * panel showed anything, and the reader opens at the newest. More than a tall
 * panel shows; 24 until 48.0, whose drawing held the page itself back 120 ms.
 */
export const FIRST_TURNS = 10;

export function MessageList({
  path,
  messages,
  chatLoading,
  busy,
  agentBusy,
  settling,
  activity,
  interactionBusy,
  listRef,
  stickToBottomRef,
  reveal,
  onRevealed,
  canRegenerate,
  onRegenerate,
  onKeep,
  onKeepVerified,
  onEdit,
  readEditError,
  empty,
}: MessageListProps) {
  const { t } = useI18n();
  const said = useSyncExternalStore(subscribeWaitingSteer, waitingSteer);
  const reading = useSyncExternalStore(subscribeReadingOn, readingOn) !== null;

  // Which conversation is shown, and whether all of it is drawn yet: decided
  // when a conversation first appears (its first turn's id), so one that grows
  // past FIRST_TURNS while the reader is in it never hides its older turns.
  const headId = messages[0]?.id;
  const [drawn, setDrawn] = useState(() => ({ head: headId, all: messages.length <= FIRST_TURNS }));
  if (drawn.head !== headId) setDrawn({ head: headId, all: messages.length <= FIRST_TURNS });
  const drawFrom = drawn.all ? 0 : Math.max(0, messages.length - FIRST_TURNS);
  useEffect(() => {
    if (drawn.all) return;
    // A transition: the hundred answers are drawn in slices, and the page being
    // painted, typing and scrolling go first — so it need not wait for idle.
    const frame = requestAnimationFrame(() =>
      startTransition(() => setDrawn((d) => (d.head === headId ? { head: headId, all: true } : d))),
    );
    return () => cancelAnimationFrame(frame);
  }, [drawn.all, headId]);

  const lastAssistant = useMemo(
    () => findLastMessage(messages, (m) => m.role === "assistant"),
    [messages],
  );
  const lastUser = useMemo(() => findLastMessage(messages, (m) => m.role === "user"), [messages]);
  const inFlight = useMemo(() => getInFlightAssistantMessage(messages, busy), [messages, busy]);
  // The activity line belongs to the answer that is still mostly empty.
  const showProgress = busy && !hasSubstantialAnswerText(inFlight);

  // Answer insertion (19.0): keyed on the ordered list of message IDs rather
  // than the `messages` reference so 6ms streaming token deltas inside the last
  // message never trigger synchronous `offsetTop` layout thrashing in `useLayoutEffect`.
  const flipKey = useMemo(() => messages.map((m) => m.id).join("\n"), [messages]);
  useFlipRows(listRef, "[data-message-id]", flipKey);

  const lastTopRef = useRef(0);
  const onScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Only going up leaves the end (56.0): the event of our own scroll comes when more is written already.
    if (distance < 48) stickToBottomRef.current = true;
    else if (el.scrollTop < lastTopRef.current) stickToBottomRef.current = false;
    lastTopRef.current = el.scrollTop;
  }, [listRef, stickToBottomRef]);

  // The question whose answer was written while this list showed it. One opened again starts at its end.
  const askedRef = useRef<string | null>(null);
  const follow = useEffectEvent(() => {
    const el = listRef.current;
    if (!el) return;
    if (busy && lastUser && askedRef.current !== lastUser.id) {
      // The run starts a render before its question is in the list, and the one before it lets go again.
      askedRef.current = lastUser.id;
      stickToBottomRef.current = true;
    }
    if (!stickToBottomRef.current) return;
    stickToBottomRef.current = followAnswer(el, askedRef.current === lastUser?.id ? askedRef.current : null);
  });
  useEffect(() => {
    follow();
  }, [messages, busy, activity, drawn.all]);

  useEffect(() => {
    if (!busy) return;
    const el = listRef.current;
    const tail = el?.lastElementChild;
    if (!el || !tail || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => follow());
    ro.observe(tail);
    return () => {
      ro.disconnect();
    };
  }, [busy, messages.length, listRef]);

  // A turn the record points back at may be one not drawn yet. A boolean, not
  // the message list, is what the reveal waits on: with the list as a
  // dependency every new token replayed a reveal already done, pulling the
  // reader back from the answer they were reading (#242).
  // All of it is drawn first, not only down to that turn: the older ones arriving
  // above it moved it off screen where the webview keeps no scroll anchor (48.0).
  const revealUndrawn = reveal !== null && !drawn.all;
  const revealed = useEffectEvent(() => onRevealed?.());
  useEffect(() => {
    if (!reveal) return;
    const id = reveal.id;
    if (revealUndrawn) {
      setDrawn({ head: headId, all: true });
      return;
    }
    const frame = requestAnimationFrame(() => {
      const row = listRef.current?.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(id)}"]`,
      );
      revealed();
      if (!row) return;
      row.scrollIntoView({ block: "center" });
      row.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [reveal, listRef, revealUndrawn, headId]);

  return (
    <>
      <div className="messages messages-panel" ref={listRef} onScroll={onScroll}>
        {chatLoading && (
          <div className="chat-loading chat-loading-overlay" aria-live="polite">
            <span className="preview-loading-spinner" aria-hidden />
            {t("agent.loadingHistory")}
          </div>
        )}
        {!chatLoading && messages.length === 0 ? (
          empty
        ) : (
          <>
            {(drawFrom > 0 ? messages.slice(drawFrom) : messages).map((m) => {
              const isInFlight = busy && m.id === inFlight?.id;
              return (
                <MessageRow
                  key={m.id}
                  path={path}
                  message={m}
                  live={isInFlight}
                  settling={settling && m.id === lastAssistant?.id && !busy}
                  activity={
                    isInFlight && showProgress ? (activity ?? t("agent.thinking")) : null
                  }
                  canRegenerate={
                    !busy && m.id === lastAssistant?.id && !!lastUser && canRegenerate
                  }
                  onRegenerate={onRegenerate}
                  onKeep={onKeep}
                  onKeepVerified={onKeepVerified}
                  onEdit={
                    onEdit && !interactionBusy && m.id === lastUser?.id
                      ? onEdit
                      : undefined
                  }
                  readEditError={readEditError}
                  interactionBusy={interactionBusy}
                />
              );
            })}
            {/* Said to the run and not taken yet (58.0): it goes into the answer at this very place once it is. */}
            {agentBusy &&
              said.map((text, i) => (
                <p key={i} className="message-steer" role="status">
                  <span className="message-steer-label">{t("agent.steerSaid")}</span> {splitQuote(shownWords(text, t)).rest}
                </p>
              ))}
            {agentBusy && !inFlight && (
              <div className="message assistant message-in-progress" aria-live="polite">
                {reading ? (
                  <div className="tool-fold tool-fold-summary">
                    <span className="tool-dot running" aria-hidden />
                    <span className="tool-fold-label">{activity}</span>
                  </div>
                ) : (
                  <p className="agent-generating-line message-inline-progress">
                    <span className="typing-dots" aria-hidden>
                      <span />
                      <span />
                      <span />
                    </span>
                    {activity ?? t("agent.thinking")}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {busy && messages.length > 0 && (
        <JumpToBottomButton turns={messages.length} listRef={listRef} stickToBottomRef={stickToBottomRef} />
      )}
    </>
  );
}

/**
 * Out-of-flow scroll-observer pill toggled via GPU opacity so scrolling a
 * 200-turn `.messages` flex column never triggers a flex-container reflow (29.0).
 */
function JumpToBottomButton({
  turns,
  listRef,
  stickToBottomRef,
}: {
  turns: number;
  listRef: RefObject<HTMLDivElement | null>;
  stickToBottomRef: RefObject<boolean>;
}) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    let timer = 0;
    const onScroll = () => {
      if (timer !== 0) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = 0;
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
        const shouldShow = distance >= 120;
        setVisible((prev) => (prev === shouldShow ? prev : shouldShow));
      }, 120);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    // An answer that is written on below the view moves nothing in it (56.0): the way down shows all the same.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => timer === 0 && onScroll());
    if (el.lastElementChild) ro?.observe(el.lastElementChild);
    return () => {
      if (timer !== 0) window.clearTimeout(timer);
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [listRef, turns]);

  return (
    <Button
      variant="secondary"
      size="sm"
      icon
      className="messages-jump-bottom"
      data-visible={visible ? "true" : undefined}
      tabIndex={visible ? 0 : -1}
      aria-hidden={!visible}
      title={t("agent.scrollToBottom")}
      aria-label={t("agent.scrollToBottom")}
      onClick={() => {
        stickToBottomRef.current = true;
        setVisible(false);
        const el = listRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      }}
    >
      <ArrowDown size={14} />
    </Button>
  );
}
