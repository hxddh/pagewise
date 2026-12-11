/**
 * Testing a saved connection: one tool call on a model (the assistant needs
 * tools), and — when the vision role uses this connection — one tiny image.
 * Every connection is saved before it is tested (docs/MODEL-CONFIG.md), so a
 * test always has a configured origin; `apiKey` is a key typed but not saved.
 */
import { generateText, tool } from "ai";
import { z } from "zod";
import { CONNECTION_TEST_TIMEOUT_MS } from "../lib/agent-timeouts";
import { formatLlmError, imageInputErrorMessage, type TranslateFn } from "../lib/llm-errors";
import { ensureCapabilities } from "./capabilities";
import { keyState } from "./keys";
import { assistantCallOptions, visionCallOptions } from "./policy";
import { languageModel } from "./registry";
import { loadModelConfig } from "./store";
import { boundRole, type Connection, type ResolvedRole, type RoleId } from "./types";

/** Minimal valid JPEG for the image test. */
const PROBE_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
  0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
  0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20,
  0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27,
  0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x1f, 0x00, 0x00, 0x01, 0x05, 0x01, 0x01,
  0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04,
  0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0xff, 0xc4, 0x00, 0xb5, 0x10, 0x00, 0x02, 0x01, 0x03,
  0x03, 0x02, 0x04, 0x03, 0x05, 0x05, 0x04, 0x04, 0x00, 0x00, 0x01, 0x7d, 0x01, 0x02, 0x03, 0x00,
  0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32,
  0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72,
  0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35,
  0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55,
  0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75,
  0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94,
  0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2,
  0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9,
  0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6,
  0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa, 0xff, 0xda,
  0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xfb, 0xd5, 0xdb, 0x20, 0xa8, 0xf8, 0x07, 0xff,
  0xd9,
]);

export interface TestOptions {
  t?: TranslateFn;
  /** A key typed for this test and not yet saved. */
  apiKey?: string;
  signal?: AbortSignal;
}

function deadline(signal?: AbortSignal): AbortSignal {
  // A health check that has not answered in thirty seconds has answered.
  const timeout = AbortSignal.timeout(CONNECTION_TEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function prepared(connection: Connection, model: string, role: RoleId, opts: TestOptions): Promise<ResolvedRole> {
  const t = opts.t;
  if (!model.trim()) throw new Error(t?.("llm.modelRequired") ?? "Model ID is required");
  if (!connection.baseURL.trim()) throw new Error(t?.("llm.baseUrlRequired") ?? "Base URL is required");
  if (!opts.apiKey?.trim() && keyState(connection) === "missing") {
    throw new Error(t?.("llm.apiKeyRequired") ?? "API key is required");
  }
  const capabilities = await ensureCapabilities(connection, model, opts.signal);
  return { role, connection, model: model.trim(), capabilities };
}

/** One tool call on `model`: the assistant's requirement. Returns the model's reply. */
export async function testToolCall(connection: Connection, model: string, opts: TestOptions = {}): Promise<string> {
  const role = await prepared(connection, model, "assistant", opts);
  if (!role.capabilities.tools) {
    throw new Error(
      opts.t?.("llm.toolsNotSupported", { model: role.model }) ??
        `Model "${role.model}" does not support tool calling required by the agent.`,
    );
  }
  const call = assistantCallOptions(role, "auto", "auto", { finalStep: false, hasEvidence: false });
  try {
    const { text } = await generateText({
      model: languageModel(role, opts.apiKey ? { apiKey: opts.apiKey } : undefined),
      ...(call.reasoning ? { reasoning: call.reasoning } : {}),
      ...(call.providerOptions ? { providerOptions: call.providerOptions } : {}),
      tools: {
        ping: tool({
          description: "Health check — reply with pong",
          inputSchema: z.object({}),
          execute: async () => "pong",
        }),
      },
      prompt: "Call the ping tool once, then reply OK.",
      abortSignal: deadline(opts.signal),
    });
    return text.trim();
  } catch (e) {
    throw new Error(formatLlmError(e, opts.t));
  }
}

/** One tiny image on `model`: the vision role's requirement. Returns the model's reply. */
export async function testImage(connection: Connection, model: string, opts: TestOptions = {}): Promise<string> {
  const role = await prepared(connection, model, "vision", opts);
  if (!role.capabilities.vision) throw new Error(imageInputErrorMessage(opts.t, "scan"));
  const call = visionCallOptions(role);
  try {
    const { text } = await generateText({
      model: languageModel(role, opts.apiKey ? { apiKey: opts.apiKey } : undefined),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "If you can see an image, reply with exactly OK." },
            { type: "file", data: PROBE_JPEG, mediaType: "image/jpeg" },
          ],
        },
      ],
      ...(call.reasoning ? { reasoning: call.reasoning } : {}),
      maxOutputTokens: call.maxOutputTokens,
      ...(call.providerOptions ? { providerOptions: call.providerOptions } : {}),
      abortSignal: deadline(opts.signal),
    });
    return text.trim();
  } catch (e) {
    throw new Error(formatLlmError(e, opts.t, "scan"));
  }
}

/** One step's outcome. */
export type TestOutcome = { ok: true; reply: string } | { ok: false; error: string };

/**
 * Test a saved connection as the config uses it: a tool call on `model` (or the
 * assistant's model when the assistant is on this connection), and an image on
 * the vision role's model when the vision role is set on this connection.
 */
export async function testConnection(
  connection: Connection,
  model?: string,
  opts: TestOptions = {},
): Promise<{ tools: TestOutcome; image?: TestOutcome }> {
  const config = await loadModelConfig();
  const toolModel =
    model?.trim() || (config.roles.assistant?.connection === connection.id ? config.roles.assistant.model : "");
  const run = async (fn: () => Promise<string>): Promise<TestOutcome> => {
    try {
      return { ok: true, reply: await fn() };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  };
  const tools = await run(() => testToolCall(connection, toolModel, opts));
  const vision = boundRole(config, "vision");
  if (!vision || vision.connection !== connection.id) return { tools };
  return { tools, image: await run(() => testImage(connection, vision.model, opts)) };
}
