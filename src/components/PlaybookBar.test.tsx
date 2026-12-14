// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));

const disk = vi.hoisted(() => ({ list: [] as Array<{ id: string; name: string; text: string; savedAt: number }> }));
vi.mock("../lib/saved-checklists", () => ({
  loadChecklists: async () => disk.list,
  saveChecklist: async (text: string) => {
    const rest = disk.list.filter((c) => c.text !== text);
    disk.list = [{ id: `id-${text.length}`, name: text.replace(/^[-#\s]+/, "").split("\n")[0]!, text, savedAt: 1 }, ...rest];
    return disk.list;
  },
  removeChecklist: async (id: string) => (disk.list = disk.list.filter((c) => c.id !== id)),
}));

import { PlaybookBar } from "./PlaybookBar";

beforeEach(() => {
  disk.list = [];
});
afterEach(cleanup);

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

describe("Playbooks bar (v44)", () => {
  it("drafts from the record at once: the agent lists it itself", () => {
    const onRunPrompt = vi.fn();
    render(<PlaybookBar path="/d.pdf" hasEntries onRunPrompt={onRunPrompt} />);
    fireEvent.click(screen.getByText("record.draftFromRecord"));
    expect(onRunPrompt).toHaveBeenCalledTimes(1);
    expect(onRunPrompt.mock.calls[0]![0]).toContain('`in: ["record"]`');
  });

  it("keeps a checklist the reader runs, offers it again, and can forget it", async () => {
    const onRunPrompt = vi.fn();
    const view = render(<PlaybookBar path="/d.pdf" hasEntries={false} onRunPrompt={onRunPrompt} />);
    expect(screen.queryByText("record.draftFromRecord")).toBeNull();
    fireEvent.click(screen.getByText("playbooks.title"));
    fireEvent.change(screen.getByLabelText("playbooks.customTitle"), { target: { value: "- Termination notice period" } });
    fireEvent.click(screen.getByText("playbooks.runCustom"));
    await flush();
    expect(onRunPrompt.mock.calls[0]![0]).toContain("Termination notice period");
    expect(onRunPrompt.mock.calls[0]![1]).toEqual({ checklist: true });
    expect(disk.list).toHaveLength(1);

    // The panel closed and opened again: the checklist is still there.
    view.unmount();
    render(<PlaybookBar path="/d.pdf" hasEntries={false} onRunPrompt={onRunPrompt} />);
    fireEvent.click(screen.getByText("playbooks.title"));
    await flush();
    fireEvent.click(screen.getByText("Termination notice period"));
    expect(onRunPrompt).toHaveBeenCalledTimes(2);
    expect(onRunPrompt.mock.calls[1]![0]).toContain("Termination notice period");

    fireEvent.click(screen.getByText("playbooks.title"));
    await flush();
    fireEvent.click(screen.getByLabelText("playbooks.forget"));
    await flush();
    expect(disk.list).toEqual([]);
    expect(screen.queryByText("Termination notice period")).toBeNull();
  });
});
