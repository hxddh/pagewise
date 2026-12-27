import { lazy } from "react";
import { afterFirstPaint } from "./lib/after-first-paint";
import { preloadable } from "./lib/preloadable";
import { loadDocumentRuntime } from "./session/runtime";

/**
 * The two panels the reader waits on, split from the boot chunk and shared by
 * App (which renders them) and the session (which warms the document view as
 * soon as a file is picked). See `preloadable` for why they are not `React.lazy`.
 */
export const PreviewPane = preloadable(() =>
  import("./features/preview/PreviewPane").then((m) => m.PreviewPane),
);
export const ChatPanel = preloadable(() => import("./pages/ChatPanel").then((m) => m.ChatPanel));
/** The open document's columns and the state only they read (47.0); see `Workspace`. */
export const Workspace = preloadable(() => import("./components/Workspace").then((m) => m.Workspace));
/** What the app may have to ask, mounted after the first screen (55.0). */
export const AppDialogs = lazy(() => import("./components/overlays/AppDialogs").then((m) => ({ default: m.AppDialogs })));

/**
 * Fetch them, and the document runtime, right after the first frame, so the
 * first open renders them directly and waits on no chunk (47.0, 48.0). The
 * assistant's panel last: the page is what the reader opened the file for.
 */
export function warmPanels(): void {
  afterFirstPaint(() => {
    void Promise.allSettled([Workspace.preload(), PreviewPane.preload(), loadDocumentRuntime()]).then(() =>
      ChatPanel.preload().catch(() => {}),
    );
  });
}
