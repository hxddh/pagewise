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

/**
 * Fetch them, and the document runtime, once the app is idle after boot, so
 * the first open renders them directly and waits on no chunk (47.0).
 */
export function warmPanels(): void {
  const run = () => {
    void Workspace.preload().catch(() => {});
    void PreviewPane.preload().catch(() => {});
    void ChatPanel.preload().catch(() => {});
    void loadDocumentRuntime().catch(() => {});
  };
  if (typeof globalThis.requestIdleCallback === "function") {
    globalThis.requestIdleCallback(run, { timeout: 1500 });
  } else {
    globalThis.setTimeout(run, 300);
  }
}
