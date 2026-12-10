// @vitest-environment jsdom
// Codex review on #226: Draft from Record awaits placement lookups, so a
// draft clicked on one document must not be sent after the reader has moved
// to another document or closed the panel.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));

const pending = vi.hoisted(() => ({ resolvers: [] as Array<(v: unknown) => void> }));
vi.mock("../lib/finding-anchors", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/finding-anchors")>();
  return {
    ...real,
    cachedPlacement: () => null,
    placeFinding: () => new Promise((resolve) => pending.resolvers.push(resolve)),
  };
});

import { RecordPanel } from "./RecordPanel";
import { __resetFindingStoreForTests, addFinding } from "../lib/finding-store";
import { __resetMarkStoreForTests } from "../lib/mark-store";

const A = "/docs/a.pdf";
const B = "/docs/b.pdf";

beforeEach(() => {
  __resetFindingStoreForTests();
  __resetMarkStoreForTests();
  pending.resolvers.length = 0;
  addFinding(A, { pages: [1], claim: "Claim on A.", stamp: "s" });
  addFinding(B, { pages: [1], claim: "Claim on B.", stamp: "s" });
});
afterEach(cleanup);

const panel = (path: string, onRunPrompt: (p: string) => void) => (
  <RecordPanel
    path={path}
    revision={1}
    currentPage={1}
    stale={false}
    onJumpToPage={() => {}}
    onRunPrompt={onRunPrompt}
  />
);

async function settle() {
  await act(async () => {
    for (const r of pending.resolvers.splice(0)) r({ status: "unplaced" });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("Draft from Record", () => {
  it("sends the draft when the lookups finish on the same document", async () => {
    const onRunPrompt = vi.fn();
    render(panel(A, onRunPrompt));
    fireEvent.click(screen.getByText("record.draftFromRecord"));
    await settle();
    expect(onRunPrompt).toHaveBeenCalledTimes(1);
  });

  it("drops the draft when the document changes first", async () => {
    const onRunPrompt = vi.fn();
    const view = render(panel(A, onRunPrompt));
    fireEvent.click(screen.getByText("record.draftFromRecord"));
    view.rerender(panel(B, onRunPrompt));
    await settle();
    expect(onRunPrompt).not.toHaveBeenCalled();
  });

  it("drops the draft when the panel closes first", async () => {
    const onRunPrompt = vi.fn();
    const view = render(panel(A, onRunPrompt));
    fireEvent.click(screen.getByText("record.draftFromRecord"));
    view.unmount();
    await settle();
    expect(onRunPrompt).not.toHaveBeenCalled();
  });
});
