/**
 * The reader's evidence, written into a copy of the PDF (14.1).
 *
 * Two things are written, and only where they can be put on the page:
 *
 *   - **Findings whose wording was found on their page**, or that the reader
 *     confirmed and whose wording was found. Each becomes a highlight over
 *     the quoted words, with the claim as its note. A finding whose wording
 *     was not found has nowhere to go — and a highlight is a claim that the
 *     words are here, which is exactly what could not be shown.
 *   - **The reader's own marks**, with their notes: highlights over words,
 *     outlines around regions. Marks made on an earlier version of the file
 *     are left out; their rectangles belong to a page that has changed.
 *
 * Placement is re-derived, never stored (see `finding-anchors.ts`), so what is
 * written is where the words are in the file as it is now.
 */
import { invoke } from "@tauri-apps/api/core";
import { pickSavePath } from "./allowed-paths";
import { docCache } from "./doc-cache";
import { FINDING_RGB, MARK_RGB } from "./evidence-colors";
import { PAGEWISE_AUTHOR } from "./pdf-annotations";
import { placeFinding, type FindingAnchor, type FindingPlacement } from "./finding-anchors";
import { joinedLines, quotedParts } from "./quote-rect";
import type { Finding } from "./finding-store";
import type { Trust } from "./finding-trust";
import type { Mark } from "./mark-store";
import type { PdfRect } from "./types";

export interface AnnotationOut {
  kind: "highlight" | "square";
  id: string;
  page: number;
  rects: PdfRect[];
  /** "pdf": absolute, bottom-left (located text). "view": offset from the visible box, top-left (marks). */
  frame: "pdf" | "view";
  contents: string;
  author: string;
  subject: string;
  color: [number, number, number];
}

export interface AnnotationLabels {
  /** The author written on findings. */
  assistant: string;
  /** The author written on the reader's marks and kept answers. */
  reader: string;
  finding: string;
  mark: string;
  /** Appended to a finding's claim: how it was checked. */
  foundOnPage: (page: number) => string;
  confirmed: string;
}

/** Trust states whose wording is on the page, and so can be highlighted. */
const WRITABLE: ReadonlySet<Trust> = new Set(["located", "confirmed"]);

export function findingAnnotations(
  entries: ReadonlyArray<{ finding: Finding; trust: Trust }>,
  placements: ReadonlyMap<string, FindingPlacement>,
  labels: AnnotationLabels,
): AnnotationOut[] {
  const out: AnnotationOut[] = [];
  for (const { finding, trust } of entries) {
    if (!WRITABLE.has(trust)) continue;
    const placement = placements.get(finding.id);
    // The wording is on the page either way. A doubted number stops the
    // machine vouching for it, not the reader who checked it (16.0, B16).
    const placed = placement?.status === "located" || (trust === "confirmed" && placement?.status === "mismatch");
    if (!placement || !placed) continue;
    const { page, rects, secondPage } = placement.anchor;
    const how = trust === "confirmed" ? labels.confirmed : labels.foundOnPage(page);
    // Every author carries PageWise, so a reopened export knows its own (Codex on #208).
    const author = finding.author === "reader" ? `${labels.reader} · ${PAGEWISE_AUTHOR}` : labels.assistant;
    const contents = `${finding.claim}\n\n${how}`;
    out.push({
      kind: "highlight",
      id: `f-${finding.id}`,
      page,
      rects,
      frame: "pdf",
      contents,
      author,
      subject: labels.finding,
      color: FINDING_RGB,
    });
    if (secondPage && secondPage.rects.length > 0) {
      const secondHow =
        trust === "confirmed" ? labels.confirmed : labels.foundOnPage(secondPage.page);
      out.push({
        kind: "highlight",
        id: `f-${finding.id}-p${secondPage.page}`,
        page: secondPage.page,
        rects: secondPage.rects,
        frame: "pdf",
        contents: `${finding.claim}\n\n${secondHow}`,
        author,
        subject: labels.finding,
        color: FINDING_RGB,
      });
    }
  }
  return out;
}

/** A mark whose words this version of the file does not surely have would be written over others. An empty stamp never makes anything stale. */
const onOtherWords = (m: Mark, stamp: string) => Boolean(stamp && m.stamp && m.stamp !== stamp);

/** How many marks a copy of this version goes without (55.0). */
export const marksLeftOut = (marks: readonly Mark[], stamp: string): number => marks.filter((m) => onOtherWords(m, stamp)).length;

export function markAnnotations(marks: readonly Mark[], stamp: string, labels: AnnotationLabels): AnnotationOut[] {
  return marks
    .filter((m) => !onOtherWords(m, stamp))
    .filter((m) => m.rects.length > 0)
    .map((m) => ({
      kind: m.kind === "region" ? ("square" as const) : ("highlight" as const),
      id: `m-${m.id}`,
      page: m.page,
      rects: joinedLines(m.rects),
      frame: "view" as const,
      contents: m.note,
      // pdf.js exposes neither /NM nor /Subj, only /T: the author is how a reopened export knows its own (v32).
      // One the assistant left with `show` is signed, and coloured, as its own (51.0).
      author: m.origin === "assistant" ? labels.assistant : `${labels.reader} · ${PAGEWISE_AUTHOR}`,
      subject: labels.mark,
      color: m.color ? MARK_RGB[m.color] : m.origin === "assistant" ? FINDING_RGB : MARK_RGB.yellow,
    }));
}

/** Over the words and not their lines (55.0). What is written lies on them by estimate: the page may never have been drawn. */
export async function quotedAnchor(path: string, anchor: FindingAnchor): Promise<FindingAnchor> {
  const { page, secondPage } = anchor;
  return {
    ...anchor,
    rects: await quotedParts(path, page, anchor.rects),
    ...(secondPage ? { secondPage: { page: secondPage.page, rects: await quotedParts(path, secondPage.page, secondPage.rects) } } : {}),
  };
}

/** Everything writable for this document, placements resolved against the file as it is. */
export async function evidenceAnnotations(
  path: string,
  stamp: string,
  entries: ReadonlyArray<{ finding: Finding; trust: Trust }>,
  marks: readonly Mark[],
  labels: AnnotationLabels,
): Promise<AnnotationOut[]> {
  const placements = new Map<string, FindingPlacement>();
  await Promise.all(
    entries
      .filter((e) => WRITABLE.has(e.trust))
      .map(async ({ finding }) => {
        const placement = await placeFinding(path, finding).catch(() => ({ status: "unreadable" as const }));
        placements.set(finding.id, "anchor" in placement ? { ...placement, anchor: await quotedAnchor(path, placement.anchor) } : placement);
      }),
  );
  return [...findingAnnotations(entries, placements, labels), ...markAnnotations(marks, stamp, labels)];
}

export async function saveAnnotatedPdfWithPath(
  path: string,
  annotations: readonly AnnotationOut[],
  defaultName: string,
  filterName: string,
  snapshotStamp?: string,
  /** An earlier export's annotations could not be read back as marks: they stay in the copy (52.0). */
  keepEarlier = false,
): Promise<{ count: number; path: string } | null> {
  // Capture the snapshot stamp BEFORE awaiting the save dialog so an external
  // hot-reload while the dialog is open cannot pair old coordinates with a new stamp (30.0).
  const expectedStamp = snapshotStamp !== undefined ? snapshotStamp : docCache.get(path)?.stamp;
  const out = await pickSavePath(defaultName, filterName, ["pdf"]);
  if (!out) return null;
  const count = await invoke<number>("export_annotated_pdf", {
    path,
    outPath: out,
    annotations,
    ...(expectedStamp ? { expectedStamp } : {}),
    ...(keepEarlier ? { keepEarlier } : {}),
  });
  return { count, path: out };
}
