import { APICallError } from "@ai-sdk/provider";
import { expect, it } from "vitest";
import { formatLlmError } from "./llm-errors";
import { modelWaitLine } from "./model-wait";

const t = (key: string, vars?: Record<string, string | number>) => `${key}${vars ? ` ${Object.values(vars).join()}` : ""}`;
const limited = (after: string) => Object.assign(new Error("Rate limit reached"), { name: "AI_APICallError", statusCode: 429, responseHeaders: { "retry-after": after } });

it("says how long a rate limit asks to wait, in seconds or as a date (54.0)", () => {
  expect(formatLlmError(limited("120"), t)).toBe("llm.rateLimitedFor 120");
  expect(formatLlmError(limited(new Date(Date.now() + 90_000).toUTCString()), t)).toMatch(/^llm\.rateLimitedFor (89|90|91)$/);
  expect(formatLlmError(limited("soon"), t)).toBe("llm.rateLimited");
});

it("counts the wait for a first word once it is long, and a rate limit down", () => {
  expect(modelWaitLine({ kind: "reply", since: 0 }, 14_000, t)).toBeNull();
  expect(modelWaitLine({ kind: "reply", since: 0 }, 95_400, t)).toBe("agent.waitingForModel 95");
  expect(modelWaitLine({ kind: "rate", until: 20_000 }, 8_500, t)).toBe("llm.rateLimitedFor 12");
  expect(modelWaitLine(null, 0, t)).toBeNull();
});

it("a stream that ends without saying why is a lost connection, not the SDK's words", () => {
  expect(formatLlmError(new Error("Response stream ended without a finish reason."), t)).toBe("llm.networkError");
});

it("a reply that stopped arriving is a lost connection in the reader's words (54.0)", () => {
  const cause = new TypeError("Failed to fetch: the connection failed while reading: reset");
  const lost = new APICallError({ message: "Failed to process successful response", url: "https://api.example.com/v1", requestBodyValues: {}, statusCode: 200, cause });
  expect(formatLlmError(lost, t)).toBe("llm.networkError");
});
