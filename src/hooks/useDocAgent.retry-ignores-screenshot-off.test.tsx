// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";

/**
 * The image-rejection error tells the reader: turn off "Attach current-page
 * screenshot" in Settings → General. They do, and press Retry on the notice
 * (ChatPanel → useChatSend.regenerate, which passes the *current*
 * includeViewingPage=false). regenerateDocumentMessage overrides it with
 * lastSendOptionsRef.includeViewingPage (true, from the failed send), so the
 * screenshot is captured and sent again and the retry fails the same way.
 */
const h = vi.hoisted(() => ({
  messages: [] as UIMessage[],
  captures: 0,
  sendCalls: [] as unknown[],
}));

vi.mock("@ai-sdk/react", () => ({
  useChat: () => ({
    messages: h.messages,
    status: "ready",
    error: undefined,
    sendMessage: async (p: unknown) => {
      h.sendCalls.push(p);
    },
    stop: () => {},
    setMessages: (u: unknown) => {
      h.messages = typeof u === "function" ? (u as (p: UIMessage[]) => UIMessage[])(h.messages) : (u as UIMessage[]);
    },
    clearError: () => {},
  }),
}));
vi.mock("../lib/agent", () => ({ createDocAgent: () => ({ tools: {} }) }));
vi.mock("../lib/pagewise-chat-transport", () => ({ PagewiseChatTransport: class {} }));
vi.mock("../lib/settings", () => ({
  loadSettings: async () => ({ provider: "openai", model: "gpt-4o-mini", apiKey: "sk-test" }),
}));
vi.mock("../lib/pdf", () => ({
  capturePageFilePart: async () => {
    h.captures += 1;
    return { type: "file", mediaType: "image/png", url: "data:image/png;base64,AAAA" };
  },
}));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock("../lib/agent-send", () => ({
  sendWithImageFallback: async (p: unknown, send: (p: unknown) => Promise<void>) => send(p),
}));

const { useDocAgent } = await import("../hooks/useDocAgent");
afterEach(cleanup);

const BASE = { path: "/a.pdf", docName: "a.pdf", docKind: "pdf" as const, viewingPage: 2, totalPages: 9 };

describe("Retry after turning the screenshot off", () => {
  it("does not attach the page screenshot once the reader has switched it off", async () => {
    const cap: { current: ReturnType<typeof useDocAgent> | null } = { current: null };
    function Probe() {
      cap.current = useDocAgent("doc-s");
      return null;
    }
    // the failed turn as useChat holds it
    h.messages = [{ id: "u1", role: "user", parts: [{ type: "text", text: "what is this chart?" }] } as UIMessage];
    render(<Probe />);
    await act(async () => {
      await cap.current!.run.send({ ...BASE, text: "what is this chart?", includeViewingPage: true });
    });
    expect(h.captures).toBe(1);
    // reader turned the setting off, then pressed Retry
    await act(async () => {
      await cap.current!.run.regenerate({ ...BASE, includeViewingPage: false });
    });
    const last = h.sendCalls[h.sendCalls.length - 1] as { files?: unknown[] };
    expect(h.sendCalls).toHaveLength(2);
    expect(last.files ?? []).toHaveLength(0);
    expect(h.captures).toBe(1);
  });
});
