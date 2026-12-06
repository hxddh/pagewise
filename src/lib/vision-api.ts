import { APICallError } from "ai";
import { formatLlmError, resolveBaseURL, validateModel } from "./llm";
import { modelFetch } from "./model-fetch";
import { addDocumentVisionUsage, addIndexUsage } from "./usage-tracker";
import type { LlmSettings } from "./types";

/** Encode JPEG bytes as a data URL (OpenRouter requires this, not raw base64). */
export function imageBytesToDataUrl(bytes: Uint8Array, mediaType = "image/jpeg"): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mediaType};base64,${btoa(binary)}`;
}

/** No Authorization header: `modelFetch` has Rust add the key for the provider's host (39.0). */
function visionHeaders(settings: LlmSettings): HeadersInit {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (settings.provider === "openrouter") {
    headers["HTTP-Referer"] = "https://pagewise.app";
    headers["X-Title"] = "PageWise";
  }
  return headers;
}

function parseChatCompletionText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const choices = (body as { choices?: Array<{ message?: { content?: unknown } }> }).choices;
  const content = choices?.[0]?.message?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === "object" && "text" in part && typeof part.text === "string"
          ? part.text
          : "",
      )
      .join("")
      .trim();
  }
  return "";
}

function parseChatCompletionUsage(
  body: unknown,
): { inputTokens?: number; outputTokens?: number } | undefined {
  if (!body || typeof body !== "object") return undefined;
  const usage = (
    body as {
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        input_tokens?: number;
        output_tokens?: number;
      };
    }
  ).usage;
  if (!usage) return undefined;
  return {
    inputTokens: usage.prompt_tokens ?? usage.input_tokens,
    outputTokens: usage.completion_tokens ?? usage.output_tokens,
  };
}

/** OpenAI-compatible chat/completions with a single JPEG image (bypasses SDK base64 URL bug). */
export async function generateVisionText(
  settings: LlmSettings,
  prompt: string,
  imageJpeg: Uint8Array,
  options: {
    signal?: AbortSignal;
    mediaType?: string;
    attributeUsage?: boolean;
    /**
     * Book this call's tokens to a document instead of to the run. The on-view
     * prefetch has no message to charge, and the run tracker is reset by the
     * next question; the document keeps the total (18.0).
     */
    attributeToDocument?: string;
  } = {},
): Promise<string> {
  const modelError = validateModel(settings);
  if (modelError) {
    throw new Error(formatLlmError(new Error(modelError), undefined, "scan"));
  }

  const baseURL = resolveBaseURL(settings);
  const url = `${baseURL}/chat/completions`;
  const dataUrl = imageBytesToDataUrl(imageJpeg, options.mediaType ?? "image/jpeg");

  const lowerModel = settings.model.trim().toLowerCase();
  const isReasoningVision =
    /(?:^|[-/:])(?:o[1-9]|gpt-[5-9]|gemini-(?:2\.5|3)|qwen3|qwq|reasoner|thinking)/.test(lowerModel);
  const payload: Record<string, unknown> = {
    model: settings.model,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: dataUrl } },
        ],
      },
    ],
  };
  if (isReasoningVision && settings.provider !== "ollama") {
    payload.reasoning_effort = "low";
  }
  if (settings.provider === "ollama") {
    payload.options = { num_ctx: 8192 };
  }

  let response: Response;
  let raw: string;
  try {
    response = await modelFetch(settings)(url, {
      method: "POST",
      headers: visionHeaders(settings),
      signal: options.signal,
      body: JSON.stringify(payload),
    });
    raw = await response.text();
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
      throw err;
    }
    const apiErr = new APICallError({
      message: `Cannot connect to API: ${err instanceof Error ? err.message : String(err)}`,
      url,
      requestBodyValues: {},
      cause: err,
      isRetryable: true,
    });
    throw new Error(formatLlmError(apiErr, undefined));
  }

  if (!response.ok) {
    const apiErr = new APICallError({
      message: response.statusText || `HTTP ${response.status}`,
      url,
      requestBodyValues: {},
      statusCode: response.status,
      responseHeaders: Object.fromEntries(response.headers.entries()),
      responseBody: raw,
      isRetryable: response.status >= 429,
    });
    throw new Error(formatLlmError(apiErr, undefined));
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(formatLlmError(new Error("Invalid response from vision model")));
  }
  const errObj = (parsed as { error?: { message?: unknown } | string } | null)?.error;
  if (errObj) {
    const msg =
      typeof errObj === "string"
        ? errObj
        : typeof errObj.message === "string" && errObj.message
          ? errObj.message
          : "Vision provider returned an error";
    const apiErr = new APICallError({
      message: msg,
      url,
      requestBodyValues: {},
      statusCode: 502,
      responseBody: raw,
      isRetryable: true,
    });
    throw new Error(formatLlmError(apiErr, undefined));
  }
  const usage = parseChatCompletionUsage(parsed);
  // Only count usage the caller attributes to the current agent run (a tool
  // page-read). Background sweeps, on-view prefetch, and the connection probe
  // pass false so their tokens don't land on an unrelated chat message — the
  // prefetch's go to the document instead (18.0).
  if (usage && options.attributeUsage) {
    addIndexUsage({
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
    });
  } else if (usage && options.attributeToDocument) {
    addDocumentVisionUsage(options.attributeToDocument, usage);
  }
  return parseChatCompletionText(parsed);
}
