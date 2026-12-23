import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
vi.mock("./document-runtime", () => ({
  setAutoIndexCap: (n: number) => calls.push(`auto:${n}`),
  setAgentScanCap: (n: number) => calls.push(`agent:${n}`),
  configureOcr: (o: { enabled: boolean }) => calls.push(`ocr:${o.enabled}`),
  pruneOrphanedChats: async (keep: string[]) => void calls.push(`prune:${keep.join(",")}`),
}));

describe("document runtime (47.0)", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.resetModules();
  });

  it("is not loaded until asked, and then once", async () => {
    const { documentRuntime, loadDocumentRuntime } = await import("./runtime");
    expect(documentRuntime()).toBeNull();
    const [a, b] = await Promise.all([loadDocumentRuntime(), loadDocumentRuntime()]);
    expect(a).toBe(b);
    expect(documentRuntime()).toBe(a);
  });

  it("applies reading preferences set before it loaded, the moment it loads", async () => {
    const { loadDocumentRuntime, setRuntimePrefs } = await import("./runtime");
    setRuntimePrefs({ autoIndexPages: 40, agentScanPages: 12, localOcr: true });
    expect(calls).toEqual([]);
    await loadDocumentRuntime();
    expect(calls).toEqual(["auto:40", "agent:12", "ocr:true"]);
  });

  it("applies preferences straight away once loaded", async () => {
    const { loadDocumentRuntime, setRuntimePrefs } = await import("./runtime");
    await loadDocumentRuntime();
    setRuntimePrefs({ autoIndexPages: 5, agentScanPages: 6, localOcr: false });
    expect(calls).toEqual(["auto:5", "agent:6", "ocr:false"]);
  });

  it("prunes old chats only once the app is idle, not as the recents are checked (47.1.0, review §3.1-8)", async () => {
    const idle: Array<() => void> = [];
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => idle.push(cb));
    try {
      const { documentRuntime, pruneChatsWhenIdle } = await import("./runtime");
      pruneChatsWhenIdle(["/a.pdf", "/b.pdf"]);
      await new Promise((r) => setTimeout(r, 0));
      // The runtime chunk is not fetched at boot.
      expect(documentRuntime()).toBeNull();
      expect(calls).toEqual([]);
      idle.forEach((cb) => cb());
      await vi.waitFor(() => expect(calls).toEqual(["prune:/a.pdf,/b.pdf"]));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
