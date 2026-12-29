import { APICallError, TypeValidationError, generateText, streamText } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { describe, expect, it } from "vitest";
import { formatAgentError } from "./llm-errors";

const t = (key: string) => key;
const refused = (body: unknown, statusCode = 400) =>
  new APICallError({ message: "Bad Request", url: "https://api.example.com/v1/chat/completions", requestBodyValues: {}, statusCode, responseBody: JSON.stringify(body) });

/** Each provider's own words for a request longer than the model takes, from its source or its documentation. */
describe("a request that is too long is said to be (57.0)", () => {
  it.each([
    ["llama.cpp", { error: { code: 400, message: "request (9021 tokens) exceeds the available context size (8192 tokens), try increasing it", type: "exceed_context_size_error", n_prompt_tokens: 9021, n_ctx: 8192 } }],
    ["LM Studio", { error: "Trying to keep the first 11149 tokens when context the overflows. However, the model is loaded with context length of only 4096 tokens, which is not enough. Try to load the model with a larger context length, or provide a shorter input" }],
    ["LM Studio, newer", { error: "The number of tokens to keep from the initial prompt is greater than the context length. Try to load the model with a larger context length, or provide a shorter input" }],
    ["Gemini", [{ error: { code: 400, message: "The input token count (1204521) exceeds the maximum number of tokens allowed (1048576).", status: "INVALID_ARGUMENT" } }]],
    ["Anthropic", { type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 215400 tokens > 200000 maximum" } }],
    ["Anthropic, with its output", { type: "error", error: { type: "invalid_request_error", message: "input length and `max_tokens` exceed context limit: 199000 + 8192 > 200000, decrease input length or `max_tokens` and try again" } }],
    ["Moonshot", { error: { type: "invalid_request_error", message: "Invalid request: Your request exceeded model token limit: 262144 (requested: 270401)" } }],
    ["Moonshot, documented", { error: { type: "invalid_request_error", message: "Input token length too long" } }],
    ["DashScope", { error: { code: "invalid_parameter_error", type: "invalid_request_error", message: "<400> InternalError.Algo.InvalidParameter: Range of input length should be [1, 129024]" } }],
  ])("%s", (_, body) => {
    expect(formatAgentError(refused(body), t)).toBe("llm.contextTooLong");
    // The same in the middle of a stream, where the SDK reports a piece that fits no schema.
    const piece = Array.isArray(body) ? body[0] : body;
    expect(formatAgentError(new TypeValidationError({ value: piece, cause: new Error("Invalid input: expected object") }), t)).toBe("llm.contextTooLong");
  });

  it("is not a rate limit, or a limit on what is written", () => {
    expect(formatAgentError(refused({ error: { message: "Rate limit reached: tokens per min (TPM): Limit 30000, Requested 41000" } }, 429), t)).toBe("llm.rateLimited");
    const range = "Range of max_tokens should be [1, 8192]";
    expect(formatAgentError(refused({ error: { message: range } }), t)).toBe(range);
  });
});

it("says a wrong Gemini key is a wrong key (57.0)", () => {
  const body = [{ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }];
  expect(formatAgentError(refused(body), t)).toBe("llm.invalidApiKey");
});

it("says what a stream's error says when it is a bare string, not the schema's complaint (57.0)", async () => {
  const provider = createOpenAICompatible({
    name: "local",
    baseURL: "http://localhost:1234/v1",
    fetch: async () => new Response('data: {"error":"The model has crashed without additional information."}\n\n', { headers: { "content-type": "text/event-stream" } }),
  });
  let seen: unknown;
  const { stream } = streamText({ model: provider("m"), prompt: "q", maxRetries: 0, onError: ({ error }) => void (seen = error) });
  for await (const _ of stream) void _;
  expect(formatAgentError(seen, t)).toBe("The model has crashed without additional information.");
});

it("reads a refusal through the SDK, whose own message is only the status (57.0)", async () => {
  const provider = createOpenAICompatible({
    name: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    fetch: async () => new Response(JSON.stringify([{ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }]), { status: 400, headers: { "content-type": "application/json" } }),
  });
  const error = await generateText({ model: provider("m"), prompt: "q", maxRetries: 0 }).catch((e: unknown) => e);
  expect(formatAgentError(error, t)).toBe("llm.invalidApiKey");
});
