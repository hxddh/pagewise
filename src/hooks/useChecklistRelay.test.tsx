// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import type { Finding } from "../lib/finding-store";
import type { Playbook } from "../lib/playbooks";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
const store = vi.hoisted(() => ({ findings: [] as Finding[] }));
vi.mock("../lib/finding-store", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  activeFindings: () => store.findings,
}));

const {
  checklistProgress,
  checklistTask,
  claimChecklistRun,
  endChecklistTask,
  MAX_RELAY_LEGS,
  relayNext,
  setChecklistRelay,
  startChecklistTask,
} = await import("../lib/checklist-task");
const { startChecklistRelay, useChecklistRelay } = await import("./useChecklistRelay");
type SendOptions = import("./useChatSend").SendOptions;

const PATH = "/d.pdf";
const playbook: Playbook = {
  id: "custom",
  titleKey: "t",
  descKey: "d",
  items: [
    { group: "Terms", key: "Term", labelEn: "How long it runs", labelZh: "期限" },
    { group: "Terms", key: "Cap", labelEn: "The cap", labelZh: "上限" },
    { group: "Exit", key: "Termination", labelEn: "How it ends", labelZh: "终止" },
  ],
};
const entry = (key: string): Finding =>
  ({ id: key, key, pages: [1], claim: "c", evidence: "e", createdAt: 1, stamp: "s" }) as Finding;
const user = (id: string, text: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text }] });
const answer = (id: string, finishReason?: string): UIMessage =>
  ({ id, role: "assistant", parts: [{ type: "text", text: "…" }], metadata: { startedAt: 1, ...(finishReason ? { finishReason } : {}) } }) as UIMessage;

afterEach(() => {
  endChecklistTask(PATH);
  store.findings = [];
});

describe("relayNext (47.0)", () => {
  it("sends the next part only after a finished part that recorded something new, up to the limit", () => {
    const task = startChecklistTask(PATH, playbook, "en");
    setChecklistRelay(PATH, { leg: 1, recordedAtSend: 0 });
    const relayed = checklistTask(PATH)!;
    const grew = checklistProgress(task, [entry("Term")], "s");
    expect(relayNext(relayed, grew, { finishReason: "stop", failed: false })).toEqual({ leg: 2, recordedAtSend: 1 });
    // Stopped by the reader, failed, or nothing new: the relay ends.
    expect(relayNext(relayed, grew, { failed: false })).toBeNull();
    expect(relayNext(relayed, grew, { finishReason: "stop", failed: true })).toBeNull();
    expect(relayNext(relayed, checklistProgress(task, [], "s"), { finishReason: "stop", failed: false })).toBeNull();
    // Everything recorded, or the last part ran.
    expect(relayNext(relayed, checklistProgress(task, ["Term", "Cap", "Termination"].map(entry), "s"), { finishReason: "stop", failed: false })).toBeNull();
    setChecklistRelay(PATH, { leg: MAX_RELAY_LEGS, recordedAtSend: 0 });
    expect(relayNext(checklistTask(PATH)!, grew, { finishReason: "stop", failed: false })).toBeNull();
  });
});

describe("useChecklistRelay (47.0)", () => {
  function launch(messages: UIMessage[], prompt: string) {
    startChecklistTask(PATH, playbook, "en");
    claimChecklistRun(PATH, { at: 0, prompt, after: messages.at(-1)?.id });
    startChecklistRelay(PATH, "s");
  }

  it("continues on its own when a part ends having recorded something, and says which part it is on", () => {
    const send = vi.fn();
    launch([], "Check the contract");
    const messages = [user("u1", "Check the contract"), answer("a1", "stop")];
    const { rerender } = renderHook((props: { busy: boolean }) =>
      useChecklistRelay({ path: PATH, stamp: "s", busy: props.busy, failed: false, messages, send }),
      { initialProps: { busy: true } },
    );
    store.findings = [entry("Term")];
    act(() => rerender({ busy: false }));
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toContain("Check only the items below");
    expect(checklistTask(PATH)!.relay).toEqual({ leg: 2, recordedAtSend: 1 });
  });

  it("sends each part with the checklist's name and what is left of it (59.0)", () => {
    const send = vi.fn();
    launch([], "go");
    const at = (busy: boolean) => ({ path: PATH, stamp: "s", busy, failed: false, messages: [user("u1", "go"), answer("a1", "stop")], send });
    const { rerender } = renderHook((p: ReturnType<typeof at>) => useChecklistRelay(p), { initialProps: at(true) });
    store.findings = [entry("Term")];
    rerender(at(false));
    expect(send.mock.calls[0]![1].task).toEqual({
      title: "t",
      left: true,
      items: [{ key: "Cap", label: "The cap" }, { key: "Termination", label: "How it ends" }],
    });
  });

  it("claims the part it sends, after the last message, so its answer is counted", () => {
    // Claimed when the send hands it over (47.1.0).
    const send = vi.fn((_prompt: string, opts: SendOptions) => void opts.onDispatch?.({ steered: false }));
    launch([], "Check the contract");
    const messages = [user("u1", "Check the contract"), answer("a1", "stop")];
    const { rerender } = renderHook((props: { busy: boolean }) =>
      useChecklistRelay({ path: PATH, stamp: "s", busy: props.busy, failed: false, messages, send }),
      { initialProps: { busy: true } },
    );
    store.findings = [entry("Term")];
    act(() => rerender({ busy: false }));
    const runs = checklistTask(PATH)!.runs;
    expect(runs.at(-1)).toMatchObject({ prompt: send.mock.calls[0]![0], after: "a1" });
  });

  it("drops a relay it did not see end (the document was closed mid-part) without sending", () => {
    const send = vi.fn();
    launch([], "Check the contract");
    renderHook(() => useChecklistRelay({ path: PATH, stamp: "s", busy: false, failed: false, messages: [], send }));
    expect(send).not.toHaveBeenCalled();
    expect(checklistTask(PATH)!.relay).toBeUndefined();
  });

  it("ends the relay when the reader stopped the part, and sends nothing", () => {
    const send = vi.fn();
    launch([], "Check the contract");
    const messages = [user("u1", "Check the contract"), answer("a1")];
    const { rerender } = renderHook((props: { busy: boolean }) =>
      useChecklistRelay({ path: PATH, stamp: "s", busy: props.busy, failed: false, messages, send }),
      { initialProps: { busy: true } },
    );
    store.findings = [entry("Term")];
    act(() => rerender({ busy: false }));
    expect(send).not.toHaveBeenCalled();
    expect(checklistTask(PATH)!.relay).toBeUndefined();
  });

  it("claims nothing and ends the relay when the part is not sent (47.1.0, review §3.1-5)", async () => {
    const send = vi.fn(async () => false);
    launch([], "Check the contract");
    const runsBefore = checklistTask(PATH)!.runs.length;
    const messages = [user("u1", "Check the contract"), answer("a1", "stop")];
    const { rerender } = renderHook((props: { busy: boolean }) =>
      useChecklistRelay({ path: PATH, stamp: "s", busy: props.busy, failed: false, messages, send }),
      { initialProps: { busy: true } },
    );
    store.findings = [entry("Term")];
    await act(async () => rerender({ busy: false }));
    expect(send).toHaveBeenCalledOnce();
    expect(checklistTask(PATH)!.runs).toHaveLength(runsBefore);
    expect(checklistTask(PATH)!.relay).toBeUndefined();
  });

  it("ends the relay when a part handed over fails, and sends it as not the reader's (47.1.0, review §3.1-7)", async () => {
    const send = vi.fn(async (_prompt: string, opts: SendOptions) => {
      const undo = opts.onDispatch?.({ steered: false });
      if (undo) undo();
      return false;
    });
    launch([], "Check the contract");
    const messages = [user("u1", "Check the contract"), answer("a1", "stop")];
    const { rerender } = renderHook((props: { busy: boolean }) =>
      useChecklistRelay({ path: PATH, stamp: "s", busy: props.busy, failed: false, messages, send }),
      { initialProps: { busy: true } },
    );
    store.findings = [entry("Term")];
    await act(async () => rerender({ busy: false }));
    expect(checklistTask(PATH)!.relay).toBeUndefined();
  });

  it("keeps the relay going while the part it handed over runs", async () => {
    const send = vi.fn(async (_prompt: string, opts: SendOptions) => {
      opts.onDispatch?.({ steered: false });
      return true;
    });
    launch([], "Check the contract");
    const messages = [user("u1", "Check the contract"), answer("a1", "stop")];
    const { rerender } = renderHook((props: { busy: boolean }) =>
      useChecklistRelay({ path: PATH, stamp: "s", busy: props.busy, failed: false, messages, send }),
      { initialProps: { busy: true } },
    );
    store.findings = [entry("Term")];
    await act(async () => rerender({ busy: false }));
    expect(checklistTask(PATH)!.relay).toEqual({ leg: 2, recordedAtSend: 1 });
  });
});
