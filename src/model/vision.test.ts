import { generateText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The vision call's request body, per kind. 7.1.4 of the AI SDK writes an
 * image file part as a `data:` URL for every provider PageWise uses, so the
 * image is sent as the SDK builds it; this pins that.
 */

// No OS key store here: a saved key is kept for the session and sent with the request.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async () => {
    throw new Error("no key store in tests");
  },
  Channel: class {},
}));

const store = await import("./store");
const keys = await import("./keys");
const { clearDiscovery } = await import("./discovery");
const { __resetProvidersForTests, languageModel } = await import("./registry");
const { assertRoleKey, readImage, SCAN_CUT_OFF, visionAvailable, visionRole } = await import("./vision");
import type { Connection, ModelConfig } from "./types";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const B64 = btoa(String.fromCharCode(...PNG));

const openai: Connection = { id: "c_openai01", kind: "openai", label: "OpenAI", baseURL: "https://api.openai.com/v1" };
const openaiProxy: Connection = { ...openai, id: "c_proxy001", baseURL: "https://proxy.example.test/v1" };
const deepseek: Connection = { id: "c_deeps001", kind: "deepseek", label: "DeepSeek", baseURL: "https://api.deepseek.com" };
const compat: Connection = {
  id: "c_compat01",
  kind: "openai-compatible",
  label: "Lab",
  baseURL: "https://llm.example.test/v1",
  declared: { vision: true, tools: true, contextTokens: 32_768, reasoningEfforts: [] },
};

let finish = "stop";
let bodies: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];

beforeEach(() => {
  bodies = [];
  finish = "stop";
  keys.__resetKeysForTests();
  clearDiscovery();
  __resetProvidersForTests();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      bodies.push({ url, auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body ?? "{}")) });
      const json = url.endsWith("/responses")
        ? {
            id: "r",
            created_at: 0,
            model: "m",
            output: [{ type: "message", id: "m1", role: "assistant", status: "completed", content: [{ type: "output_text", text: " page text ", annotations: [] }] }],
            usage: { input_tokens: 10, output_tokens: 2 },
          }
        : {
            id: "c",
            object: "chat.completion",
            created: 0,
            model: "m",
            choices: [{ index: 0, message: { role: "assistant", content: " page text " }, finish_reason: finish }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          };
      return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function useVision(connection: Connection, model: string, opts: { key?: boolean; asVision?: boolean } = {}) {
  const config: ModelConfig = {
    version: 1,
    connections: [connection],
    roles: {
      assistant: { connection: connection.id, model, reasoning: "auto", verbosity: "auto" },
      vision: opts.asVision === false ? null : { connection: connection.id, model },
      quick: null,
    },
  };
  store.__resetModelStoreForTests(config);
  if (opts.key !== false) await keys.saveKey(connection, "sk-session");
}

/** The image as the request carries it, whichever API shape. */
function imageUrlOf(body: Record<string, unknown>): string | undefined {
  const turns = (body.messages ?? body.input) as Array<{ content: Array<Record<string, unknown>> }>;
  for (const turn of turns) {
    for (const part of turn.content ?? []) {
      if (part.type === "image_url") return (part.image_url as { url: string }).url;
      if (part.type === "input_image") return part.image_url as string;
    }
  }
  return undefined;
}

describe("readImage request body", () => {
  it.each([
    ["openai-compatible (chat)", compat, "lab-vl", "https://llm.example.test/v1/chat/completions"],
    ["openai on another host (chat)", openaiProxy, "gpt-4o", "https://proxy.example.test/v1/chat/completions"],
    ["openai on api.openai.com (responses)", openai, "gpt-4o", "https://api.openai.com/v1/responses"],
  ] as const)("%s: the image as a data URL, the prompt, the output limit", async (_name, connection, model, url) => {
    await useVision(connection, model);
    expect(await readImage("Transcribe this page.", { bytes: PNG, mediaType: "image/png" })).toBe("page text");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.url).toBe(url);
    expect(bodies[0]!.auth).toBe("Bearer sk-session");
    expect(imageUrlOf(bodies[0]!.body)).toBe(`data:image/png;base64,${B64}`);
    expect(JSON.stringify(bodies[0]!.body)).toContain("Transcribe this page.");
    const limit = bodies[0]!.body.max_tokens ?? bodies[0]!.body.max_completion_tokens ?? bodies[0]!.body.max_output_tokens;
    expect(limit).toBe(8000);
  });

  it("fails a transcription cut off at the output limit instead of returning part of the page", async () => {
    await useVision(compat, "lab-vl");
    finish = "length";
    await expect(readImage("Transcribe this page.", { bytes: PNG, mediaType: "image/png" })).rejects.toThrow(SCAN_CUT_OFF);
  });

  it("deepseek's chat API takes the same data URL", async () => {
    await generateText({
      model: languageModel({ connection: deepseek, model: "deepseek-v4-flash" }),
      messages: [{ role: "user", content: [{ type: "file", data: PNG, mediaType: "image/png" }] }],
      maxRetries: 0,
    });
    expect(imageUrlOf(bodies[0]!.body)).toBe(`data:image/png;base64,${B64}`);
  });

  it("the weakest reasoning level that thinks, store off on the Responses API", async () => {
    await useVision(openai, "gpt-5.6");
    await readImage("Read.", { bytes: PNG, mediaType: "image/png" });
    expect(bodies[0]!.body).toMatchObject({ store: false, reasoning: { effort: "low" } });
    expect((bodies[0]!.body.reasoning as Record<string, unknown>).summary).toBeUndefined();
  });
});

describe("the vision role", () => {
  it("falls back to the assistant only when it can see", async () => {
    await useVision(openai, "gpt-4o", { asVision: false });
    expect((await visionRole())?.model).toBe("gpt-4o");
    await useVision(deepseek, "deepseek-v4-flash", { asVision: false });
    expect(await visionRole()).toBeNull();
    expect(await visionAvailable()).toBe(false);
  });

  it("a chosen vision model that cannot see is no vision role", async () => {
    await useVision(deepseek, "deepseek-v4-flash");
    expect(await visionRole()).toBeNull();
  });

  it("no key, no call: the reader is told a key is needed", async () => {
    await useVision(compat, "lab-vl", { key: false });
    const role = await visionRole();
    expect(() => assertRoleKey(role!)).toThrow("API key is required");
    await expect(readImage("Read.", { bytes: PNG, mediaType: "image/png" })).rejects.toThrow("API key is required");
    expect(bodies).toEqual([]);
  });
});
