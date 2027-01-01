import type { UIMessage } from "ai";
import { mergeNeighbouringQuestions } from "./history-window";
import { withQuote } from "./quoted-draft";
import { describe, expect, it } from "vitest";
import { estimateTokens } from "./token-estimate";
import { historyBudget, prepareHistoryForModel, stripReasoningParts, windowHistory } from "./history-window";

function user(text: string): UIMessage {
  return { id: `u${text}`, role: "user", parts: [{ type: "text", text }] } as UIMessage;
}

function assistant(text: string, reasoning?: string): UIMessage {
  const parts: UIMessage["parts"] = [];
  if (reasoning) parts.push({ type: "reasoning", text: reasoning } as UIMessage["parts"][number]);
  parts.push({ type: "text", text });
  return { id: `a${text}`, role: "assistant", parts } as UIMessage;
}

describe("stripReasoningParts", () => {
  it("drops thinking from what is sent, which was being re-bought every turn", () => {
    const messages = [
      user("q1"),
      assistant("a1", "a long chain of thought that cost real output tokens"),
      user("q2"),
    ];
    const out = stripReasoningParts(messages);
    expect(out[1]!.parts.map((p) => p.type)).toEqual(["text"]);
    // The answer survives; only the thinking that produced it is dropped.
    expect((out[1]!.parts[0] as { text: string }).text).toBe("a1");
  });

  it("leaves messages that have no reasoning exactly as they were", () => {
    const messages = [user("q"), assistant("a")];
    expect(stripReasoningParts(messages)).toBe(messages);
  });

  it("never touches the user's own words", () => {
    const messages = [user("q1"), assistant("a1", "think")];
    expect(stripReasoningParts(messages)[0]).toBe(messages[0]);
  });
});

const conversation = (turns: number, words = 40): UIMessage[] =>
  Array.from({ length: turns }, (_, i) => [user(`question number ${i + 1}`), assistant(`answer ${i + 1} ${"word ".repeat(words)}`)]).flat();
const noteOf = (out: UIMessage[]) => (out[0]!.parts[0] as { text: string }).text;
const turnsIn = (out: UIMessage[]) => out.filter((m) => m.role === "user").length;

describe("windowHistory (52.0: by what the model holds, not a count of turns)", () => {
  it("sends a conversation whole while it fits, however many turns it has", () => {
    const messages = conversation(100);
    expect(windowHistory(messages, historyBudget(128_000))).toBe(messages);
  });

  it("holds long answers to a small window, where twelve of them did not fit", () => {
    const budget = historyBudget(16_384);
    const out = windowHistory(conversation(15, 700), budget);
    expect(turnsIn(out)).toBeLessThan(12);
    expect(noteOf(out)).toMatch(/^\[Earlier in this conversation: \d+ exchanges/);
  });

  it("always keeps the question and the turn before it", () => {
    expect(turnsIn(windowHistory([...conversation(5, 3_000), user("and then?")], 100))).toBe(2);
  });

  it("keeps the front of the prompt as it is for many turns, for the provider's cache", () => {
    let moves = 0;
    let previous = "";
    for (let turns = 60; turns <= 100; turns++) {
      const out = windowHistory(conversation(turns), 2_000);
      if (noteOf(out) !== previous) moves += 1;
      previous = noteOf(out);
    }
    expect(moves).toBeLessThanOrEqual(5);
    const [a, b] = [windowHistory(conversation(80), 2_000), windowHistory(conversation(81), 2_000)];
    expect(b.slice(0, a.length)).toEqual(a);
  });

  it("keeps the note short however long the conversation gets", () => {
    const at200 = noteOf(windowHistory(conversation(200), 2_000));
    expect(at200.length).toBeLessThan(600);
    expect(at200.length - noteOf(windowHistory(conversation(60), 2_000)).length).toBeLessThan(20);
  });

  it("never sends two user messages in a row: the note opens the first kept question (v47)", () => {
    const messages = conversation(80);
    const out = windowHistory(messages, 2_000);
    out.forEach((m, i) => i > 0 && expect(m.role).not.toBe(out[i - 1]!.role));
    const first = messages.find((m) => m.id === out[0]!.id)!;
    expect(out[0]!.parts).toHaveLength(2);
    expect(out[0]!.parts[1]).toBe(first.parts[0]);
    expect(first.parts).toHaveLength(1);
  });
});

describe("prepareHistoryForModel", () => {
  it("drops thinking, and the newest question always survives intact", () => {
    const messages = [user("q1"), assistant("a1", "thinking"), user("the newest question")];
    const out = prepareHistoryForModel(messages, 8_192);
    expect(out.some((m) => m.parts.some((p) => p.type === "reasoning"))).toBe(false);
    expect((out.at(-1)!.parts[0] as { text: string }).text).toBe("the newest question");
  });

  it("keeps a DeepSeek model's thinking, and counts it against what history may take (54.0)", () => {
    const thought = "weighing the clause ".repeat(200);
    const messages = [...Array.from({ length: 20 }, (_, i) => [user(`q${i}`), assistant(`a${i}`, thought)]).flat(), user("newest")];
    const thoughts = (out: UIMessage[]) => out.flatMap((m) => m.parts).filter((p) => p.type === "reasoning").length;
    expect(thoughts(prepareHistoryForModel(messages, 1_000_000, true))).toBe(20);
    const small = prepareHistoryForModel(messages, 32_768, true);
    expect(thoughts(small)).toBeGreaterThan(0);
    expect(estimateTokens(JSON.stringify(small))).toBeLessThan(historyBudget(32_768) * 1.2);
    // A reply that was only thinking has nothing to say to a model of any kind.
    const stopped = { id: "s", role: "assistant", parts: [{ type: "step-start" }, { type: "reasoning", text: "hm" }] } as UIMessage;
    expect(prepareHistoryForModel([user("q"), stopped, user("again")], 32_768, true).some((m) => m.role === "assistant")).toBe(false);
  });

  it("says where each earlier question was asked, so that \"it\" can be followed (52.0)", () => {
    const asked = { page: 38, selection: { kind: "text", page: 38, text: "the client must wait" } };
    const messages = [{ ...user("Explain this"), metadata: { asked } }, assistant("It waits."), { ...user("And its limits?"), metadata: { asked: { page: 40 } } }] as UIMessage[];
    const out = prepareHistoryForModel(messages);
    expect((out[0]!.parts.at(-1) as { text: string }).text).toContain('page 38 in view about this passage on page 38: "the client must wait"');
    // The newest has its own context, put on by the agent.
    expect(out[2]!.parts).toHaveLength(1);
    expect(messages[0]!.parts).toHaveLength(1);
  });

  it("leaves the last answer's pages out where the window cannot hold them", () => {
    const read = { type: "tool-read", toolCallId: "c", state: "output-available", input: { pages: "1" }, output: { pages: [{ page: 1, text: "text ".repeat(6_000) }] } };
    const messages = [user("q"), { ...assistant("a"), parts: [read, { type: "text", text: "a" }] }, user("next?")] as unknown as UIMessage[];
    const size = (context: number) => JSON.stringify(prepareHistoryForModel(messages, context)).length;
    expect(size(128_000)).toBeGreaterThan(20_000);
    expect(size(16_384)).toBeLessThan(2_000);
  });

  it("keeps whole what a failed answer had read when a retry goes on from it (Codex on #268)", () => {
    const read = (id: string, word: string) => ({ type: "tool-read", toolCallId: id, state: "output-available", input: { pages: "1" }, output: { pages: [{ page: 1, text: `${word} `.repeat(6_000) }] } });
    const messages = [user("q1"), { ...assistant("a1"), parts: [read("c1", "earlier"), { type: "text", text: "a1" }] }, user("q2"), { ...assistant("a2"), parts: [read("c2", "resumed")] }] as unknown as UIMessage[];
    const out = prepareHistoryForModel(messages, 32_768);
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(out.at(-1)).toBe(messages.at(-1));
    // An earlier answer's pages still give way.
    expect(JSON.stringify(out[1]).length).toBeLessThan(2_000);
  });
});

describe("stripReasoningParts on a reply that was only thinking", () => {
  it("drops the message rather than sending an empty one", () => {
    // A run stopped while the model was still reasoning leaves an assistant
    // turn with nothing but a reasoning part. Providers reject an empty
    // message, and the send path's empty-message guard runs before this.
    const messages = [
      user("q1"),
      { id: "a", role: "assistant", parts: [{ type: "reasoning", text: "half a thought" }] },
      user("q2"),
    ] as UIMessage[];

    const out = stripReasoningParts(messages);
    expect(out).toHaveLength(2);
    expect(out.every((m) => m.parts.length > 0)).toBe(true);
    expect(out.map((m) => m.role)).toEqual(["user", "user"]);
  });

  it("keeps a reply that had reasoning and an answer", () => {
    const messages = [user("q"), assistant("the answer", "thinking")] as UIMessage[];
    const out = stripReasoningParts(messages);
    expect(out).toHaveLength(2);
    expect(out[1]!.parts).toHaveLength(1);
  });
});

describe("questions left without an answer (55.0)", () => {
  const roles = (out: UIMessage[]) => out.map((m) => m.role[0]).join("");

  it("go with the next one, so that the turns alternate, with their files and places", () => {
    const image = { type: "file", mediaType: "image/png", url: "data:image/png;base64,AA" };
    const thought = { id: "t", role: "assistant", parts: [{ type: "reasoning", text: "hm" }] } as UIMessage;
    const messages = [
      { ...user("Which are idempotent?"), parts: [{ type: "text", text: "Which are idempotent?" }, image], metadata: { asked: { page: 7 } } },
      user("Which are safe?"),
      thought,
      user("And POST?"),
      assistant("No."),
      user("Why?"),
    ] as UIMessage[];
    const before = JSON.stringify(messages);
    const out = prepareHistoryForModel(messages);
    expect(roles(out)).toBe("uau");
    const said = out[0]!.parts.map((p) => (p.type === "text" ? p.text : `<${p.type}>`)).join("");
    expect(said).toMatch(/^Which are idempotent\?<file>\n\n\(Asked with page 7 in view\.\)[^]*unanswered[^]*Which are safe\?[^]*unanswered[^]*And POST\?$/);
    // What the reader sees does not change.
    expect(JSON.stringify(messages)).toBe(before);
    const plain = [user("a"), assistant("b"), user("c")];
    expect(mergeNeighbouringQuestions(plain)).toBe(plain);
  });

  it("an earlier passage is not repeated beside its quote, and is cut for a small window", () => {
    const text = "承租人应当按期支付租金。".repeat(300);
    const asked = { page: 3, selection: { kind: "text", page: 3, text: text.slice(0, 200) } };
    const messages = [{ ...user(withQuote(text, "什么意思？")), metadata: { asked } }, assistant("付租金。"), user("然后呢？")] as UIMessage[];
    const said = (context: number) => (prepareHistoryForModel(messages, context)[0]!.parts as Array<{ text: string }>).map((p) => p.text).join("");
    expect(said(128_000).split("承租人").length - 1).toBe(300);
    expect(said(128_000)).toContain("this passage on page 3.)");
    expect(said(8_192)).toContain("[Cut here: the first ");
    expect(estimateTokens(said(8_192))).toBeLessThan(900);
    expect(said(8_192)).toContain("什么意思？");
  });
});

describe("the app's own notes (60.0)", () => {
  const note = (id: string, text: string) => ({ type: "steering-message", id, parts: [{ type: "text", text }] });
  const text = (t: string) => ({ type: "text", text: t });
  const start = { type: "step-start" };
  const answer = (...parts: object[]) => ({ id: "a", role: "assistant", parts }) as unknown as UIMessage;
  const sent = async (...messages: UIMessage[]) => {
    const { convertToModelMessages } = await import("ai");
    return (await convertToModelMessages(prepareHistoryForModel(messages))).map((m) => `${m.role}: ${typeof m.content === "string" ? m.content : m.content.map((c) => (c.type === "text" ? c.text : c.type)).join("")}`);
  };

  it("are not sent as the reader's words in later turns, and leave the turns alternating", async () => {
    const missing = note("citation-check:missing:1", "Do not write the answer again.");
    const action = note("action-check:1", "Nothing was marked.");
    expect(await sent(user("Fee?"), answer(start, text("5%."), missing), user("And notice?"))).toEqual(["user: Fee?", "assistant: 5%.", "user: And notice?"]);
    expect(await sent(user("Mark it"), answer(start, text("The fee is 5%. "), action, start, text("Marked.")), user("Next"))).toEqual(["user: Mark it", "assistant: The fee is 5%. Marked.", "user: Next"]);
    // Nothing else left of it: the two questions are one message, as for any without an answer.
    expect(await sent(user("Fee?"), answer(start, missing), user("And notice?"))).toHaveLength(1);
  });

  it("stay in an answer gone on with, and the reader's words in every one", async () => {
    const check = note("citation-check:1", "These quotes do not hold.");
    expect((await sent(user("Fee?"), answer(start, text("5%."), check))).at(-1)).toBe("user: These quotes do not hold.");
    expect(await sent(user("Fee?"), answer(start, text("5%."), note("s1", "And the tax?"), start, text("None.")), user("Next"))).toContain("user: And the tax?");
  });
});
