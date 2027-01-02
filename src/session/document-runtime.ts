/**
 * What a document needs once one is open (47.0): the loader, the PDF engine,
 * the record and marks stores, OCR and the background reading. Until then the
 * welcome screen has no use for any of it, so it leaves the cold-boot bundle
 * and is fetched when a file is picked (or once the app is idle, by
 * `warmPanels`). `runtime.ts` loads it; nothing on the cold path imports it.
 */
import { saveChat as persist } from "../chat/persist";
import { followMarks } from "../document/mark-moves";
import { recordKept } from "../lib/document-record";

export { commitLoadedDocument, loadDocument, waitForDocumentExtraction } from "../lib/load-document";
export { flushMarks, getMarks, loadMarks } from "../lib/mark-store";
export {
  checkRecord,
  declineRecord,
  followContent,
  lostRecord,
  recordOpened,
  replacedRecord,
  settleRecord,
  takeRecord,
} from "../lib/document-record";
export { evidenceSettled, restoreEvidence } from "../lib/evidence-roundtrip";
export { activeFindings, flushFindings, getFindings, loadFindings, subscribeFindings } from "../lib/finding-store";
export { subscribeMarks } from "../lib/mark-store";
export { clearSearchFoldCache } from "../lib/document-search";
export { flushIndexStore, forgetIndexIdentity } from "../lib/index-store";
export { configureOcr, flushOcrService, forgetOcr, ocrEnabled, restoreOcr } from "../lib/ocr/ocr-service";
export { forgetFigureText } from "../lib/ocr/figure-text";
export { loadPrewarmPlacements as prewarmPlacements } from "../lib/finding-anchor-cache";
export { trustedFindings } from "../lib/agent-record-context";
export { TRUST_DOUBTFUL } from "../lib/finding-trust";
export { seedSampleFindings } from "../lib/playbooks";
export { clearPdfCache, pinPdfSnapshot } from "../lib/pdf";
export {
  cancelIndex,
  indexWholeDocument,
  pendingIndexPages,
  reindexDocument,
  scheduleIndex,
  setAgentScanCap,
  setAutoIndexCap,
} from "../document/index-queue";
export { createDocumentScope } from "../lib/document-scope";
export { clearEncrypted } from "../lib/clear-encrypted";
export { getVisionCallCount } from "../lib/usage-tracker";
export { restoreChecklistTask } from "../lib/checklist-task";
export { clearChat, loadChat, sweepChatFiles } from "../chat/persist";

/** A document asked about is one something is kept of (61.0). */
export async function saveChat(...args: Parameters<typeof persist>): Promise<void> {
  await persist(...args);
  void recordKept(args[0]);
}

// Marks follow their words into a new version of the file (55.0).
followMarks();
