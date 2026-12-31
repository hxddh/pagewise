import { tool } from "ai";
import { z } from "zod";
import * as R from "../reading";
import { citationRe, extractCitations } from "../../citations";
import { waitForDocumentExtraction } from "../../load-document";
import { placeFinding } from "../../finding-anchors";
import { checkTraceable, closedSince, onePassage } from "../finding-gate";
import { excerptAround } from "../../passage-excerpt";
import {
  addFinding,
  duplicateFinding,
  findingHandle,
  getFindings,
  readerOwns,
  withdrawFinding,
  resolveFindingId,
  reviseFinding,
  MAX_CLAIM_TEXT,
  MAX_EVIDENCE_TEXT,
} from "../../finding-store";

/**
 * The `record` tool (v33): the one tool that writes. It keeps what the
 * assistant established about the document — each claim with its pages and the
 * page's own words — so a later question need not read the same pages again,
 * and the reader can see and act on it. `replaces` corrects an earlier entry;
 * the old one stays, marked replaced, so being wrong leaves a trace.
 *
 * What comes back is the verdict on the evidence, checked against the page at
 * once: `located`, or `check` with what the passage reads. An entry whose evidence
 * is not on its page, or whose figures the page contradicts, is not written at all (finding-gate).
 *
 * Nothing is charged to the read budget: writing pulls nothing into context.
 *
 * 45.0: what the call does is said by `op` — add, replace or withdraw — and
 * `id` names the entry the last two act on. Until 45.0 the mode was inferred
 * from which of ten optional fields were present.
 */
export function createRecordTool() {
  return tool({
    description:
      "Keep what you established in the reader's record, with its pages and the page's exact words. " +
      "op replace corrects entry id (the old one stays, marked replaced); withdraw strikes out your own entry id.",
    inputSchema: z.object({
      op: z.enum(["add", "replace", "withdraw"]),
      id: z.string().min(1).optional(),
      pages: z.array(z.coerce.number().int().min(1)).min(1).optional().describe("Pages the claim comes from"),
      claim: z.string().min(1).max(MAX_CLAIM_TEXT).optional(),
      evidence: z
        .string()
        .max(MAX_EVIDENCE_TEXT)
        .optional()
        .describe("Exact words from those pages that support it (required when the page has text)"),
      why: z.string().max(MAX_CLAIM_TEXT).optional().describe("Why the entry was wrong"),
      group: z.string().max(64).optional().describe("Playbook section group"),
      key: z.string().max(80).optional().describe("Playbook field key"),
      verdict: z.enum(["ok", "risk", "missing", "info"]).optional(),
      value: z.string().max(160).optional().describe("Short value for the matrix view"),
    }),
    contextSchema: R.docToolContextSchema,
    execute: R.bindToolExecute(
      () => 0,
      async ({ op = "add", id, pages, claim, evidence: given, why, group, key, verdict, value }, options) => {
        const path = R.activeDocPath(options);
        // Copied out of the answer with its markers (58.0): they are not the page's words.
        const words = given && (given.replace(citationRe(), " ").replace(/ {2,}/g, " ").trim() || extractCitations(given).flatMap((c) => c.quote ?? []).join(" "));
        if (op !== "add" && id === undefined) return { recorded: false, reason: `pass the id of the entry to ${op}` };
        const withdraws = op === "withdraw" ? id : undefined;
        const replaces = op === "replace" ? id : undefined;
        if (withdraws !== undefined) {
          // Takes back one of the assistant's own entries: struck, not deleted (v44).
          const id = resolveFindingId(path, withdraws);
          const refused = id === null ? `no entry ${withdraws}` : withdrawFinding(path, id, why);
          return refused ? { recorded: false, reason: refused } : { withdrawn: findingHandle(id!) };
        }
        if (!pages || !claim) return { recorded: false, reason: "pass pages and claim" };
        // A document still in its fast first open has no text yet: the gate that checks the
        // evidence against the page would see an empty page (v34).
        await waitForDocumentExtraction(path);
        const doc = R.requireLoadedDoc(path);
        const outOfRange = R.pagesOutOfRange(pages, doc);
        if (outOfRange) {
          const holding = words ? R.pageHolding(path, words) : null;
          return { recorded: false, reason: holding === null ? outOfRange : `${outOfRange}; those words are on page ${holding}` };
        }

        const evidence = words && onePassage(path, pages, words);
        const target = replaces === undefined ? undefined : resolveFindingId(path, replaces);
        if (replaces !== undefined && target === null) return { recorded: false, reason: `no entry ${replaces}` };
        const readerOwned = () => {
          const entry = target ? getFindings(path).find((f) => f.id === target) : undefined;
          return entry && readerOwns(entry) ? { recorded: false, reason: "the reader wrote or confirmed that entry" } : null;
        };
        if (readerOwned()) return readerOwned()!;
        if (!target) {
          const same = duplicateFinding(path, { pages, claim, evidence });
          if (same) return { recorded: false, reason: "already recorded", id: findingHandle(same.id) };
          const struck = duplicateFinding(path, { pages, claim, evidence }, true);
          if (struck) return { recorded: false, reason: "the reader struck this out", id: findingHandle(struck.id) };
        }
        const refused = await checkTraceable(path, { pages, claim, evidence, stamp: doc.stamp ?? "", value }, options.abortSignal);
        if (refused) {
          return {
            recorded: false,
            reason: refused.reason,
            ...(refused.mismatch
              ? {
                  evidence: "mismatch" as const,
                  ...(refused.mismatch.length > 0 ? { check: refused.mismatch } : {}),
                }
              : {}),
          };
        }
        const closed = closedSince(path, doc.stamp);
        if (closed) return { recorded: false, reason: closed };
        // The reader may have taken the entry over while the evidence was checked.
        if (readerOwned()) return readerOwned()!;

        const finding = target
          ? reviseFinding(path, target, { pages, claim, why, evidence, stamp: doc.stamp ?? "", group, key, verdict, value })
          : addFinding(path, { pages, claim, evidence, stamp: doc.stamp ?? "", group, key, verdict, value });
        if (!finding) {
          return { recorded: false, reason: target ? "that entry was already replaced" : "the record for this document is full" };
        }
        const placement = finding.evidence ? await placeFinding(path, finding).catch(() => null) : null;
        return {
          recorded: true,
          id: findingHandle(finding.id),
          pages: finding.pages,
          ...(finding.supersedes ? { replaced: findingHandle(finding.supersedes) } : {}),
          ...(placement?.status === "located" ? { evidence: "located" as const } : {}),
          // Recorded, with the mark the reader sees on it: the page may say otherwise.
          ...(placement?.status === "mismatch" ? { evidence: "check" as const, passage: excerptAround(placement.passage ?? "", finding.evidence, placement.unstated) } : {}),
        };
      },
    ),
  });
}
