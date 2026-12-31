// @vitest-environment jsdom
/**
 * The record's bar reads as a list, not a database (45.0): search and the
 * status chips wait until the record outgrows a screen, and export is one
 * "…" menu instead of two buttons.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

import { RECORD_FILTER_MIN, RecordPanel } from "./RecordPanel";
import { __resetFindingStoreForTests, addFinding } from "../lib/finding-store";
import { __resetMarkStoreForTests } from "../lib/mark-store";

const PATH = "/docs/paper.pdf";

beforeEach(() => {
  __resetFindingStoreForTests();
  __resetMarkStoreForTests();
});
afterEach(cleanup);

const view = () =>
  render(<RecordPanel path={PATH} revision={1} currentPage={1} stale={false} stamp="s" onJumpToPage={() => {}} />);

const add = (n: number) => {
  for (let i = 0; i < n; i += 1) addFinding(PATH, { pages: [1], claim: `Claim ${i}.`, stamp: "s" });
};

describe("the record's bar", () => {
  it("offers no search or status chips while the record fits on a screen", () => {
    add(RECORD_FILTER_MIN);
    view();
    expect(screen.queryByLabelText("record.filterPlaceholder")).toBeNull();
    expect(screen.queryByRole("group", { name: "record.filterByStatus" })).toBeNull();
  });

  it("offers them once the record is longer than that", async () => {
    add(RECORD_FILTER_MIN + 1);
    view();
    // Behind one button, which closing clears (59.0).
    const search = screen.getByRole("button", { name: "record.filterPlaceholder" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    fireEvent.click(search);
    expect(screen.getByRole("searchbox", { name: "record.filterPlaceholder" })).toBe(document.activeElement);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Claim 3" } });
    await waitFor(() => expect(document.querySelectorAll(".record-entry")).toHaveLength(1));
    fireEvent.click(search);
    expect(document.querySelectorAll(".record-entry")).toHaveLength(RECORD_FILTER_MIN + 1);
    fireEvent.click(search);
    expect(screen.getByRole("group", { name: "record.filterByStatus" })).toBeTruthy();
  });

  it("keeps search while it is narrowing the list, even below the threshold", () => {
    add(RECORD_FILTER_MIN + 1);
    view();
    fireEvent.click(screen.getByLabelText("record.filterPlaceholder"));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Claim 3" } });
    expect(screen.getByRole("searchbox")).toBeTruthy();
  });

  it("puts CSV and JSON export behind one menu", () => {
    add(1);
    view();
    expect(screen.queryByRole("menuitem", { name: "record.exportCsv" })).toBeNull();
    const more = screen.getByRole("button", { name: "agent.more" });
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(more);
    expect(screen.getByRole("menuitem", { name: "record.exportCsv" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "record.exportJson" })).toBeTruthy();
  });

  it("drafts a memo and confirms what is shown from the same menu (59.0)", () => {
    add(1);
    const run = vi.fn();
    const panel = (extra: object) => <RecordPanel path={PATH} revision={1} currentPage={1} stale={false} stamp="s" onJumpToPage={() => {}} {...extra} />;
    const { rerender } = render(panel({ onRunPrompt: run }));
    fireEvent.click(screen.getByRole("button", { name: "agent.more" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "record.draftFromRecord" }));
    expect(run.mock.calls[0]![0]).toContain('`in: ["record"]`');
    expect(run.mock.calls[0]![1]).toEqual({ task: { title: "record.draftFromRecord", items: [] } });
    // Nothing to send it with: not offered.
    rerender(panel({}));
    fireEvent.click(screen.getByRole("button", { name: "agent.more" }));
    expect(screen.queryByRole("menuitem", { name: "record.draftFromRecord" })).toBeNull();
  });
});
