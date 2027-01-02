// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import type { FoundRecord } from "../lib/document-record";
import { __resetStoreHealthForTests, noteStoreState, storeStates } from "../lib/store-health";

const { showToast, restoreAndReload } = vi.hoisted(() => ({ showToast: vi.fn(), restoreAndReload: vi.fn(async () => "none") }));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ showToast }) }));
vi.mock("../lib/store-restore", () => ({ restoreAndReload }));

import { RecordNotice } from "./RecordNotice";

const lost: FoundRecord = { kind: "lost", from: "/a/draft.pdf", name: "draft.pdf", marks: 3, findings: 0, questions: 2 };
const none = { take: async () => true, decline: async () => {} };
const shown = (props: Partial<Parameters<typeof RecordNotice>[0]>) =>
  render(
    <I18nProvider>
      <RecordNotice path="/a/this.pdf" found={null} {...none} {...props} />
    </I18nProvider>,
  );
const buttons = (view: ReturnType<typeof shown>) => view.queryAllByRole("button");

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  __resetStoreHealthForTests();
});

/** The one line over the page that asks about the reader's own work (61.0). */
describe("RecordNotice", () => {
  it("is not there with nothing to ask", () => {
    expect(shown({}).container.textContent).toBe("");
  });

  it("offers the record of the file this one was made from, and says so when it cannot be had yet", async () => {
    const take = vi.fn(async () => false);
    const decline = vi.fn(async () => {});
    const view = shown({ found: lost, take, decline });
    expect(view.getByRole("status").textContent).toContain("“draft.pdf”, which has 3 marks and a conversation.");
    await act(async () => buttons(view)[1]!.click());
    expect(take).toHaveBeenCalledOnce();
    expect(showToast).toHaveBeenCalledOnce();
    await act(async () => buttons(view)[0]!.click());
    expect(decline).toHaveBeenCalledOnce();
  });

  it("says another file's record is kept, and leaves the choice", async () => {
    const take = vi.fn(async () => true);
    const decline = vi.fn(async () => {});
    const view = shown({ found: { ...lost, kind: "replaced" }, take, decline });
    expect(view.getByRole("status").textContent).toContain("Its marks and conversations are still kept.");
    await act(async () => buttons(view)[0]!.click());
    await act(async () => buttons(view)[1]!.click());
    expect([take.mock.calls.length, decline.mock.calls.length, showToast.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it("puts what holds the reader's work back before everything else, and one line at a time", async () => {
    act(() => {
      noteStoreState({ file: "findings.json", problem: "newer" });
      noteStoreState({ file: "marks.json", problem: "damaged", backupAt: Date.now() });
    });
    const view = shown({ found: lost });
    expect(view.getAllByRole("status")).toHaveLength(1);
    expect(view.getByRole("status").textContent).toMatch(/with your marks is damaged.*a backup from today, \d/);
    await act(async () => buttons(view)[0]!.click());
    expect(restoreAndReload).toHaveBeenCalledWith("marks.json", undefined, "/a/this.pdf");
    expect(showToast).toHaveBeenCalledOnce();
  });

  it("lets what can only be told go once it is read, after the question that waits", async () => {
    act(() => noteStoreState({ file: "marks.json", problem: "damaged", backupAt: null }));
    expect(shown({ found: lost }).getByRole("status").textContent).toContain("draft.pdf");
    cleanup();
    const view = shown({});
    expect(view.getByRole("status").textContent).toContain("has no backup");
    await act(async () => buttons(view)[0]!.click());
    expect([view.container.textContent, storeStates()]).toEqual(["", []]);
  });
});
