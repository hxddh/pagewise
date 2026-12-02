// @vitest-environment jsdom
/**
 * The palette's rebalance (v32): the entries that only repeated a key or a setting
 * (previous / next page, theme, language) are gone, and the core loop is in —
 * Record, Keep the latest answer, Export report — with the count still under 12.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en", localeMode: "en", setLocaleMode: () => {} }) }));
vi.mock("../lib/onboarding-hints", () => ({ recordCommand: () => {} }));
const keep = vi.hoisted(() => ({ keepAnswer: vi.fn(async () => 2) }));
vi.mock("../lib/keep-answer", async (orig) => ({ ...(await orig<object>()), keepAnswer: keep.keepAnswer }));

import { latestKeepableAnswer, useAppCommands } from "./useAppCommands";

afterEach(() => {
  cleanup();
  keep.keepAnswer.mockClear();
});

const noop = () => {};
const user = (id: string, text: string) => ({ id, role: "user", parts: [{ type: "text", text }] }) as unknown as UIMessage;
const assistant = (id: string, text: string) => ({ id, role: "assistant", parts: [{ type: "text", text }] }) as unknown as UIMessage;
const ANSWER = "Revenue fell 4% in 2023.〔p2〕";

function mount(over: Partial<Parameters<typeof useAppCommands>[0]> = {}) {
  return renderHook(() =>
    useAppCommands({
      activeDocName: "doc.pdf",
      activeDocPath: "/doc.pdf",
      messages: [user("u1", "What happened to revenue?"), assistant("a1", ANSWER)],
      busy: false,
      agentOpen: true,
      totalPages: 5,
      onOpenDocument: noop,
      onOpenSettings: noop,
      onToggleAgent: noop,
      onToggleZen: noop,
      onClearChat: noop,
      onStop: noop,
      onOpenExport: noop,
      onOpenRecord: noop,
      ...over,
    }),
  );
}
const byId = (r: ReturnType<typeof mount>, id: string) => r.result.current.commands.find((c) => c.id === id);

describe("the palette's entries (v32)", () => {
  it("has the core loop and not the entries a key or a setting already covers", () => {
    const ids = mount().result.current.commands.map((c) => c.id);
    expect(ids).toEqual(
      expect.arrayContaining(["record", "keep-latest", "export", "open", "search-doc", "settings"]),
    );
    // One export entry, opening the dialog of three (16.0): the report is in it.
    for (const gone of ["prev-page", "next-page", "theme", "language", "export-report"]) expect(ids).not.toContain(gone);
    expect(ids.length).toBeLessThanOrEqual(12);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("Record opens the Record", () => {
    const onOpenRecord = vi.fn();
    const r = mount({ onOpenRecord });
    void byId(r, "record")!.run();
    expect(onOpenRecord).toHaveBeenCalledTimes(1);
  });

});

describe("Keep the latest answer (v32)", () => {
  it("keeps the last settled answer through keepAnswer, and reports how many entries it kept", async () => {
    const onKept = vi.fn();
    const r = mount({ onKept });
    const cmd = byId(r, "keep-latest")!;
    expect(cmd.disabled).toBe(false);
    await act(async () => {
      await cmd.run();
    });
    expect(keep.keepAnswer).toHaveBeenCalledWith("/doc.pdf", 5, "a1", ANSWER, [{ type: "text", text: ANSWER }]);
    expect(onKept).toHaveBeenCalledWith(2);
  });

  it("is disabled with no document, while an answer streams, or with no answer to keep", () => {
    expect(byId(mount({ activeDocName: null, activeDocPath: null }), "keep-latest")!.disabled).toBe(true);
    expect(byId(mount({ busy: true }), "keep-latest")!.disabled).toBe(true);
    expect(byId(mount({ messages: [] }), "keep-latest")!.disabled).toBe(true);
    // Asked again, not yet answered: the earlier answer does not stand in.
    expect(
      byId(mount({ messages: [user("u1", "q"), assistant("a1", ANSWER), user("u2", "and then?")] }), "keep-latest")!.disabled,
    ).toBe(true);
  });

  it("does not offer an answer that cites no page of this document", () => {
    expect(latestKeepableAnswer([assistant("a1", "No citation here.")], false, 5)).toBeNull();
    expect(latestKeepableAnswer([assistant("a1", "Out of range.〔p9〕")], false, 5)).toBeNull();
    expect(latestKeepableAnswer([assistant("a1", ANSWER)], false, 5)).toMatchObject({ messageId: "a1", markdown: ANSWER });
  });

  it("offers an answer whose run read or looked at a page, as the panel's Keep does (v34)", () => {
    const read = {
      id: "a2",
      role: "assistant",
      parts: [
        { type: "tool-look", toolCallId: "l1", state: "output-available", input: { page: 3 }, output: { page: 3, target: "page", attached: true } },
        { type: "text", text: "The chart rises." },
      ],
    } as unknown as UIMessage;
    expect(latestKeepableAnswer([read], false, 5)).toMatchObject({ messageId: "a2" });
  });
});
