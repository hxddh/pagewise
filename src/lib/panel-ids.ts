/**
 * The ids a tab strip names its panels by (`aria-controls`, v47 review). The
 * strip and the panel live in different components, so the id lives here.
 */
/** The assistant column: Chat and Record switch its contents in place. */
export const ASSISTANT_PANEL_ID = "assistant-panel";

/** The page sidebar's two panels. */
export const SIDEBAR_PANEL_IDS = { pages: "preview-sidebar-pages", outline: "preview-sidebar-outline" } as const;
