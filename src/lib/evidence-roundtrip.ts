import { docCache } from "./doc-cache";
import { getFindings } from "./finding-store";
import { getMarks, importMarks, marksLoaded, type NewMark } from "./mark-store";
import { getPageGeometry } from "./pdf";
import type { PdfRect } from "./types";

/**
 * The "PDF with evidence" export, opened again (v32).
 *
 * The export writes the reader's marks and the record's located findings into a
 * copy as highlights and boxes, each tagged `pagewise-` (`annotate.rs`). Opened
 * again — by the reader, or by a colleague they sent it to — those used to be
 * dead paint: pdf.js drew them, and nothing could click, search or ask about
 * them, because the copy's content differs and no record follows it. Here they
 * come back as marks, with what was written on them as their note: clickable,
 * searchable, and read by the assistant like any mark.
 *
 * Only into a document with no work of its own, so an export is restored once
 * and never doubled over marks or findings already made on it. Both halves —
 * the stored marks and the scanned annotations — arrive asynchronously, so this
 * runs after each and acts when both are in.
 */
const restored = new Set<string>();

export async function restoreEvidence(path: string): Promise<number> {
  const doc = docCache.get(path);
  const notes = doc?.evidence;
  if (!doc || !notes || notes.length === 0 || !marksLoaded(path)) return 0;
  const key = `${path}\u0000${doc.stamp ?? ""}`;
  if (restored.has(key)) return 0;
  if (getMarks(path).length > 0 || getFindings(path).length > 0) return 0;
  restored.add(key);

  const inputs: NewMark[] = [];
  for (const note of notes) {
    const geometry = await getPageGeometry(path, note.page).catch(() => null);
    if (!geometry) continue;
    const [left, , , top] = geometry.view;
    // Annotations are absolute and bottom-left; marks are offsets from the visible box, top-left.
    const toView = (r: PdfRect): PdfRect => ({ x: r.x - left, y: top - (r.y + r.height), width: r.width, height: r.height });
    const rects = (note.rects && note.rects.length > 0 ? note.rects : [note.rect]).map(toView);
    inputs.push({
      page: note.page,
      rects,
      text: note.quoted,
      note: note.contents,
      stamp: doc.stamp ?? "",
      ...(note.subtype === "Square" ? { kind: "region" as const } : {}),
    });
  }
  // The document may have changed while geometry was read.
  if (docCache.get(path)?.stamp !== doc.stamp || getMarks(path).length > 0) return 0;
  return importMarks(path, inputs);
}

/** Test seam. */
export function __resetEvidenceRoundtripForTests(): void {
  restored.clear();
}
