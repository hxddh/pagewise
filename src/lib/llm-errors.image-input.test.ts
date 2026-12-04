import { describe, expect, it } from "vitest";
import en from "../i18n/locales/en.json";
import { formatAgentError, isImageInputError } from "./llm-errors";

/**
 * The transport turns every stream error into display text before useChat sees
 * it; an image rejection must still be recognised in that formatted sentence,
 * so the reader is told to pick a model that reads images.
 */
function tEn(key: string, vars?: Record<string, string | number>): string {
  const [ns, k] = key.split(".");
  const s = ((en as unknown as Record<string, Record<string, string>>)[ns!] ?? {})[k!] ?? key;
  return s.replace(/\{\{(\w+)\}\}/g, (_, v: string) => String(vars?.[v] ?? ""));
}

describe("an image rejection, once formatted", () => {
  it("still recognises an image rejection after the transport has formatted it", () => {
    const raw = new Error("This model does not support image input");
    expect(isImageInputError(raw)).toBe(true);
    const shown = formatAgentError(raw, tEn);
    expect(isImageInputError(new Error(shown))).toBe(true);
  });
});
