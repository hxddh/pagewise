// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Finding } from "../lib/finding-store";

const findings = vi.hoisted(() => ({ list: [] as Finding[] }));
vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (k: string, v?: Record<string, unknown>) => (v ? `${k} ${JSON.stringify(v)}` : k), locale: "en" }),
}));
vi.mock("../lib/finding-store", () => ({ activeFindingsSnapshot: () => findings.list, subscribeFindings: () => () => {} }));

const { ChecklistTaskStrip } = await import("./ChecklistTaskStrip");
const { startChecklistTask, endChecklistTask, setChecklistRelay, checklistTask } = await import("../lib/checklist-task");

const playbook = {
  id: "custom",
  titleKey: "t",
  descKey: "d",
  customTitle: "NDA",
  items: [
    { group: "G", key: "Term", labelEn: "Term", labelZh: "期限" },
    { group: "G", key: "Cap", labelEn: "Cap", labelZh: "上限" },
  ],
};

afterEach(() => {
  cleanup();
  endChecklistTask("/d.pdf");
  findings.list = [];
});

describe("the checklist task strip (46.0)", () => {
  it("shows the count and what was read, and continues with the open items only", () => {
    findings.list = [{ id: "1", key: "Term", pages: [2] } as Finding];
    const onRunPrompt = vi.fn();
    act(() => void startChecklistTask("/d.pdf", playbook, "en"));
    render(
      <ChecklistTaskStrip
        path="/d.pdf"
        totalPages={300}
        stamp=""
        busy={false}
        pagesRead={() => [1, 2, 3, 120]}
        onRunPrompt={onRunPrompt}
      />,
    );
    expect(screen.getByText(/checklistTask.items {"done":1,"total":2}/)).toBeTruthy();
    expect(screen.getByText(/"ranges":"1–3, 120","count":4,"total":300/)).toBeTruthy();
    fireEvent.click(screen.getByText(/checklistTask.continue/));
    const prompt = onRunPrompt.mock.calls[0]![0] as string;
    expect(onRunPrompt.mock.calls[0]![1]).toEqual({ checklist: true, task: expect.objectContaining({ left: true }) });
    expect(prompt).toContain("Cap");
    expect(prompt).toMatch(/1 of 2 items are already in the record/);
  });

  it("waits for a run that is going, and is not there without a task", () => {
    const { container, rerender } = render(
      <ChecklistTaskStrip path="/d.pdf" totalPages={3} stamp="" busy pagesRead={() => []} onRunPrompt={() => {}} />,
    );
    expect(container.textContent).toBe("");
    act(() => void startChecklistTask("/d.pdf", playbook, "en"));
    rerender(<ChecklistTaskStrip path="/d.pdf" totalPages={3} stamp="" busy pagesRead={() => []} onRunPrompt={() => {}} />);
    expect((screen.getByText(/checklistTask.continue/).closest("button") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says which part a relayed run is on, and stops relaying when asked (47.0)", () => {
    act(() => void startChecklistTask("/d.pdf", playbook, "en"));
    act(() => setChecklistRelay("/d.pdf", { leg: 2, recordedAtSend: 0 }));
    render(<ChecklistTaskStrip path="/d.pdf" totalPages={3} stamp="" busy pagesRead={() => []} onRunPrompt={() => {}} />);
    expect(screen.getByRole("status").textContent).toContain('checklistTask.relaying {"leg":2,"max":4}');
    act(() => void fireEvent.click(screen.getByText("checklistTask.relayStop")));
    expect(checklistTask("/d.pdf")!.relay).toBeUndefined();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
