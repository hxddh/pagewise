import { describe, expect, it, vi } from "vitest";

/**
 * A boxed region rides with the question on a model that sees (v34): the first
 * step reads the box instead of spending a step asking `look` for it.
 */
const drawn = vi.hoisted(() => ({ fail: false, calls: [] as unknown[] }));
vi.mock("./agent-tools/tools/look", async (orig) => ({
  ...(await orig<object>()),
  selectionImage: vi.fn(async (...args: unknown[]) => {
    drawn.calls.push(args);
    if (drawn.fail) throw new Error("no page");
    return { bytes: new Uint8Array([9]), mediaType: "image/jpeg" };
  }),
}));

import { firstStepRegion } from "./agent";
import { appendImageToLastUserMessage, buildViewContextInstructions } from "./agent-view-context";

const region = { kind: "region", page: 3, pdfRect: { x: 10, y: 20, width: 100, height: 50 } };

describe("the first step's region (v34)", () => {
  it("draws the boxed region for a model that sees", async () => {
    drawn.calls = [];
    const out = await firstStepRegion("/d.pdf", region, true);
    expect(out?.page).toBe(3);
    expect(drawn.calls[0]).toEqual(["/d.pdf", 3, region.pdfRect, undefined]);
  });

  it("draws nothing for a text-only model, a text selection, or a failed render", async () => {
    drawn.calls = [];
    expect(await firstStepRegion("/d.pdf", region, false)).toBeNull();
    expect(await firstStepRegion("/d.pdf", { kind: "text", page: 3 }, true)).toBeNull();
    expect(drawn.calls).toHaveLength(0);
    drawn.fail = true;
    expect(await firstStepRegion("/d.pdf", region, true)).toBeNull();
    drawn.fail = false;
  });

  it("puts the image after the question's text, on the newest user message", () => {
    const out = appendImageToLastUserMessage(
      [{ role: "user", content: "old" }, { role: "assistant", content: "a" }, { role: "user", content: "What is this?" }],
      { bytes: new Uint8Array([1]), mediaType: "image/jpeg" },
      "The region:",
    )!;
    expect(out[0]).toEqual({ role: "user", content: "old" });
    expect(out[2]!.content).toEqual([
      { type: "text", text: "What is this?" },
      { type: "text", text: "The region:" },
      { type: "image", image: new Uint8Array([1]), mediaType: "image/jpeg" },
    ]);
  });

  it("tells the model the region is attached rather than to look for it", () => {
    const ctx = { path: "/d.pdf", docName: "d.pdf", viewingPage: 3, totalPages: 5, userText: "q", includeViewingPage: false, selection: { path: "/d.pdf", page: 3, text: "", kind: "region" as const, pdfRect: region.pdfRect } };
    expect(buildViewContextInstructions(ctx, { regionAttached: true })).toContain("attached to this message as an image");
    expect(buildViewContextInstructions(ctx)).toContain("selection true");
  });
});
