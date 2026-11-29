import { afterEach, describe, expect, it, vi } from "vitest";
import { publish, reviewState, unresolvedThreads, verdict } from "./codex-gate.mjs";

/** Codex's summary comment as it posts it: the state with braces HTML-escaped. */
const SHA = "5e4934199c37ebf3bcb4e2a6f017d18d5019f134";
const summary = (status, unresolved) => ({
  user: { login: "chatgpt-codex-connector[bot]" },
  body:
    "<!-- codex-pull-request-review-summary -->\n" +
    `<!-- codex-review-state:v1 &#123;"code_review":&#123;"commit_sha":"${SHA}","has_any_findings":${unresolved},"has_unresolved_findings":${unresolved},"status":"${status}"&#125;,"security_review":&#123;"commit_sha":null,"status":null&#125;&#125; -->\n` +
    "<details><summary><strong>Codex Review Summary</strong></summary></details>",
});

describe("the Codex review gate (v31 E3)", () => {
  it("reads the state Codex last wrote, and only Codex's", () => {
    const forged = { ...summary("completed", false), user: { login: "someone" } };
    expect(reviewState([summary("running", null), forged])?.code_review.status).toBe("running");
    expect(reviewState([summary("running", null), summary("completed", true)])?.code_review.status).toBe("completed");
    expect(reviewState([{ user: { login: "hxddh" }, body: "LGTM" }])).toBeNull();
  });

  it("is pending until the review completes", () => {
    expect(verdict(null, 0, SHA)).toMatchObject({ ok: false, pending: true });
    expect(verdict(reviewState([summary("running", null)]), 0, SHA)).toMatchObject({ ok: false, pending: true });
  });

  it("fails while a Codex thread is open, and passes once every one is resolved", () => {
    // The summary keeps saying "unresolved" after the threads are resolved: the threads decide.
    const done = reviewState([summary("completed", true)]);
    expect(verdict(done, 2, SHA)).toMatchObject({ ok: false, pending: false });
    expect(verdict(done, 0, SHA)).toMatchObject({ ok: true });
    expect(verdict(reviewState([summary("completed", false)]), 0, SHA)).toMatchObject({ ok: true });
  });

  it("stays pending after a push the review did not see (Codex on #181)", () => {
    const done = reviewState([summary("completed", false)]);
    const v = verdict(done, 0, "0000000000000000000000000000000000000000");
    expect(v).toMatchObject({ ok: false, pending: true });
    expect(v.reason).toContain("@codex review");
  });
});

describe("the gate's thread lookup (Codex on #181)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const thread = (resolved, login) => ({ isResolved: resolved, comments: { nodes: [{ author: { login } }] } });
  const page = (nodes, hasNextPage, endCursor = null) =>
    new Response(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage, endCursor }, nodes } } } } }));

  it("counts unresolved Codex threads on every page", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page([thread(true, "chatgpt-codex-connector"), thread(false, "hxddh")], true, "c1"))
      .mockResolvedValueOnce(page([thread(false, "chatgpt-codex-connector")], false));
    vi.stubGlobal("fetch", fetchMock);
    expect(await unresolvedThreads(181)).toBe(1);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).variables.after).toBe("c1");
  });

  it("fails closed on an error in the response, instead of reading it as no threads", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { repository: null }, errors: [{ message: "Resource not accessible" }] }))));
    await expect(unresolvedThreads(181)).rejects.toThrow(/Resource not accessible/);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { repository: null } }))));
    await expect(unresolvedThreads(181)).rejects.toThrow(/no thread list/);
  });
});

describe("publishing the gate's status (Codex on #181)", () => {
  it("withdraws an earlier success before checking, and leaves an error when the check fails", async () => {
    const states = [];
    const setStatus = async (state) => void states.push(state);
    await expect(publish(setStatus, async () => { throw new Error("GraphQL down"); })).rejects.toThrow("GraphQL down");
    expect(states).toEqual(["pending", "error"]);

    states.length = 0;
    await publish(setStatus, async () => ({ ok: true, pending: false, reason: "done" }));
    expect(states).toEqual(["pending", "success"]);
  });
});
