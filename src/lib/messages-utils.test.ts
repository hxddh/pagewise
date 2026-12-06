import { describe, expect, it } from "vitest";
import {
  getInFlightAssistantMessage,
  hasSubstantialAnswerText,
  dropEmptyPartMessages,
  normalizeUIMessage,
  normalizeUIMessages,
  stripStaleScreenshotParts,
  stripUserFileParts,
} from "./messages-utils";
import type { UIMessage } from "ai";

const userWithShot = (id: string): UIMessage => ({
  id,
  role: "user",
  parts: [
    { type: "text", text: "q" },
    { type: "file", mediaType: "image/png", url: "data:image/png;base64,AAAA" },
  ] as UIMessage["parts"],
});

const userMsg = (id: string): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text: "question" }],
});

const assistantMsg = (id: string, text = ""): UIMessage => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
});

describe("in-flight assistant helpers", () => {
  it("detects awaiting assistant when last message is user", () => {
    const messages = [assistantMsg("a1", "previous answer with lots of text"), userMsg("u2")];
    expect(getInFlightAssistantMessage(messages, true)).toBeUndefined();
  });

  it("uses only the streaming assistant row, not the previous turn", () => {
    const messages = [
      assistantMsg("a1", "x".repeat(80)),
      userMsg("u2"),
      assistantMsg("a2", ""),
    ];
    expect(getInFlightAssistantMessage(messages, true)?.id).toBe("a2");
  });
});

describe("normalizeUIMessages", () => {
  it("keeps valid parts-based messages", () => {
    const msg = normalizeUIMessage({
      id: "1",
      role: "user",
      parts: [{ type: "text", text: "hi" }],
    });
    expect(msg?.parts).toHaveLength(1);
  });

  it("migrates legacy content string to text part", () => {
    const msg = normalizeUIMessage({
      id: "2",
      role: "assistant",
      content: "hello",
    });
    expect(msg?.parts[0]).toMatchObject({ type: "text", text: "hello" });
  });

  it("preserves message metadata", () => {
    const msg = normalizeUIMessage({
      id: "3",
      role: "assistant",
      parts: [{ type: "text", text: "ok" }],
      metadata: { inputTokens: 10, outputTokens: 5, model: "gpt-4o-mini" },
    });
    expect(msg?.metadata).toMatchObject({ inputTokens: 10, model: "gpt-4o-mini" });
  });

  it("drops invalid rows", () => {
    expect(normalizeUIMessages([null, { id: "x", role: "nope" }])).toHaveLength(0);
  });

  it("drops messages with empty parts array", () => {
    expect(
      normalizeUIMessage({ id: "e", role: "assistant", parts: [] }),
    ).toBeNull();
    expect(
      normalizeUIMessages([
        userMsg("u1"),
        { id: "e", role: "assistant", parts: [] },
      ]),
    ).toHaveLength(1);
  });
});

describe("dropEmptyPartMessages", () => {
  it("removes zero-part rows before send/validate", () => {
    const out = dropEmptyPartMessages([
      userMsg("u1"),
      { id: "a1", role: "assistant", parts: [] },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.id).toBe("u1");
  });

  it("does not count reasoning text as an answer", () => {
    const msg: UIMessage = {
      id: "r1",
      role: "assistant",
      parts: [{ type: "reasoning", text: "short note" }],
    };
    expect(hasSubstantialAnswerText(msg)).toBe(false);
  });
});

describe("stripUserFileParts", () => {
  it("removes file parts from user rows on text-only providers (DeepSeek)", () => {
    const out = stripUserFileParts(
      [
        {
          id: "u1",
          role: "user",
          parts: [
            { type: "text", text: "hello" },
            { type: "file", mediaType: "image/png", url: "data:image/png;base64,abc" },
          ],
        },
      ],
      "deepseek",
    );
    expect(out[0]?.parts).toHaveLength(1);
    expect(out[0]?.parts[0]?.type).toBe("text");
  });

  it("keeps file parts on OpenAI and OpenRouter", () => {
    const messages: UIMessage[] = [
      {
        id: "u1",
        role: "user",
        parts: [
          { type: "text", text: "hello" },
          { type: "file", mediaType: "image/png", url: "data:image/png;base64,abc" },
        ],
      },
    ];
    expect(stripUserFileParts(messages, "openai")).toBe(messages);
    expect(stripUserFileParts(messages, "openrouter")).toBe(messages);
  });

  it("keeps a minimal text part when stripping leaves an empty user row", () => {
    const out = stripUserFileParts(
      [{ id: "u1", role: "user", parts: [{ type: "file", mediaType: "image/png", url: "data:x" }] }],
      "deepseek",
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.parts[0]?.type).toBe("text");
  });
});

describe("stripStaleScreenshotParts", () => {
  it("keepLastUser=true keeps the last user's screenshot, drops earlier ones", () => {
    const out = stripStaleScreenshotParts(
      [userWithShot("u1"), { id: "a1", role: "assistant", parts: [{ type: "text", text: "a" }] }, userWithShot("u2")],
      true,
    );
    // u1 (older) stripped, u2 (last) kept.
    expect(out[0]?.parts.some((p) => p.type === "file")).toBe(false);
    expect(out[2]?.parts.some((p) => p.type === "file")).toBe(true);
  });

  it("keepLastUser=false strips every user screenshot (send-history clean)", () => {
    const out = stripStaleScreenshotParts([userWithShot("u1"), userWithShot("u2")], false);
    expect(out.every((m) => !m.parts.some((p) => p.type === "file"))).toBe(true);
  });

  it("returns the same reference when there is nothing to strip", () => {
    const msgs = [userMsg("u1")];
    expect(stripStaleScreenshotParts(msgs, false)).toBe(msgs);
  });
});
