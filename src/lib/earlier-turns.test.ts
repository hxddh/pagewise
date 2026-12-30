import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { searchEarlierTurns } from "./earlier-turns";
import { windowHistory } from "./history-window";

const say = (role: "user" | "assistant", text: string, i: number) => ({ id: `${role}${i}`, role, parts: [{ type: "text", text }] }) as UIMessage;
const about = ["the late fee", "the warranty", "the venue", "the insurance", "the parties", "the price"];
const messages = about.flatMap((topic, i) => [
  say("user", `What about ${topic}?`, i),
  say("assistant", `Of ${topic}: ${"it is settled in the contract. ".repeat(30)}〔p${i + 1} "${topic}"〕`, i),
]);

describe("turns that no longer fit the window (58.0)", () => {
  it("are found by their words, and the note says where", () => {
    const sent = windowHistory(messages, 500);
    expect(sent.length).toBeLessThan(messages.length);
    expect(JSON.stringify(sent[0])).toContain("conversation");
    const { earlier } = searchEarlierTurns(["warranty"]);
    expect(earlier[0]?.question).toBe("What about the warranty?");
    expect(earlier[0]?.answer).toContain('〔p2 "the warranty"〕');
    expect(searchEarlierTurns(["dividends"]).earlier).toEqual([]);
  });

  it("are none while the conversation goes whole", () => {
    windowHistory(messages, 100_000);
    expect(searchEarlierTurns(["warranty"])).toEqual({ earlier: [], note: "Nothing of this conversation was left out: all of it is above." });
  });
});
