/**
 * The assistant's way to the exports the reader has (46.0).
 *
 * The `export` tool cannot write a file. It asks the app to run the same export
 * the reader starts from the Export dialog, and that export opens the system
 * save dialog: the reader chooses where, or cancels. What the tool gets back is
 * only how that went. The app registers the exporter (useWorkbench); with none
 * registered (a test, the moment before the app is up) the tool says so.
 */
export type ExportKind = "report" | "annotated_pdf";

/**
 * How an export ended:
 * - `saved`: the reader chose a place and the file was written.
 * - `cancelled`: the reader closed the save dialog.
 * - `nothing`: there was nothing to write (no findings or marks).
 * - `unavailable`: this document cannot be exported that way.
 * - `failed`: the write itself failed.
 */
export type ExportOutcome = "saved" | "cancelled" | "nothing" | "unavailable" | "failed";

type Exporter = (kind: ExportKind, options: { includeText: boolean }) => Promise<ExportOutcome>;

let exporter: Exporter | null = null;

/** Set by the app; returns the unregister. */
export function registerExporter(fn: Exporter): () => void {
  exporter = fn;
  return () => {
    if (exporter === fn) exporter = null;
  };
}

export async function runExport(kind: ExportKind, options: { includeText: boolean }): Promise<ExportOutcome> {
  if (!exporter) return "unavailable";
  try {
    return await exporter(kind, options);
  } catch {
    return "failed";
  }
}
