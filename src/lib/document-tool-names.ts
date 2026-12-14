/**
 * The assistant's tools (v33; seven since 46.0, with `export`): few, orthogonal, each a capability rather
 * than a strategy. Reading is one tool whatever the span; the record is one
 * tool whether it adds or corrects; `look` and `show` are the two that cross
 * into the page itself — the image, and the reader's view.
 */
export const READ_TOOL = "read" as const;
export const SEARCH_TOOL = "search" as const;
export const OUTLINE_TOOL = "outline" as const;
export const LOOK_TOOL = "look" as const;
export const SHOW_TOOL = "show" as const;
export const RECORD_TOOL = "record" as const;
/** 46.0: the record as a file, through the reader's own save dialog. */
export const EXPORT_TOOL = "export" as const;

export const DOCUMENT_TOOL_NAMES = [
  READ_TOOL,
  SEARCH_TOOL,
  OUTLINE_TOOL,
  LOOK_TOOL,
  SHOW_TOOL,
  RECORD_TOOL,
  EXPORT_TOOL,
] as const;

export type DocumentToolName = (typeof DOCUMENT_TOOL_NAMES)[number];

/**
 * Results that can be shortened in history: page text is in the cache and a
 * search re-runs locally, so dropping either costs nothing but a re-read. `look`
 * is absent — what it saw cost a vision call or an image — and `show` and
 * `record` results are already a few fields.
 */
export const PRUNE_DOCUMENT_TOOLS: ReadonlySet<DocumentToolName> = new Set([
  READ_TOOL,
  SEARCH_TOOL,
  OUTLINE_TOOL,
]);
