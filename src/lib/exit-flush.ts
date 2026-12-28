/**
 * Saving before the app goes away (46.0).
 *
 * Closing the window stops a running answer and flushes the chat, the record,
 * marks, the index and OCR before it lets go (useWorkbench). An in-place
 * update restarts the app without closing the window, so it asks for the same
 * flush here first. The workbench registers it; `reason` picks what the reader
 * is told when writes are still failing.
 *
 * What is still being typed in a box is in no store yet (56.0): the box hands
 * it over here before anything is flushed.
 */
export type ExitReason = "close" | "update";
type Flush = (reason: ExitReason) => Promise<boolean>;

let registered: Flush | null = null;

const typing = new Set<() => unknown>();

/** `save` puts a box's unsaved words in their store, at once or when its promise resolves. */
export function onTakeTyped(save: () => unknown): () => void {
  typing.add(save);
  return () => void typing.delete(save);
}

/** Have every open box save what is typed in it. The marks' stores have it when this returns, the others when it resolves. */
export function takeTyped(): Promise<unknown> {
  return Promise.allSettled([...typing].map((save) => save()));
}

export function registerExitFlush(flush: Flush): () => void {
  registered = flush;
  return () => {
    if (registered === flush) registered = null;
  };
}

/** Stop and save everything; false while some write still fails. */
export function flushBeforeExit(reason: ExitReason): Promise<boolean> {
  return registered ? registered(reason) : Promise.resolve(true);
}
