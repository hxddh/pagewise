import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The webview half of the 39.0 model proxy: a request goes to Rust without a
 * key, and what Rust streams back through the channel becomes a `Response`.
 */
const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
let script: (send: (m: unknown) => void, args: Record<string, unknown>) => void | Promise<void> = () => {};

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    readonly onmessage: (m: unknown) => void;
    constructor(onmessage: (m: unknown) => void = () => {}) {
      this.onmessage = onmessage;
    }
  },
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args });
    if (cmd === "model_request") {
      const channel = args.onEvent as { onmessage: (m: unknown) => void };
      // Delivered after the command returns, as Tauri's fetch path can.
      setTimeout(() => void script((m) => channel.onmessage(m), args), 0);
    }
    if (cmd === "read_file_bytes") {
      const channel = args.onChunk as { onmessage: (m: unknown) => void };
      setTimeout(() => {
        channel.onmessage({ len: 5 });
        channel.onmessage(new Uint8Array([1, 2]).buffer);
        channel.onmessage(new Uint8Array([3, 4, 5]).buffer);
      }, 0);
      return 5;
    }
    return null;
  },
}));

const { modelFetch } = await import("./model-fetch");
const { invokeBytes } = await import("./invoke-cmd");
const { STORED_KEY_PLACEHOLDER } = await import("./api-key-store");

const encode = (s: string) => new TextEncoder().encode(s).buffer;

beforeEach(() => {
  calls.length = 0;
  (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: {} };
});
afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

describe("modelFetch through Rust", () => {
  it("sends no key for a stored one, and streams the answer back as a Response", async () => {
    script = (send) => {
      send({ status: 200, statusText: "OK", headers: [["content-type", "text/event-stream"]] });
      send(encode("data: one\n\n"));
      send(encode("data: two\n\n"));
      send({ end: true });
    };
    const f = modelFetch({ provider: "openai", apiKey: STORED_KEY_PLACEHOLDER });
    const res = await f("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${STORED_KEY_PLACEHOLDER}`, "Content-Type": "application/json" },
      body: '{"model":"x"}',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(await res.text()).toBe("data: one\n\ndata: two\n\n");
    const request = calls.find((c) => c.cmd === "model_request")!.args.request as Record<string, unknown>;
    expect(request).toMatchObject({ url: "https://api.openai.com/v1/responses", method: "POST", provider: "openai", apiKey: null, body: '{"model":"x"}' });
  });

  it("passes a typed, unsaved key for Rust's origin check", async () => {
    script = (send) => {
      send({ status: 200, headers: [] });
      send({ end: true });
    };
    await modelFetch({ provider: "custom", apiKey: " sk-typed " })("http://127.0.0.1:9/v1/chat/completions", { method: "POST", body: "{}" });
    const last = calls.filter((c) => c.cmd === "model_request").pop()!;
    expect((last.args.request as Record<string, unknown>).apiKey).toBe("sk-typed");
  });

  it("hands an error status and its body to the caller, as fetch does", async () => {
    script = (send) => {
      send({ status: 401, statusText: "Unauthorized", headers: [["content-type", "application/json"]] });
      send(encode('{"error":{"message":"Incorrect API key"}}'));
      send({ end: true });
    };
    const res = await modelFetch({ provider: "openai", apiKey: "" })("https://api.openai.com/v1/chat/completions", { method: "POST", body: "{}" });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { message: "Incorrect API key" } });
  });

  it("rejects like fetch when the connection fails before an answer", async () => {
    script = (send) => send({ error: "connection refused (ECONNREFUSED)" });
    await expect(modelFetch({ provider: "ollama", apiKey: "ollama" })("http://localhost:11434/v1/chat/completions", { method: "POST", body: "{}" })).rejects.toThrow(
      /Failed to fetch: connection refused/,
    );
  });

  it("errors the body when the connection fails mid-stream", async () => {
    script = (send) => {
      send({ status: 200, headers: [] });
      send(encode("data: partial"));
      send({ error: "the connection failed while reading" });
    };
    const res = await modelFetch({ provider: "openai", apiKey: "" })("https://api.openai.com/v1/chat/completions", { method: "POST", body: "{}" });
    await expect(res.text()).rejects.toThrow(/Failed to fetch/);
  });

  it("an abort rejects at once and cancels the request in Rust", async () => {
    script = () => {}; // Rust never answers.
    const controller = new AbortController();
    const pending = modelFetch({ provider: "openai", apiKey: "" })("https://api.openai.com/v1/chat/completions", { method: "POST", body: "{}", signal: controller.signal });
    await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const id = (calls.find((c) => c.cmd === "model_request")!.args.request as { id: string }).id;
    expect(calls).toContainEqual({ cmd: "model_request_cancel", args: { id } });
  });
});

describe("invokeBytes", () => {
  it("assembles a header and slices that arrive after the command resolved", async () => {
    expect([...(await invokeBytes("read_file_bytes", { path: "/a.pdf" }))]).toEqual([1, 2, 3, 4, 5]);
  });
});
