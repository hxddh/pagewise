import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

  // The builds run every dependency's code: the key is not theirs to see, nor is the release (57.0).
  it("gives the signing key to the signing job alone, and write access to the publishing one", () => {
    const release = workflow("release");
    const job = (name) => release.split(new RegExp(`^  ${name}:\\n`, "m"))[1].split(/^ {2}\S/m)[0];
    const given = (text) => text.split("\n").filter((l) => /secrets\.TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)? \}\}/.test(l)).length;
    expect(given(job("sign"))).toBe(2);
    expect(given(release)).toBe(2);
    expect(job("sign")).toContain("npm ci --ignore-scripts");
    expect(release.match(/contents: write/g)).toHaveLength(1);
    expect(job("release")).toContain("contents: write");
  });

  it("holds Rust formatting and lints in CI", () => {
    const ci = workflow("ci");
    expect(ci).toContain("cargo fmt --check");
    expect(ci).toContain("cargo clippy --all-targets --locked -- -D warnings");
  });
});

/** Every `run:` of a workflow: a block, its indent removed, or the one line. */
function runs(text) {
  const lines = text.split("\n");
  return lines.flatMap((line, i) => {
    const m = line.match(/^( *)(?:- )?run: (.*)$/);
    if (!m) return [];
    if (!/^[|>]/.test(m[2])) return [m[2]];
    const body = [];
    for (const l of lines.slice(i + 1)) {
      if (l.trim() && l.search(/\S/) <= m[1].length) break;
      body.push(l);
    }
    const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
    return [body.map((l) => l.slice(indent)).join("\n")];
  });
}

// The runner's shell, `gh` and `jq`: not on Windows, where these steps never run.
const posix = process.platform !== "win32" && spawnSync("jq", ["--version"]).status === 0;

/** Run a step's script with a `gh` that answers from `answers` (path → JSON, or null for a failure); what it wrote is in `writes`. */
function runStep(script, env, answers) {
  const dir = mkdtempSync(join(tmpdir(), "pw-gh-"));
  try {
    writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));
    writeFileSync(
      join(dir, "gh"),
      `#!/usr/bin/env bash
path=""; jq=.; method=GET; fields=()
shift
while [ $# -gt 0 ]; do case "$1" in
  --jq) jq="$2"; shift 2 ;; -X) method="$2"; shift 2 ;; -H) shift 2 ;; -f|-F) fields+=("$2"); shift 2 ;; --paginate) shift ;; *) path="$1"; shift ;;
esac; done
[ "$method" = GET ] || { echo "$method $path \${fields[*]}" >> "${dir}/writes"; echo '{}' ; exit 0; }
answer="$(jq -c --arg p "$path" '.[$p]' "${dir}/answers.json")"
[ "$answer" != null ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
jq -r "$jq" <<< "$answer"
`,
    );
    chmodSync(join(dir, "gh"), 0o755);
    const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
      encoding: "utf8",
      env: { ...process.env, ...env, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7", PATH: `${dir}:${process.env.PATH}` },
    });
    let writes = "";
    try {
      writes = readFileSync(join(dir, "writes"), "utf8").trim();
    } catch {
      // Nothing was written.
    }
    return { status: run.status, out: run.stdout + run.stderr, writes };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("what is released stays released (58.0)", () => {
  const promote = runs(workflow("installed-app")).find((r) => r.includes("make_latest"));
  const answers = ({ tag = "v58.0.0", pre = true, latest = "v57.0.0", uploaded = "2026-12-20T10:00:00Z" } = {}) => ({
    [`repos/o/r/releases/tags/${tag}`]: { id: 1, prerelease: pre, assets: [{ created_at: "2026-12-20T09:00:00Z" }, { created_at: uploaded }] },
    "repos/o/r/releases/latest": { tag_name: latest },
    "repos/o/r/actions/runs/7": { created_at: "2026-12-20T10:05:00Z" },
    "repos/o/r/contents/VERSION?ref=abc": tag.slice(1),
  });

  it.runIf(posix).each([
    ["a later one becomes the latest", {}, "true"],
    ["57.10 is later than 57.9", { tag: "v57.10.0", latest: "v57.9.0" }, "true"],
    ["an older one, re-run after a hotfix, does not", { tag: "v57.0.0", latest: "v57.0.1" }, "false"],
    ["nor 57.9 after 57.10", { tag: "v57.9.0", latest: "v57.10.0" }, "false"],
  ])("%s", (_, release, latest) => {
    for (const env of [{ TAG: "", RELEASED: "abc" }, { TAG: release.tag ?? "v58.0.0", RELEASED: "" }]) {
      const run = runStep(promote, env, answers(release));
      expect(run.writes, run.out).toBe(`PATCH repos/o/r/releases/1 prerelease=false make_latest=${latest}`);
      expect(run.status).toBe(0);
    }
  });

  it.runIf(posix)("changes nothing for one that is out, whose files are not the ones opened, or that could not be asked about", () => {
    const env = { TAG: "v58.0.0", RELEASED: "" };
    expect(runStep(promote, env, answers({ pre: false }))).toMatchObject({ status: 0, writes: "" });
    const replaced = runStep(promote, env, answers({ uploaded: "2026-12-20T11:00:00Z" }));
    expect(replaced).toMatchObject({ status: 1, writes: "" });
    expect(replaced.out).toContain("were replaced");
    for (const path of Object.keys(answers()).filter((p) => !p.includes("VERSION"))) {
      expect(runStep(promote, env, { ...answers(), [path]: null }), path).toMatchObject({ status: 1, writes: "" });
    }
    expect(runStep(promote, { TAG: "", RELEASED: "gone" }, answers())).toMatchObject({ status: 1, writes: "" });
  });

  it.runIf(posix)("releases no version twice", () => {
    const refuse = `bash "${fileURLToPath(new URL("./refuse-released.sh", import.meta.url))}"`;
    const list = "repos/o/r/releases?per_page=100";
    const release = (over) => [{ tag_name: "v57.0.0", prerelease: false, draft: false, html_url: "u" }, { tag_name: "v58.0.0", prerelease: false, draft: false, html_url: "u", ...over }];
    const status = (answer) => runStep(refuse, { TAG: "v58.0.0" }, { [list]: answer }).status;
    expect(status(release({}))).toBe(1);
    expect(status(release({ prerelease: true }))).toBe(0);
    expect(status(release({}).slice(0, 1))).toBe(0);
    expect(status(null)).toBe(1);
  });

  it("asks before anything is built and again right before it is published, one run at a time", () => {
    const release = workflow("release");
    const job = (name) => release.split(new RegExp(`^  ${name}:\\n`, "m"))[1].split(/^ {2}\S/m)[0];
    expect(job("prepare")).toContain("scripts/refuse-released.sh");
    expect(job("release").indexOf("scripts/refuse-released.sh")).toBeGreaterThan(-1);
    expect(job("release").indexOf("scripts/refuse-released.sh")).toBeLessThan(job("release").indexOf("softprops/action-gh-release"));
    expect(release).toMatch(/^concurrency:\n {2}group: release\n {2}cancel-in-progress: false$/m);
    const publish = /^ {4}concurrency:\n {6}group: release-publish\n {6}cancel-in-progress: false$/m;
    expect(job("release")).toMatch(publish);
    expect(workflow("installed-app").split(/^ {2}promote:\n/m)[1]).toMatch(publish);
  });

  it.each(WORKFLOWS)("%s puts nothing from outside into a script but through the environment", (file) => {
    for (const script of runs(workflow(file.replace(/\.yml$/, "")))) {
      for (const [, name] of script.matchAll(/\$\{\{\s*([^}]*?)\s*\}\}/g)) expect(name).toMatch(/^matrix\.[\w-]+$/);
    }
  });
});

describe("release and review workflows (v31.1)", () => {
  it("publishes a release only when every platform built", () => {
    const cond = jobIf(workflow("release"), "release");
    expect(cond).toContain("needs.build.result == 'success'");
    expect(cond).toContain("needs.sign.result == 'success'");
    expect(cond).not.toContain("always()");
  });

  it("makes a release the latest only once it has been installed and opened (57.0)", () => {
    expect(workflow("release")).toContain("prerelease: true");
    const promote = workflow("installed-app").split(/^  promote:\n/m)[1];
    expect(promote).toMatch(/^ {4}needs: open$/m);
    expect(jobIf(workflow("installed-app"), "promote")).not.toContain("always()");
  });

  it("skips the Codex gate's status on a fork's pull request events and checks out the default branch", () => {
    const raw = workflow("codex-gate");
    const cond = jobIf(raw, "gate");
    expect(cond).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(raw).toContain("ref: ${{ github.event.repository.default_branch }}");
  });
});
