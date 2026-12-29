import en from "../i18n/locales/en.json";
import zhCN from "../i18n/locales/zh-CN.json";

/**
 * Whether `msg` names HTTP status `code` as a number of its own, not as digits
 * inside another ("140153 tokens" is not a 401) (v31 R-18).
 */
function mentionsStatus(msg: string, code: number): boolean {
  return new RegExp(`(?<![\\w.])${code}(?![\\w.])`).test(msg);
}

export type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

/** Where the LLM call originated — drives image-error copy (agent vs background scan). */
export type LlmErrorKind = "agent" | "scan" | "general";

const API_CALL_ERROR_SYM = Symbol.for("vercel.ai.error.AI_APICallError");
const STREAM_PROVIDER_ERROR_SYM = Symbol.for("vercel.ai.error.AI_StreamProviderError");

interface ApiCallErrorLike extends Error {
  responseHeaders?: Record<string, string>;
  url?: string;
  statusCode?: number;
  responseBody?: unknown;
  data?: unknown;
}

interface StreamProviderErrorLike extends Error {
  statusCode?: number;
  data?: unknown;
}

function isApiCallError(err: unknown): err is ApiCallErrorLike {
  if (!err || typeof err !== "object") return false;
  const rec = err as Record<PropertyKey, unknown>;
  return rec[API_CALL_ERROR_SYM] === true || rec.name === "AI_APICallError";
}

function isStreamProviderError(err: unknown): err is StreamProviderErrorLike {
  if (!err || typeof err !== "object") return false;
  const rec = err as Record<PropertyKey, unknown>;
  return rec[STREAM_PROVIDER_ERROR_SYM] === true || rec.name === "AI_StreamProviderError";
}

/**
 * A request longer than the model takes, in each provider's own words (57.0): OpenAI and those that copy it,
 * llama.cpp, LM Studio, Gemini, Anthropic, Moonshot, DashScope, Ollama. "Tokens per minute" is a rate, not this.
 */
const TOO_LONG_CODE = /context_length_exceeded|context_too_long|prompt_too_long|exceed_context_size_error|request_too_large/;
const TOO_LONG = new RegExp(
  [
    "maximum context length|exceeds (?:the )?(?:model'?s? )?context (?:length|window)|prompt is too long|input is too long|too many tokens",
    "exceeds the available context size",
    "trying to keep the first \\d+ tokens|tokens to keep from the initial prompt is greater than the context length",
    "input token count.{0,24}exceeds the maximum number of tokens",
    "input length and `?max_tokens`? exceed context limit",
    "exceeded model token limit|input token length (?:is )?too long|max_tokens exceeds the model specification",
    "range of input length should be|input token length exceeds the context limit",
  ].join("|"),
  "i",
);
/** The key itself, whatever the status: Gemini answers a wrong one with 400. */
const BAD_KEY = /api[ _]key (?:is )?(?:not valid|invalid|expired)|(?:invalid|incorrect) api[ _]key/i;

/** True when the provider rejected a multimodal / image payload. */
export function isImageInputError(error: unknown): boolean {
  const unwrapped = unwrapApiError(error);
  const msg = unwrapped instanceof Error ? unwrapped.message : String(unwrapped);
  const m = msg.toLowerCase();
  // The transport hands the chat its error already worded for the reader (v31.4).
  if ([en.llm.agentImageNotSupported, zhCN.llm.agentImageNotSupported].includes(msg.trim())) return true;
  if (m.includes("does not support image") || m.includes("image input")) return true;
  if (m.includes("failed to download image")) return true;
  if (m.includes("multimodal") && (m.includes("not support") || m.includes("unsupported"))) {
    return true;
  }
  if (
    m.includes("vision") &&
    (m.includes("not support") || m.includes("unsupported") || m.includes("not allowed"))
  ) {
    return true;
  }
  return false;
}

export function imageInputErrorMessage(t: TranslateFn | undefined, kind: LlmErrorKind): string {
  if (kind === "agent") {
    return (
      t?.("llm.agentImageNotSupported") ??
      "The assistant model rejected an image of the page — pick a model that reads images in Settings → Models. The page text still works."
    );
  }
  return (
    t?.("llm.visionNotSupported") ??
    "This model does not support image input — pick another model for scans in Settings → Models."
  );
}

function parseApiErrorBody(body: unknown): string | null {
  if (!body) return null;
  const text = typeof body === "string" ? body : null;
  if (!text?.trim()) return null;
  try {
    const whole: unknown = JSON.parse(text);
    // Gemini wraps the error in an array; LM Studio and Ollama send it as a bare string (57.0).
    const first = (Array.isArray(whole) ? whole[0] : whole) as { error?: unknown } | null;
    if (typeof first?.error === "string" && first.error.trim()) return first.error.trim();
    const parsed = first as {
      error?: {
        message?: string;
        metadata?: { raw?: unknown; provider_name?: unknown };
      };
      message?: string;
    };
    const raw = parsed.error?.metadata?.raw;
    if (typeof raw === "string" && raw.trim()) {
      const trimmed = raw.trim();
      if (trimmed.toLowerCase() !== "provider returned error") {
        return trimmed;
      }
    }
    const msg = parsed.error?.message ?? parsed.message;
    if (typeof msg === "string" && msg.trim()) {
      const provider = parsed.error?.metadata?.provider_name;
      if (
        typeof provider === "string" &&
        provider.trim() &&
        msg.trim().toLowerCase() === "provider returned error"
      ) {
        return `${msg.trim()} (${provider.trim()})`;
      }
      return msg.trim();
    }
  } catch {
    return null;
  }
  return null;
}

function nextErrorInChain(err: unknown): unknown {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { lastError?: unknown; errors?: unknown[]; cause?: unknown };
  if (e.lastError && e.lastError !== err) return e.lastError;
  if (Array.isArray(e.errors) && e.errors.length > 0) {
    const last = e.errors[e.errors.length - 1];
    if (last && last !== err) return last;
  }
  if (e.cause && e.cause !== err) return e.cause;
  return undefined;
}

function unwrapApiError(error: unknown): unknown {
  if (isApiCallError(error)) {
    const fromBody = parseApiErrorBody(error.responseBody);
    if (fromBody) return new Error(fromBody);
  }
  if (isStreamProviderError(error) && error.data != null) {
    const fromData = parseApiErrorBody(
      typeof error.data === "string" ? error.data : JSON.stringify(error.data),
    );
    if (fromData && fromData !== error.message) return new Error(fromData);
  }
  // A piece of the stream that is an error in a shape the SDK does not know: what it says, not the schema's complaint.
  if (error instanceof Error && error.name === "AI_TypeValidationError") {
    const said = parseApiErrorBody(JSON.stringify((error as Error & { value?: unknown }).value ?? null));
    if (said) return new Error(said);
  }
  if (error instanceof Error) {
    const next = nextErrorInChain(error);
    if (next) return unwrapApiError(next);
  }
  return error;
}

interface ApiErrorFields {
  code?: string;
  type?: string;
  url?: string;
  statusCode?: number;
  cannotConnect?: boolean;
}

function fieldsFromJson(value: unknown, out: ApiErrorFields): void {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return;
    }
  }
  if (Array.isArray(parsed)) parsed = parsed[0];
  if (!parsed || typeof parsed !== "object") return;
  const root = parsed as { error?: unknown; code?: unknown; type?: unknown };
  const inner =
    root.error && typeof root.error === "object"
      ? (root.error as { code?: unknown; type?: unknown })
      : root;
  if (out.code === undefined && (typeof inner.code === "string" || typeof inner.code === "number")) {
    out.code = String(inner.code);
  }
  if (out.type === undefined && typeof inner.type === "string") out.type = inner.type;
}

function readApiErrorFields(error: unknown): ApiErrorFields {
  const out: ApiErrorFields = {};
  const visited = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !visited.has(current)) {
    visited.add(current);
    if (isApiCallError(current)) {
      out.url ??= current.url;
      if (typeof current.statusCode === "number") out.statusCode ??= current.statusCode;
      if (current.message.startsWith("Cannot connect to API")) out.cannotConnect = true;
      fieldsFromJson(current.responseBody, out);
      fieldsFromJson(current.data, out);
    } else if (isStreamProviderError(current)) {
      if (typeof current.statusCode === "number") out.statusCode ??= current.statusCode;
      fieldsFromJson(current.data, out);
    } else if (current instanceof Error) {
      const errCode = (current as Error & { code?: unknown }).code;
      if (out.code === undefined && typeof errCode === "string") out.code = errCode;
      if (current.message.startsWith("Cannot connect to API")) out.cannotConnect = true;
    } else {
      fieldsFromJson(current, out);
    }
    current = nextErrorInChain(current);
  }
  return out;
}

/** How long a rate-limited reply asked to be left alone (`Retry-After`), in seconds; undefined when it did not say. */
export function retryAfterSeconds(error: unknown): number | undefined {
  for (let e = error; e; e = nextErrorInChain(e)) {
    if (!isApiCallError(e) || e.statusCode !== 429) continue;
    const said = e.responseHeaders?.["retry-after"];
    if (!said) continue;
    const seconds = /^\s*\d+(?:\.\d+)?\s*$/.test(said) ? Number(said) : (Date.parse(said) - Date.now()) / 1000;
    if (seconds > 0) return Math.ceil(seconds);
  }
  return undefined;
}

/** Whether the server refused the request for what is in it: the same one sent again is refused again. */
export function isRefusedRequest(error: unknown): boolean {
  const { statusCode, code } = readApiErrorFields(error);
  return [400, 413, 422].includes(statusCode ?? Number(code));
}

function providerNameFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }
  if (host.endsWith("deepseek.com")) return "DeepSeek";
  if (host.endsWith("openai.com")) return "OpenAI";
  if (host.endsWith("openrouter.ai")) return "OpenRouter";
  return host || undefined;
}

function isLocalUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

/** HTTP statuses formatLlmErrorWith words specifically. */
const KNOWN_STATUSES = new Set([401, 402, 403, 404, 429, 503, 529]);

export function formatLlmError(
  error: unknown,
  t?: TranslateFn,
  kind: LlmErrorKind = "general",
): string {
  return formatLlmErrorWith(error, t, kind, {});
}

function formatLlmErrorWith(
  error: unknown,
  t: TranslateFn | undefined,
  kind: LlmErrorKind,
  inherited: ApiErrorFields,
): string {
  const unwrapped = unwrapApiError(error);
  const fields = { ...inherited, ...readApiErrorFields(error) };
  const statusCode =
    fields.statusCode ??
    (isApiCallError(unwrapped)
      ? unwrapped.statusCode
      : isApiCallError(error)
        ? error.statusCode
        : isStreamProviderError(error)
          ? error.statusCode
          : /^[1-5]\d\d$/.test(fields.code ?? "")
            ? // OpenRouter's in-stream error frame carries the HTTP status as `error.code`.
              Number(fields.code)
            : undefined);
  // A 200 whose reply stopped arriving is a lost connection, not an answer of the service (54.0).
  const hasStatus = typeof statusCode === "number" && statusCode >= 300;
  const code = `${fields.code ?? ""} ${fields.type ?? ""}`.toLowerCase();

  if (unwrapped instanceof Error) {
    const msg = unwrapped.message;
    const lower = msg.toLowerCase();
    if (msg === "An error occurred.") {
      const cause = (unwrapped as Error & { cause?: unknown }).cause;
      if (cause) return formatLlmErrorWith(cause, t, kind, fields);
    }
    if (isImageInputError(unwrapped)) {
      return imageInputErrorMessage(t, kind);
    }
    // A known status (429, 401, ...) says more than OpenRouter's generic wording,
    // so those fall through to the status checks below.
    if (
      !KNOWN_STATUSES.has(statusCode ?? 0) &&
      (msg === "Provider returned error" ||
      msg.toLowerCase() === "provider returned error" ||
      /^Provider returned error\s*\(/i.test(msg))
    ) {
      return (
        t?.("llm.providerReturnedError") ??
        "The upstream model provider rejected the request — try openai/gpt-4o-mini (OpenRouter), another provider, or retry shortly. Text-based page reading still works without a vision model."
      );
    }
    if (msg.includes("/responses")) {
      return (
        t?.("llm.misconfiguredEndpoint") ??
        "Provider misconfiguration: expected Chat Completions endpoint."
      );
    }
    // Before the status codes: a context-length message is full of numbers
    // ("140153 tokens"), and one of them can contain "401" or "429" (v31 R-18).
    if (
      TOO_LONG_CODE.test(code) ||
      TOO_LONG.test(msg)
    ) {
      return (
        t?.("llm.contextTooLong") ??
        "The conversation is too long for this model — start a new chat, or choose a model with a larger context window."
      );
    }
    if (
      statusCode === 401 ||
      BAD_KEY.test(msg) ||
      // A 403 is as often a region, a model this account may not use, or a policy (51.0): only one about the key is the key.
      (statusCode === 403 && /api[ _-]?key|authenticat|unauthori[sz]ed|credential/i.test(msg)) ||
      (!hasStatus && (mentionsStatus(msg, 401) || msg.toLowerCase().includes("authentication")))
    ) {
      return (
        t?.("llm.invalidApiKey") ?? "Invalid API key — check the connection in Settings → Models."
      );
    }
    if (lower.includes("does not support tools") || lower.includes("support tool use")) {
      return (
        t?.("llm.modelNoTools") ??
        "This model can’t use tools, which the assistant needs — choose a model that supports tools in Settings → Models."
      );
    }
    if (statusCode === 404 || (!hasStatus && mentionsStatus(msg, 404))) {
      return (
        t?.("llm.notFound") ??
        "Model or endpoint not found — verify base URL and model name."
      );
    }
    if (
      statusCode === 402 ||
      /insufficient_quota|insufficient_balance|exceeded_current_quota|billing_hard_limit/.test(code) ||
      /insufficient (balance|quota|credits?)|exceeded your current quota|requires more credits/i.test(
        msg,
      )
    ) {
      const provider = providerNameFromUrl(fields.url);
      return provider
        ? (t?.("llm.insufficientBalance", { provider }) ??
            `Your ${provider} account is out of credit — top up your balance at ${provider}, then try again.`)
        : (t?.("llm.insufficientBalanceGeneric") ??
            "Your provider account is out of credit — top up your balance with the provider, then try again.");
    }
    if (
      statusCode === 429 ||
      (!hasStatus && (mentionsStatus(msg, 429) || lower.includes("rate limit")))
    ) {
      const seconds = retryAfterSeconds(error);
      if (seconds !== undefined && t) return t("llm.rateLimitedFor", { seconds });
      return t?.("llm.rateLimited") ?? "The AI provider has had too many requests from this account. Wait a minute, then try again.";
    }
    if (
      statusCode === 503 ||
      statusCode === 529 ||
      /overloaded/.test(code) ||
      // "Internal Server Error" said nothing to the reader (54.0); a reason the provider gave is kept.
      (statusCode === 500 && (/^\W*(?:internal server error|server error|error)?\W*$|server had an error/i.test(msg) || /<html\b|<!doctype\b/i.test(msg))) ||
      ((statusCode === 502 || statusCode === 504) &&
        (/<html\b|<!doctype\b/i.test(msg) ||
          /bad gateway|gateway time-?out|connection refused|timed out|upstream connect error/i.test(
            msg,
          ))) ||
      (!hasStatus && /server overloaded|service unavailable/i.test(msg))
    ) {
      return (
        t?.("llm.providerOverloaded") ??
        "The AI provider could not answer just now. The fault is on its side: try again in a minute."
      );
    }
    // `LOCAL_REFUSED` in model_proxy.rs: the reader's own no, not a network fault.
    if (!hasStatus && lower.includes("was not allowed to contact this address")) {
      return (
        t?.("llm.localRefused") ??
        "You did not allow PageWise to contact this address. Try again in half a minute to be asked once more."
      );
    }
    if (
      !hasStatus &&
      (lower.includes("network") ||
        lower.includes("without a finish reason") ||
        lower.includes("fetch failed") ||
        lower.includes("failed to fetch") ||
        lower.includes("load failed") ||
        lower.includes("econnrefused") ||
        lower.includes("connection refused") ||
        lower.includes("enotfound") ||
        /econnrefused|enotfound|econnreset|etimedout/.test(code) ||
        fields.cannotConnect)
    ) {
      // Its reply had begun, so it was reached: the connection was lost (56.0).
      const answered = (statusCode !== undefined && statusCode < 300) || lower.includes("without a finish reason");
      if (isLocalUrl(fields.url) && !answered) {
        return (
          t?.("llm.localServerUnreachable") ??
          "Could not reach the local model server — is Ollama running?"
        );
      }
      return (
        t?.("llm.networkError") ??
        "The connection was lost. Check your network and try again. Using Ollama? Make sure it is running."
      );
    }
    if (
      msg.toLowerCase().includes("reasoning_effort") ||
      msg.toLowerCase().includes("unknown variant `none`")
    ) {
      return (
        t?.("llm.reasoningNotSupported") ??
        "This provider does not support the reasoning setting — set Thinking to Automatic in Settings → Models."
      );
    }
    // Refused, with no reason given.
    if (statusCode === 403 && (/^\s*(?:forbidden|error|403)?[.\s]*$/i.test(msg) || /<html\b|<!doctype\b/i.test(msg))) {
      return (
        t?.("llm.providerReturnedError") ??
        "The upstream model provider rejected the request — try openai/gpt-4o-mini (OpenRouter), another provider, or retry shortly. Text-based page reading still works without a vision model."
      );
    }
    return msg;
  }
  if (typeof error === "string") {
    return formatLlmErrorWith(new Error(error), t, kind, fields);
  }
  if (error && typeof error === "object") {
    const fromObject = parseApiErrorBody(JSON.stringify(error));
    if (fromObject) return formatLlmErrorWith(new Error(fromObject), t, kind, fields);
  }
  return String(error);
}

/** Unwrap AI SDK masked errors for chat UI. */
export function formatAgentError(error: unknown, t?: TranslateFn): string {
  if (error == null) {
    return t?.("agent.errorUnknown") ?? "Unknown error";
  }
  if (error instanceof Error || typeof error === "object") {
    return formatLlmError(error, t, "agent");
  }
  return formatLlmError(String(error), t, "agent");
}
