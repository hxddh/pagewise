/**
 * `reader-context.json`: what belongs to the reader rather than to a document
 * — saved checklists (v44) and the reader's notes (45.0).
 *
 * One handle for the file, shared by both. A store handle holds the whole file
 * in memory and writes all of it back, so two handles on one file would each
 * write back the other's keys as they were when it last read them.
 */
import { createAtomicStore } from "./atomic-store";
import { createStoreRuntime } from "./json-store";

export const readerContextStore = createStoreRuntime(() => createAtomicStore("reader-context.json"));
