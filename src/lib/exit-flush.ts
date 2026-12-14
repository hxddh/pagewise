/**
 * Saving before the app goes away (46.0).
 *
 * Closing the window stops a running answer and flushes the chat, the record,
 * marks, the index and OCR before it lets go (useWorkbench). An in-place
 * update restarts the app without closing the window, so it asks for the same
 * flush here first. The workbench registers it; `reason` picks what the reader
 * is told when writes are still failing.
 */
export type ExitReason = "close" | "update";
type Flush = (reason: ExitReason) => Promise<boolean>;

let registered: Flush | null = null;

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
