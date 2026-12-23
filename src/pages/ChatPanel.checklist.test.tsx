// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import type React from "react";

/**
 * A checklist launched from the Record panel (47.1.0, review §3.1-5/6): its
 * run is claimed, and its relay started, inside the send — once it is known
 * whether it was steered or sent fresh, and only if it went.
 */

vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (k: string) => k, locale: "en" }),
}));
vi.mock("../lib/mark-store", () => ({ getMarks: () => [], subscribeMarks: () => () => {} }));
vi.mock("../components/MessageContent", () => ({ MessageContent: () => null, answerReadPages: () => [] }));
vi.mock("../components/MessageAssistantFooter", () => ({ MessageAssistantFooter: () => null }));
vi.mock("../lib/saved-checklists", () => ({
  loadChecklists: async () => [],
  saveChecklist: async () => [],
  removeChecklist: async () => [],
}));

const { ChatPanel } = await import("./ChatPanel");
const { checklistTask, endChecklistTask, setChecklistRelay, startChecklistTask } = await import("../lib/checklist-task");

const PATH = "/docs/report.pdf";
const doc = { path: PATH, name: "report.pdf", kind: "pdf" as const, totalPages: 40, pages: [], stamp: "s" };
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

function setup(opts: {
  status: "ready" | "streaming";
  isBusy: boolean;
  steer?: () => boolean;
  sent?: boolean;
  messages?: UIMessage[];
  hasApiKey?: boolean;
  composerDraft?: string;
}) {
  const send = vi.fn(async () => opts.sent ?? true);
  const props = {
    doc,
    page: 1,
    agent: {
      messages: { list: opts.messages ?? [], set: vi.fn(), clear: vi.fn() },
      run: {
        status: opts.status,
        error: undefined,
        errorMessage: undefined,
        progress: null,
        busy: opts.isBusy,
        isBusy: () => opts.isBusy,
        send,
        edit: vi.fn(async () => true),
        regenerate: vi.fn(async () => true),
        stop: vi.fn(),
        steer: opts.steer ?? vi.fn(() => true),
        waitForIdle: vi.fn(async () => true),
        clearError: vi.fn(),
        reset: vi.fn(),
        abort: vi.fn(),
      },
      history: { settling: false, chatId: "pagewise-local" },
    },
    connection: { hasApiKey: opts.hasApiKey ?? true, agentToolsSupported: true, settingsReady: true },
    session: { loading: false, chatLoading: false },
    composerDraft: opts.composerDraft ?? "",
    onComposerDraftChange: vi.fn(),
    panel: { tab: "record" as const, setTab: vi.fn(), revision: 0, revealedTurn: null, revealTurn: vi.fn(), onTurnRevealed: vi.fn() },
    reveal: {},
    scan: { count: 0 },
    onConfigureApi: vi.fn(),
  };
  const view = render(<ChatPanel {...(props as unknown as React.ComponentProps<typeof ChatPanel>)} />);
  const rerender = (next: { hasApiKey: boolean; composerDraft: string }) =>
    view.rerender(
      <ChatPanel
        {...({
          ...props,
          connection: { ...props.connection, hasApiKey: next.hasApiKey },
          composerDraft: next.composerDraft,
        } as unknown as React.ComponentProps<typeof ChatPanel>)}
      />,
    );
  return { send, props, rerender };
}

afterEach(() => {
  cleanup();
  endChecklistTask(PATH);
});

describe("a checklist launched from the record (47.1.0)", () => {
  it("waits, Continue and the playbooks both, while a send is being prepared", async () => {
    act(() => void startChecklistTask(PATH, playbook, "en"));
    setup({ status: "ready", isBusy: true });
    const cont = await screen.findByText(/checklistTask.continue/);
    expect((cont.closest("button") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("playbooks.title"));
    const cards = document.querySelectorAll<HTMLButtonElement>(".record-playbook-card");
    expect(cards.length).toBeGreaterThan(0);
    expect([...cards].every((c) => c.disabled)).toBe(true);
  });

  it("keeps the playbooks open to steer into a streaming run (counter-example)", async () => {
    setup({ status: "streaming", isBusy: true, messages: [{ id: "a0", role: "assistant", parts: [] } as UIMessage] });
    fireEvent.click(await screen.findByText("playbooks.title"));
    const cards = document.querySelectorAll<HTMLButtonElement>(".record-playbook-card");
    expect([...cards].some((c) => c.disabled)).toBe(false);
    fireEvent.click(cards[0]!);
    await waitFor(() => expect(checklistTask(PATH)?.runs).toHaveLength(1));
    expect(checklistTask(PATH)!.runs[0]!.into).toBe("a0");
  });

  it("claims a launch whose steer found no run open yet as the new question it became (review §3.1-6)", async () => {
    const { send } = setup({
      status: "streaming",
      isBusy: true,
      steer: () => false,
      messages: [{ id: "a0", role: "assistant", parts: [] } as UIMessage],
    });
    fireEvent.click(await screen.findByText("playbooks.title"));
    fireEvent.click(document.querySelector<HTMLButtonElement>(".record-playbook-card")!);
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    const run = checklistTask(PATH)!.runs[0]!;
    expect(run.into).toBeUndefined();
    expect(run.after).toBe("a0");
    expect(checklistTask(PATH)!.relay).toMatchObject({ leg: 1 });
  });

  it("leaves no relay started by a launch that was not sent (review §3.1-5)", async () => {
    act(() => void startChecklistTask(PATH, playbook, "en"));
    setChecklistRelay(PATH, undefined);
    const { send } = setup({ status: "ready", isBusy: false, sent: false });
    fireEvent.click(await screen.findByText(/checklistTask.continue/));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    await waitFor(() => expect(checklistTask(PATH)!.relay).toBeUndefined());
  });

  it("claims a checklist queued before a provider was connected when it is sent (Codex on #254)", async () => {
    const { send, props, rerender } = setup({ status: "ready", isBusy: false, hasApiKey: false });
    fireEvent.click(await screen.findByText("playbooks.title"));
    fireEvent.click(document.querySelector<HTMLButtonElement>(".record-playbook-card")!);
    // Queued, not sent: nothing is claimed yet.
    await waitFor(() => expect(props.onComposerDraftChange).toHaveBeenCalled());
    const queued = (props.onComposerDraftChange.mock.calls.at(-1) as unknown as [string])[0];
    expect(send).not.toHaveBeenCalled();
    expect(checklistTask(PATH)?.runs ?? []).toHaveLength(0);
    // A key is saved and Settings closes: the queued checklist goes, and is claimed and relayed.
    rerender({ hasApiKey: true, composerDraft: queued });
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    await waitFor(() => expect(checklistTask(PATH)?.runs).toHaveLength(1));
    expect(checklistTask(PATH)!.relay).toMatchObject({ leg: 1 });
  });
});
