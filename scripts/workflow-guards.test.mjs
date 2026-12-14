import { readFileSync, readdirSync } from "node:fs";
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

const WORKFLOWS = readdirSync(new URL("../.github/workflows/", import.meta.url)).filter((f) => f.endsWith(".yml"));

describe("supply chain (v42)", () => {
  it.each(WORKFLOWS)("%s pins every action to a commit SHA with its version beside it", (file) => {
    const text = workflow(file.replace(/\.yml$/, ""));
    const uses = [...text.matchAll(/^\s*(?:- )?uses: (.*)$/gm)].map((m) => m[1].trim());
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # \S/);
  });

  it.each(WORKFLOWS)("%s passes `toolchain` to every SHA-pinned dtolnay/rust-toolchain", (file) => {
    const text = workflow(file.replace(/\.yml$/, ""));
    for (const m of text.matchAll(/uses: dtolnay\/rust-toolchain@.*\n((?:\s+.*\n)*)/g)) {
      expect(m[1]).toMatch(/^\s+with:\n\s+toolchain: \S+/);
    }
  });

  it.each(WORKFLOWS)("%s pipes no downloaded script into a shell", (file) => {
    expect(workflow(file.replace(/\.yml$/, ""))).not.toMatch(/curl[^\n|]*\|\s*(?:sudo\s+)?(?:ba)?sh\b/);
  });

  // Until 46.0 the release build had no signing key at all, since nothing
  // read it. Now the Windows and Linux builds sign installers for in-place
  // updates: the key goes only to them, and only into a build that uses it.
  it("gives the signing key only to the builds that sign with it", () => {
    const release = workflow("release");
    const uses = release.split("\n").filter((l) => l.includes("secrets.TAURI_SIGNING_PRIVATE_KEY"));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) expect(line).toContain("matrix.os != 'macos-latest' && secrets.");
    expect(release).toContain('"createUpdaterArtifacts":true');
    expect(release).toContain("unset TAURI_SIGNING_PRIVATE_KEY");
  });

  it("holds Rust formatting and lints in CI", () => {
    const ci = workflow("ci");
    expect(ci).toContain("cargo fmt --check");
    expect(ci).toContain("cargo clippy --all-targets --locked -- -D warnings");
  });
});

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
