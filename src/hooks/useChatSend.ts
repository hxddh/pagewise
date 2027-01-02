import { useCallback, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { AskedTask } from "../lib/asked-task";
import type { LoadedDocument } from "../lib/types";
import type { DocAgent, SendDocumentMessageOptions } from "./useDocAgent";

export interface SendOptions {
  /** The checklist or memo the text is the instructions of (59.0): what the conversation shows for it. */
  task?: AskedTask;
  /**
   * Called once it is known how the text goes — steered into the open run, or
   * sent as a new question — and only if it goes (47.1.0). A checklist launch
   * claims its run here: a click refused while a send is being prepared claims
   * nothing, and a launch whose steer found no run open yet (still starting)
   * is claimed as the new question it became. What it returns is run if the
   * new question is then not sent after all.
   */
  onDispatch?: (how: { steered: boolean }) => (() => void) | void;
  /**
   * False for a prompt the reader never typed (a checklist relay's next part):
   * the composer is neither cleared for it nor given it back when it fails.
   */
  fromComposer?: boolean;
}

export interface ChatSend {
  /** Attempt a send. True when the text left the composer. */
  send: (text: string, opts?: SendOptions) => Promise<boolean>;
  /** Regenerate the newest answer, reusing the page the reader is on now. */
  regenerate: (readAll?: boolean) => Promise<void>;
  /** The error's own button: goes on from what the failed answer had read. */
  retry: (readAll?: boolean) => Promise<void>;
}

export interface ChatSendDeps {
  doc: LoadedDocument | null;
  /** The page the reader is on. */
  page: number;
  agent: DocAgent;
  /** A stream is open; chatLoading means a correction cannot be steered yet;
   *  interactionBusy refuses a send that is not a steer. */
  busy: boolean;
  chatLoading: boolean;
  interactionBusy: boolean;
  hasApiKey: boolean;
  onConfigureApi: () => void;
  onComposerDraftChange: (value: string) => void;
  /** The composer's current text, so a failed send is only restored when the
   *  reader has not typed something newer. */
  readDraft: () => string;
  /** Cleared when a send goes: the reader is looking at the tail again. */
  stickToBottomRef: RefObject<boolean>;
}

/**
 * Sending, and handing a correction to the run already going.
 *
 * Sending during a run steers it rather than being refused. Until 7.6 that
 * meant stopping the run and starting another — its cost was understated:
 * page text is free to re-read from the local cache and is billed again as
 * tokens the moment it re-enters a fresh context. The restart path survives
 * for the cases injection cannot serve: no run to inject into, or a run whose
 * remaining steps have run out.
 */
export function useChatSend({
  doc,
  page,
  agent,
  busy,
  chatLoading,
  interactionBusy,
  hasApiKey,
  onConfigureApi,
  onComposerDraftChange,
  readDraft,
  stickToBottomRef,
}: ChatSendDeps): ChatSend {
  // MessageAssistantFooter's memo comparator intentionally ignores
  // onRegenerate, so a footer already rendered can hold an older closure.
  // Reading the page through refs makes Regenerate use the page the reader is on.
  const pageRef = useRef(page);
  // Copied after commit, not during render, so the compiler keeps this hook (42.x).
  useLayoutEffect(() => {
    pageRef.current = page;
  });

  const send = useCallback(
    async (text: string, opts?: SendOptions): Promise<boolean> => {
      const fromComposer = opts?.fromComposer !== false;
      const steering = busy && !chatLoading;
      if (interactionBusy && !steering) return false;
      if (steering && !hasApiKey) {
        onConfigureApi();
        return false;
      }
      if (steering && doc) {
        // The run takes the note at its next step and records it where it did;
        // one it does not take comes back to the composer (agent-steering.ts).
        if (agent.run.steer(text, page)) {
          opts?.onDispatch?.({ steered: true });
          if (fromComposer) onComposerDraftChange("");
          stickToBottomRef.current = true;
          return true;
        }
        // No run open to take it yet (still starting): fall through to the
        // restart path rather than dropping what was typed.
      }
      // Only a missing API key is a hard blocker; tool-capability is a
      // heuristic guess, so the provider surfaces the real error instead.
      if (!hasApiKey) {
        onConfigureApi();
        return false;
      }
      if (!doc) return false;
      if (steering) {
        const idle = await agent.run.waitForIdle();
        if (!idle) return false;
      }
      stickToBottomRef.current = true;
      if (fromComposer) onComposerDraftChange("");
      let asked = false;
      const payload: SendDocumentMessageOptions = {
        text,
        task: opts?.task,
        onAsked: () => {
          asked = true;
        },
        path: doc.path,
        docName: doc.name,
        docKind: doc.kind,
        viewingPage: page,
        totalPages: doc.totalPages,
      };
      const undo = opts?.onDispatch?.({ steered: false });
      try {
        const sent = await agent.run.send(payload);
        if (!sent) undo?.();
        // Text that never went comes back, unless a newer draft exists. Once asked, the question
        // stands in the transcript with Retry under it (51.0: it used to be in both places).
        if (!sent && !asked && fromComposer && !readDraft()) onComposerDraftChange(text);
        return sent;
      } catch {
        undo?.();
        if (!asked && fromComposer && !readDraft()) onComposerDraftChange(text);
        return false;
      }
    },
    [
      busy,
      chatLoading,
      interactionBusy,
      hasApiKey,
      onConfigureApi,
      doc,
      agent,
      page,
      onComposerDraftChange,
      readDraft,
      stickToBottomRef,
    ],
  );

  const askAgain = useCallback(async (how: "regenerate" | "retry", readAll?: boolean) => {
    if (!doc || interactionBusy) return;
    // Tool-capability is a heuristic; only a missing key hard-blocks (see send).
    if (!hasApiKey) {
      onConfigureApi();
      return;
    }
    stickToBottomRef.current = true;
    await agent.run[how]({
      path: doc.path,
      docName: doc.name,
      docKind: doc.kind,
      viewingPage: pageRef.current,
      totalPages: doc.totalPages,
      ...(readAll ? { readAll } : {}),
    });
  }, [doc, agent, interactionBusy, hasApiKey, onConfigureApi, stickToBottomRef]);

  const regenerate = useCallback((readAll?: boolean) => askAgain("regenerate", readAll), [askAgain]);
  const retry = useCallback((readAll?: boolean) => askAgain("retry", readAll), [askAgain]);
  return { send, regenerate, retry };
}
