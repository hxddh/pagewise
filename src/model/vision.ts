/**
 * Reading an image with the vision role: scans of pages with no text, and
 * figures for an assistant that cannot see. One SDK `generateText` call with
 * an image file part, on the vision role's connection, with the same proxy
 * fetch, retries and reasoning rules as every other call (docs/MODEL-CONFIG.md,
 * "Vision"). The SDK writes the image as a `data:` URL for every provider kind
 * (vision.test.ts pins the request body), so nothing here builds requests by hand.
 */
import { generateText } from "ai";
import { formatLlmError, type TranslateFn } from "../lib/llm-errors";
import { addDocumentVisionUsage, addIndexUsage } from "../lib/usage-tracker";
import { keyState } from "./keys";
import { SIDE_CALL_TIMEOUT_MS, visionCallOptions } from "./policy";
import { languageModel } from "./registry";
import { ensureRole } from "./roles";
import type { ResolvedRole } from "./types";

/** Why a page read failed when the model stopped at its output limit. */
export const SCAN_CUT_OFF = "The scan model stopped before the end of the page, so its text was not kept.";

/** The vision role, ready to call, or null when nothing configured can see. */
export async function visionRole(signal?: AbortSignal): Promise<ResolvedRole | null> {
  const role = await ensureRole("vision", signal);
  return role && role.capabilities.vision ? role : null;
}

/** Whether a model can read images now (a vision role that can see). Never throws. */
export async function visionAvailable(): Promise<boolean> {
  try {
    return (await visionRole()) !== null;
  } catch {
    return false;
  }
}

/** Throws the reader-facing "API key is required" when the role's connection has no key. */
export function assertRoleKey(role: Pick<ResolvedRole, "connection">, t?: TranslateFn): void {
  if (keyState(role.connection) === "missing") {
    throw new Error(t?.("llm.apiKeyRequired") ?? "API key is required");
  }
}

export interface ReadImageOptions {
  signal?: AbortSignal;
  /** Count the tokens on the current run (a `look` the assistant asked for). */
  attributeUsage?: boolean;
  /**
   * Book this call's tokens to a document instead of to the run. The on-view
   * prefetch has no message to charge, and the run tracker is reset by the
   * next question; the document keeps the total.
   */
  attributeToDocument?: string;
  /** A resolved vision role, when the caller already has one. */
  role?: ResolvedRole;
}

/**
 * What the vision model reads in `image`, given `prompt`. Throws an error worded
 * for the reader (`formatLlmError`, scan wording); an abort is rethrown as is.
 */
export async function readImage(
  prompt: string,
  image: { bytes: Uint8Array; mediaType: string },
  options: ReadImageOptions = {},
): Promise<string> {
  const role = options.role ?? (await visionRole(options.signal));
  if (!role) throw new Error(formatLlmError(new Error("This model does not support image input"), undefined, "scan"));
  assertRoleKey(role);
  const call = visionCallOptions(role);
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(SIDE_CALL_TIMEOUT_MS)])
    : AbortSignal.timeout(SIDE_CALL_TIMEOUT_MS);
  try {
    const { text, totalUsage, finishReason } = await generateText({
      model: languageModel(role),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "file", data: image.bytes, mediaType: image.mediaType },
          ],
        },
      ],
      ...(call.reasoning ? { reasoning: call.reasoning } : {}),
      maxOutputTokens: call.maxOutputTokens,
      ...(call.providerOptions ? { providerOptions: call.providerOptions } : {}),
      abortSignal: signal,
    });
    const usage = { inputTokens: totalUsage.inputTokens ?? 0, outputTokens: totalUsage.outputTokens ?? 0 };
    // Only usage the caller attributes to the current run (a tool's read) is
    // counted on it. Background sweeps and the connection test pass neither;
    // the on-view prefetch books to the document.
    if (options.attributeUsage) addIndexUsage(usage);
    else if (options.attributeToDocument) addDocumentVisionUsage(options.attributeToDocument, usage);
    // A transcription cut off at the output limit is not the page: failing it
    // keeps a partial text out of the page cache, so the page can be read again.
    if (finishReason === "length") throw new Error(SCAN_CUT_OFF);
    return text.trim();
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === "AbortError")) throw err;
    throw new Error(formatLlmError(err, undefined, "scan"));
  }
}
