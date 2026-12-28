import { APICallError } from "ai";
import { describe, expect, it } from "vitest";
import { formatAgentError } from "./llm-errors";

const t = (key: string) => key;
const error = (message: string, statusCode?: number) =>
  new APICallError({ message, url: "http://127.0.0.1:8080/v1/chat/completions", requestBodyValues: {}, ...(statusCode ? { statusCode } : {}), cause: new TypeError("network error") });

/** A server on this computer that stopped in the middle of an answer was told to be started (56.0). */
describe("a local model server that fails", () => {
  it("is not there, when nothing answered", () => {
    expect(formatAgentError(error("Cannot connect to API: connection refused"), t)).toBe("llm.localServerUnreachable");
  });
  it("lost the connection, when its reply had begun", () => {
    expect(formatAgentError(error("Failed to process successful response", 200), t)).toBe("llm.networkError");
  });
});
