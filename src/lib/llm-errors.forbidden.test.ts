import { describe, expect, it } from "vitest";
import { APICallError } from "@ai-sdk/provider";
import { formatLlmError } from "./llm-errors";

const refused = (message: string, statusCode = 403) => new APICallError({ message, statusCode, url: "https://api.example.com/v1/chat", requestBodyValues: {} });

/** 51.0: every 403 was "Invalid API key", and a reader whose region or plan was refused went on changing keys. */
describe("a 403", () => {
  const t = (key: string) => key;
  it("is the key only when the provider says so", () => {
    expect(formatLlmError(refused("Incorrect API key provided"), t)).toBe("llm.invalidApiKey");
    expect(formatLlmError(refused("anything", 401), t)).toBe("llm.invalidApiKey");
  });

  it("else says what the provider said", () => {
    const region = "Country, region, or territory not supported";
    expect(formatLlmError(refused(region), t)).toContain(region);
    expect(formatLlmError(refused("Your project does not have access to model gpt-5"), t)).toContain("does not have access");
  });

  it("and that it was refused, when nothing was said", () => {
    expect(formatLlmError(refused("Forbidden"), t)).toBe("llm.providerReturnedError");
    expect(formatLlmError(refused("<html><body>403</body></html>"), t)).toBe("llm.providerReturnedError");
  });
});
