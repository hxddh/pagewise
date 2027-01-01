// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useChatSend, type ChatSendDeps } from "./useChatSend";

/** How a send is handed over, and what it does to the composer (47.1.0, review §3.1-5/6/7). */
function setup(over: { busy?: boolean; interactionBusy?: boolean; steer?: boolean; sent?: boolean; draft?: string } = {}) {
  const run = {
    steer: vi.fn(() => over.steer ?? true),
    waitForIdle: vi.fn(async () => true),
    send: vi.fn(async () => over.sent ?? true),
  };
  const onComposerDraftChange = vi.fn();
  const deps = {
    doc: { path: "/d.pdf", name: "d.pdf", kind: "pdf", totalPages: 9 },
    page: 1,
    agent: { run },
    busy: over.busy ?? false,
    chatLoading: false,
    interactionBusy: over.interactionBusy ?? over.busy ?? false,
    hasApiKey: true,
    onConfigureApi: vi.fn(),
    onComposerDraftChange,
    readDraft: () => over.draft ?? "",
    stickToBottomRef: { current: false },
  } as unknown as ChatSendDeps;
  const { result } = renderHook(() => useChatSend(deps));
  return { send: result.current.send, run, onComposerDraftChange };
}

describe("useChatSend's dispatch (47.1.0)", () => {
  it("says a steer was steered", async () => {
    const { send, run } = setup({ busy: true });
    const onDispatch = vi.fn();
    expect(await send("Check the cap", { onDispatch })).toBe(true);
    expect(onDispatch).toHaveBeenCalledWith({ steered: true });
    // With the page in view: "and this page?" is about that one (60.0).
    expect(run.steer).toHaveBeenCalledWith("Check the cap", 1);
    expect(run.send).not.toHaveBeenCalled();
  });

  it("says a steer that found no run open yet went as a new question", async () => {
    const { send, run } = setup({ busy: true, steer: false });
    const onDispatch = vi.fn();
    expect(await send("Check the cap", { onDispatch })).toBe(true);
    expect(onDispatch).toHaveBeenCalledExactlyOnceWith({ steered: false });
    expect(run.send).toHaveBeenCalledOnce();
  });

  it("dispatches nothing when a send being prepared refuses it", async () => {
    const { send, run } = setup({ interactionBusy: true });
    const onDispatch = vi.fn();
    expect(await send("Check the cap", { onDispatch })).toBe(false);
    expect(onDispatch).not.toHaveBeenCalled();
    expect(run.send).not.toHaveBeenCalled();
  });

  it("undoes the dispatch when the new question is not sent after all", async () => {
    const { send } = setup({ sent: false });
    const undo = vi.fn();
    expect(await send("Check the cap", { onDispatch: () => undo })).toBe(false);
    expect(undo).toHaveBeenCalledOnce();
  });

  it("leaves the composer alone for a prompt the reader never typed, even when it fails", async () => {
    const failed = setup({ sent: false });
    expect(await failed.send("Continuing the checklist…", { fromComposer: false })).toBe(false);
    expect(failed.onComposerDraftChange).not.toHaveBeenCalled();
    // Nor cleared when it goes: what the reader is typing meanwhile is theirs.
    const went = setup({ draft: "my own question" });
    expect(await went.send("Continuing the checklist…", { fromComposer: false })).toBe(true);
    expect(went.onComposerDraftChange).not.toHaveBeenCalled();
    // Counter-example: the reader's own question comes back when it fails.
    const own = setup({ sent: false });
    await own.send("what about risk?");
    expect(own.onComposerDraftChange).toHaveBeenLastCalledWith("what about risk?");
  });

  it("does not put a question that was asked and failed back into the composer as well (51.0)", async () => {
    const { send, run, onComposerDraftChange } = setup({ sent: false });
    run.send.mockImplementation((async (opts: { onAsked?: () => void }) => {
      opts.onAsked?.();
      return false;
    }) as never);
    expect(await send("what about risk?")).toBe(false);
    expect(onComposerDraftChange.mock.calls).toEqual([[""]]);
  });
});
