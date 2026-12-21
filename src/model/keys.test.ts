import { beforeEach, describe, expect, it, vi } from "vitest";

/** The OS key store, as Rust answers for it: `refuse` makes it throw. */
const os = vi.hoisted(() => ({
  refuse: false,
  keys: new Map<string, string>(),
  calls: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    os.calls.push({ cmd, args });
    if (os.refuse) throw new Error("no secret service");
    if (cmd === "set_api_key") os.keys.set(args.connection as string, args.key as string);
    if (cmd === "delete_api_key") os.keys.delete(args.connection as string);
    if (cmd === "has_api_key") return os.keys.has(args.connection as string);
    return null;
  },
  Channel: class {},
}));

const keys = await import("./keys");

const openai = { id: "c_openai01", kind: "openai" as const, baseURL: "https://api.openai.com/v1" };
const ollama = { id: "c_local001", kind: "ollama" as const, baseURL: "http://localhost:11434/v1" };

beforeEach(() => {
  os.refuse = false;
  os.keys.clear();
  os.calls.length = 0;
  keys.__resetKeysForTests();
});

describe("key state", () => {
  it("is missing until the OS store is asked, then stored or missing as it says", async () => {
    expect(keys.keyState(openai)).toBe("missing");
    expect(keys.keyStateKnown(openai)).toBe(false);
    expect(await keys.refreshKeyState(openai)).toBe("missing");
    expect(keys.keyStateKnown(openai)).toBe(true);
    os.keys.set("c_openai01", "sk");
    expect(await keys.refreshKeyState(openai)).toBe("stored");
    expect(os.calls).toContainEqual({ cmd: "has_api_key", args: { connection: "c_openai01" } });
  });

  it("an Ollama connection needs no key and never asks", async () => {
    expect(keys.keyState(ollama)).toBe("none");
    expect(keys.keyStateKnown(ollama)).toBe(true);
    expect(await keys.saveKey(ollama, "anything")).toBe("none");
    expect(os.calls).toEqual([]);
  });

  it("an unreachable OS store reads as no key, without throwing", async () => {
    os.refuse = true;
    expect(await keys.refreshKeyState(openai)).toBe("missing");
  });
});

describe("saving", () => {
  it("saves a trimmed key bound to the connection's base URL; the webview keeps nothing", async () => {
    expect(await keys.saveKey(openai, "  sk-live  ")).toBe("stored");
    expect(os.calls).toContainEqual({ cmd: "set_api_key", args: { connection: "c_openai01", key: "sk-live", baseUrl: "https://api.openai.com/v1" } });
    expect(keys.sessionKey("c_openai01")).toBeUndefined();
    expect(keys.hasSessionKeys()).toBe(false);
  });

  it("keeps the key in memory for this session when the OS store refuses it", async () => {
    os.refuse = true;
    const seen = vi.fn();
    keys.subscribeKeys(seen);
    expect(await keys.saveKey(openai, "sk-session")).toBe("session");
    expect(keys.keyState(openai)).toBe("session");
    expect(keys.sessionKey("c_openai01")).toBe("sk-session");
    expect(keys.hasSessionKeys()).toBe(true);
    expect(seen).toHaveBeenCalled();
  });

  it("a later save the OS store takes replaces the session key", async () => {
    os.refuse = true;
    await keys.saveKey(openai, "sk-session");
    os.refuse = false;
    expect(await keys.saveKey(openai, "sk-stored")).toBe("stored");
    expect(keys.sessionKey("c_openai01")).toBeUndefined();
  });

  it("an empty key deletes, the session key included", async () => {
    os.refuse = true;
    await keys.saveKey(openai, "sk-session");
    os.refuse = false;
    expect(await keys.saveKey(openai, "   ")).toBe("missing");
    expect(keys.sessionKey("c_openai01")).toBeUndefined();
    expect(os.calls).toContainEqual({ cmd: "delete_api_key", args: { connection: "c_openai01" } });
  });
});

describe("a pasted key (47.0)", () => {
  it("loses a Bearer prefix, surrounding space and invisible characters before it is stored", async () => {
    expect(await keys.saveKey(openai, "  BeArEr \u200Bsk-abc123\uFEFF \n")).toBe("stored");
    expect(os.keys.get("c_openai01")).toBe("sk-abc123");
  });

  it("loses bidi marks, embeddings, isolates and soft hyphens too (v47 review)", async () => {
    for (const mark of ["\u200E", "\u200F", "\u00AD", "\u202A", "\u202B", "\u202C", "\u202D", "\u202E", "\u2066", "\u2067", "\u2068", "\u2069"]) {
      expect(keys.cleanKey(`${mark}sk-abc${mark}123${mark}`)).toBe("sk-abc123");
    }
    expect(await keys.saveKey(openai, "\u2067\u200Fsk-rtl\u00AD456\u2069")).toBe("stored");
    expect(os.keys.get("c_openai01")).toBe("sk-rtl456");
  });

  it("still refuses visible characters a key cannot have, next to the cleaned ones", async () => {
    await expect(keys.saveKey(openai, "\u200Esk-abc\u00A0123")).rejects.toBeInstanceOf(keys.KeyFormatError);
    await expect(keys.saveKey(openai, "\u202Bsk-é")).rejects.toBeInstanceOf(keys.KeyFormatError);
  });

  it("is refused with a format error — never kept for the session — when it is still not a key", async () => {
    await expect(keys.saveKey(openai, "sk-abc 123")).rejects.toBeInstanceOf(keys.KeyFormatError);
    await expect(keys.saveKey(openai, "sk-ключ")).rejects.toMatchObject({ i18nKey: "llm.apiKeyMalformed" });
    expect(keys.keyState(openai)).toBe("missing");
    expect(keys.sessionKey("c_openai01")).toBeUndefined();
    expect(os.calls.some((c) => c.cmd === "set_api_key")).toBe(false);
  });

  it("is still kept for the session when the OS store refuses a well-formed key", async () => {
    os.refuse = true;
    expect(await keys.saveKey(openai, "Bearer sk-ok")).toBe("session");
    expect(keys.sessionKey("c_openai01")).toBe("sk-ok");
  });
});
