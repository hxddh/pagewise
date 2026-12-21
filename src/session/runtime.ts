/**
 * The document runtime (`document-runtime.ts`), fetched once: on the first
 * open, or when the app is idle after boot. A caller with a document open can
 * read it synchronously through `documentRuntime()` — the open awaited it.
 *
 * The reading preferences are pushed into it, not pulled (the sweep budget is
 * read synchronously when pages are picked): set before it has loaded, they
 * are applied the moment it does.
 */
export type DocumentRuntime = typeof import("./document-runtime");

type RuntimePrefs = { autoIndexPages: number; agentScanPages: number; localOcr: boolean };

let loaded: DocumentRuntime | null = null;
let loading: Promise<DocumentRuntime> | null = null;
let prefs: RuntimePrefs | null = null;

function apply(rt: DocumentRuntime, p: RuntimePrefs): void {
  rt.setAutoIndexCap(p.autoIndexPages);
  rt.setAgentScanCap(p.agentScanPages);
  rt.configureOcr({ enabled: p.localOcr });
}

export function loadDocumentRuntime(): Promise<DocumentRuntime> {
  loading ??= import("./document-runtime").then(
    (rt) => {
      loaded = rt;
      if (prefs) apply(rt, prefs);
      return rt;
    },
    (e: unknown) => {
      // A failed fetch is retried by the next caller rather than remembered.
      loading = null;
      throw e;
    },
  );
  return loading;
}

/** The runtime if it has loaded; null before the first document or idle warm-up. */
export function documentRuntime(): DocumentRuntime | null {
  return loaded;
}

export function setRuntimePrefs(next: RuntimePrefs): void {
  prefs = next;
  if (loaded) apply(loaded, next);
}

/** How long the prune below waits for an idle moment at most. */
const PRUNE_IDLE_TIMEOUT_MS = 3_000;

/**
 * Forget the chats of documents no longer in the recents (`pruneOrphanedChats`),
 * once the app is idle (47.0.1). It lives in the runtime chunk, and asking for
 * it as soon as the recents were checked fetched that chunk — pdf.js, the
 * stores, OCR — in the welcome screen's first second, undoing the cold-boot split.
 */
export function pruneChatsWhenIdle(keepPaths: readonly string[]): void {
  const run = () => void loadDocumentRuntime().then((rt) => rt.pruneOrphanedChats([...keepPaths]), () => {});
  if (typeof globalThis.requestIdleCallback === "function") {
    globalThis.requestIdleCallback(run, { timeout: PRUNE_IDLE_TIMEOUT_MS });
  } else {
    globalThis.setTimeout(run, PRUNE_IDLE_TIMEOUT_MS);
  }
}
