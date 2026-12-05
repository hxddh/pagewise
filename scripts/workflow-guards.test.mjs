import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = (name) =>
  readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** The `if:` of a job, folded block scalars joined onto one line. */
function jobIf(text, job) {
  const body = text.split(new RegExp(`^  ${job}:\\n`, "m"))[1]?.split(/^ {2}\S/m)[0] ?? "";
  const m = body.match(/^ {4}if: (>-\n((?: {6}.*\n)+)|.*)/m);
  if (!m) return null;
  return (m[2] ?? m[1]).replace(/\s+/g, " ").trim();
}

describe("release and review workflows (v31.1)", () => {
  it("publishes a release only when every platform built", () => {
    const cond = jobIf(workflow("release"), "release");
    expect(cond).toContain("needs.build.result == 'success'");
    expect(cond).not.toContain("always()");
  });

  it("skips the Codex gate's status on a fork's pull request events and checks out the default branch", () => {
    const raw = workflow("codex-gate");
    const cond = jobIf(raw, "gate");
    expect(cond).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(raw).toContain("ref: ${{ github.event.repository.default_branch }}");
  });
});
