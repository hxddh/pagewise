import { describe, expect, it } from "vitest";
import { reviewState, verdict } from "./codex-gate.mjs";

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
