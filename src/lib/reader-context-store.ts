/**
 * `reader-context.json`: what belongs to the reader rather than to a document
 * — saved checklists (v44) and the reader's notes (45.0).
 *
 * One handle for the file, shared by both. A store handle holds the whole file
 * in memory and writes all of it back, so two handles on one file would each
 * write back the other's keys as they were when it last read them.
 */
import { createAtomicStore, writeAnew } from "./atomic-store";
import { createStoreRuntime } from "./json-store";

const FILE = "reader-context.json";
const runtime = createStoreRuntime(() => createAtomicStore(FILE));

/** What is done under the lock begins a damaged file again when it has no good backup (61.0). */
export const readerContextStore: typeof runtime = {
  ...runtime,
  withStoreLock: (fn) => runtime.withStoreLock(() => writeAnew(FILE, runtime, fn)),
};
