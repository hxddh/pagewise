import { tool } from "ai";
import { z } from "zod";
import * as R from "../reading";
import { placeFinding } from "../../finding-anchors";
import { mismatchWhy } from "../../agent-citation-context";
import { closedSince, untraceable } from "../finding-gate";
import {
  addFinding,
  duplicateFinding,
  findingHandle,
  MAX_CLAIM_TEXT,
  MAX_EVIDENCE_TEXT,
} from "../../finding-store";

/**
 * The `note_finding` tool — the first one that writes.
 *
 * THE DESCRIPTION IS SHORT ON PURPOSE. Tool descriptions and schemas are the
 * expensive half of the cached prompt prefix — ~736 tokens for the six readers,
 * measured — and every word here is paid on every question by every reader,
 * whether or not the record is ever used. `agent-tool-prefix.test.ts` pins the
 * digest so the cost cannot drift silently. The saving this enables is
 * conditional (it lands only when pages are revisited); the cost is not.
 *
 * `pages` is required and must be non-empty. A claim the reader cannot trace
 * back to a page is the one thing this record must never contain, so the schema
 * refuses it rather than the store dropping it later. The schema cannot know
 * how many pages the document has, so the range check is in `execute`: a page
 * past the end was accepted until 12.0, and a claim on page 999 of a three-page
 * file is exactly as untraceable as one with no page at all.
 *
 * Nothing is charged to the read budget: that budget exists to cap how much of
 * the document one run may pull into context, and writing pulls nothing.
 */
export function createNoteFindingTool() {
  return tool({
    description:
      "Record something you established about the document, so later questions " +
      "do not have to re-read the same pages. Cite the pages it came from.",
    inputSchema: z.object({
      pages: z
        .array(z.number().int().min(1))
        .min(1)
        .describe("Pages the claim came from"),
      claim: z.string().min(1).max(MAX_CLAIM_TEXT).describe("What you established"),
      evidence: z
        .string()
        .max(MAX_EVIDENCE_TEXT)
        .optional()
        .describe("The wording that supports it"),
    }),
    contextSchema: R.docToolContextSchema,
    execute: R.bindToolExecute(
      () => ({ message: "Noting a finding…", key: "agent.activityNoteFinding" }),
      "tool",
      () => 0,
      async ({ pages, claim, evidence }, options) => {
        const path = R.activeDocPath(options);
        const doc = R.requireLoadedDoc(path);
        const outOfRange = R.pagesOutOfRange(pages, doc);
        if (outOfRange) return { recorded: false, reason: outOfRange };
        // Already in the record, word for word (24.0): say where, so the agent
        // does not read the refusal as "the record is full".
        const same = duplicateFinding(path, { pages, claim, evidence });
        if (same) return { recorded: false, reason: "already recorded", id: findingHandle(same.id) };
        const struck = duplicateFinding(path, { pages, claim, evidence }, true);
        if (struck) return { recorded: false, reason: "the reader struck this out", id: findingHandle(struck.id) };
        const refused = await untraceable(path, { pages, claim, evidence, stamp: doc.stamp ?? "" });
        if (refused) return { recorded: false, reason: refused };
        // The check read pages; the document may have closed meanwhile, its record no longer in memory (Codex on #208).
        if (closedSince(path, doc.stamp)) return { recorded: false, reason: closedSince(path, doc.stamp)! };
        const finding = addFinding(path, {
          pages,
          claim,
          evidence,
          stamp: doc.stamp ?? "",
        });
        if (!finding) {
          // The store's own refusals — cap reached, or nothing usable left after
          // normalizing. Reported rather than thrown: a failed note must not end
          // the run, it just means this one was not kept.
          return { recorded: false, reason: "not recorded (document at its limit, or empty claim)" };
        }
        // Run placement check immediately when `evidence` is supplied so the
        // placement cache is populated in-turn and the agent sees any quote/number
        // mismatch right away (29.0).
        const placement = finding.evidence
          ? await placeFinding(path, finding).catch(() => null)
          : null;
        const verification =
          placement?.status === "located"
            ? ("located" as const)
            : placement?.status === "absent"
              ? ("unlocated" as const)
              : placement?.status === "mismatch"
                ? ("mismatch" as const)
                : undefined;
        return {
          recorded: true,
          id: findingHandle(finding.id),
          pages: finding.pages,
          ...(verification ? { verification } : {}),
          ...(placement?.status === "mismatch" && placement.unstated.length > 0
            ? {
                unstated: placement.unstated,
                // Struck-out text is said to be struck out, not missing (v31 R-02).
                note: `Recorded, but ${mismatchWhy(placement.unstated)} — call revise_finding if inaccurate.`,
              }
            : {}),
        };
      },
    ),
  });
}
