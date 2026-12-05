import { invokeCmd } from "./invoke-cmd";

/**
 * Print (39.0): the open PDF goes to the system's own viewer, which prints it
 * (`print_document_cmd`). No print surface of PageWise's own: a viewer the
 * system already has does the dialog, page ranges and duplex properly.
 *
 * Resolves true once the viewer was asked to open the file; false with the
 * reason when it could not be (not a granted PDF, no viewer, the browser).
 */
export async function printDocument(path: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    await invokeCmd<void>("print_document_cmd", { path });
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
