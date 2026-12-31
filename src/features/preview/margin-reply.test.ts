import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import { buildPlaybookPrompt, BUILTIN_PLAYBOOKS } from "../../lib/playbooks";
import { failedQuestionIn, marginReplyFor, questionOf } from "./margin-reply";

const t = (key: string, vars?: Record<string, string | number>) => [key, ...Object.values(vars ?? {})].join(" ");

const msg = (id: string, role: "user" | "assistant", text: string) =>
  ({ id, role, parts: [{ type: "text", text }] }) as unknown as UIMessage;
const list = [msg("u1", "user", "What is the fee?"), msg("a1", "assistant", "The fee is $350 〔p2〕 and")];

describe("the margin reply card", () => {
  it("stays once the answer has settled, whatever page it cites, until the reader closes it (52.0)", () => {
    expect(marginReplyFor(list, { dismissedId: null })?.messageId).toBe("a1");
    expect(marginReplyFor(list, { dismissedId: "a1" })).toBeNull();
  });

  it("is the answer whose citation was followed, when that is an earlier one (55.0)", () => {
    const more = [...list, msg("u2", "user", "and?"), msg("a2", "assistant", "Nothing else.")];
    expect(marginReplyFor(more, { dismissedId: null, followedId: "a1" })?.messageId).toBe("a1");
    expect(marginReplyFor(more, { dismissedId: null, followedId: "gone" })?.messageId).toBe("a2");
  });

  it("shows nothing for an unanswered question", () => {
    expect(marginReplyFor([...list, msg("u2", "user", "and?")], { dismissedId: null })).toBeNull();
  });
});

it("finds the question a failed run was about (54.0)", () => {
  const says = (role: "user" | "assistant", text: string) => ({ id: text, role, parts: [{ type: "text", text }] }) as UIMessage;
  expect(failedQuestionIn([says("user", "one"), says("assistant", "ok"), says("user", "two")], t)).toBe("two");
  expect(failedQuestionIn([says("user", "one"), says("assistant", "Half an ans")], t)).toBe("one");
  expect(failedQuestionIn([], t)).toBeNull();
});

it("heads a checklist's answer with its name, not with its instructions (59.0)", () => {
  const list = [msg("u1", "user", buildPlaybookPrompt(BUILTIN_PLAYBOOKS[0]!, "en")), msg("a1", "assistant", "Done")];
  expect(questionOf(list, t)).toBe(`playbooks.contractRisk · playbooks.points ${BUILTIN_PLAYBOOKS[0]!.items.length}`);
});
