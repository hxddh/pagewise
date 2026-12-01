// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UIMessageChunk } from "ai";
import en from "../i18n/locales/en.json";
import { formatAgentError, isImageInputError } from "../lib/llm-errors";

/**
 * The real transport turns every stream error into display text via
 * `onError: formatAgentError(error, t)` before useChat sees it. The hook's
 * image fallback (sendWithImageFallback) then runs isImageInputError on that
 * *already-translated* sentence ("The model rejected the page screenshot — …"),
 * which matches none of its patterns. So a provider that rejects the page
 * screenshot never gets the promised retry-without-image: the reader just gets
 * an error.
 */
function tEn(key: string, vars?: Record<string, string | number>): string {
  const [ns, k] = key.split(".");
  const s = ((en as unknown as Record<string, Record<string, string>>)[ns!] ?? {})[k!] ?? key;
  return s.replace(/\{\{(\w+)\}\}/g, (_, v: string) => String(vars?.[v] ?? ""));
}

describe("image fallback detection (unit)", () => {
  it("still recognises an image rejection after the transport has formatted it", () => {
    const raw = new Error("This model does not support image input");
    expect(isImageInputError(raw)).toBe(true);
    const shown = formatAgentError(raw, tEn);
    expect(isImageInputError(new Error(shown))).toBe(true);
  });
});

const h = vi.hoisted(() => ({ calls: 0 }));

function streamOf(chunks: UIMessageChunk[]): ReadableStream<UIMessageChunk> {
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  });
}

vi.mock("../lib/pagewise-chat-transport", () => ({
  PagewiseChatTransport: class {
    onError: (e: unknown) => string;
    constructor(opts: { onError: (e: unknown) => string }) {
      this.onError = opts.onError;
    }
    async sendMessages() {
      h.calls += 1;
      if (h.calls === 1) {
        return streamOf([
          { type: "start" } as UIMessageChunk,
          // exactly what toUIMessageStream does with the transport's onError
          { type: "error", errorText: this.onError(new Error("This model does not support image input")) } as UIMessageChunk,
        ]);
      }
      return streamOf([
        { type: "start" } as UIMessageChunk,
        { type: "text-start", id: "t" } as UIMessageChunk,
        { type: "text-delta", id: "t", delta: "answer" } as UIMessageChunk,
        { type: "text-end", id: "t" } as UIMessageChunk,
        { type: "finish" } as UIMessageChunk,
      ]);
    }
    async reconnectToStream() {
      return null;
    }
  },
}));
vi.mock("../lib/agent", () => ({ createDocAgent: () => ({ tools: {} }) }));
vi.mock("../lib/settings", () => ({
  loadSettings: async () => ({ provider: "openai", model: "gpt-4o-mini", apiKey: "sk-test" }),
}));
vi.mock("../lib/pdf", () => ({
  capturePageFilePart: async () => ({ type: "file", mediaType: "image/png", url: "data:image/png;base64,AAAA" }),
}));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: tEn }) }));

const { useDocAgent } = await import("../hooks/useDocAgent");
afterEach(cleanup);

describe("image fallback (hook, real useChat)", () => {
  it("retries without the screenshot when the provider rejects it", async () => {
    const cap: { current: ReturnType<typeof useDocAgent> | null } = { current: null };
    function Probe() {
      cap.current = useDocAgent("doc-x");
      return null;
    }
    render(<Probe />);
    await act(async () => {
      await cap.current!.run
        .send({
          text: "what is on this page?",
          path: "/a.pdf",
          docName: "a.pdf",
          docKind: "pdf",
          viewingPage: 1,
          totalPages: 3,
          includeViewingPage: true,
        })
        .catch(() => false);
    });
    expect(h.calls).toBe(2);
  });
});
