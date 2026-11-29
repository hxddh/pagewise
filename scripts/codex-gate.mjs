#!/usr/bin/env node
/**
 * The Codex review as a gate (v31 E3, R-23).
 *
 * Codex reviews a pull request when it is opened for review or marked ready,
 * and reports in a summary comment (`codex-review-state:v1`) and in review
 * threads. It posts no check, so nothing stopped a merge — or 30.1.0's
 * release, merged five seconds after it was marked ready — before the review
 * had finished. This reads both, and says whether the review is done and
 * nothing it found is left open:
 *
 *   - the summary comment says the code review completed, of the commit at
 *     the pull request's head (a push after the review is not reviewed:
 *     comment `@codex review` to have it reviewed; Codex on #181);
 *   - no review thread Codex started is unresolved.
 *
 * Findings are judged by the threads, not by the summary's
 * `has_unresolved_findings`: the summary is written when the review ends and
 * stays "unresolved" after every thread has been answered and resolved.
 *
 * Usage (GITHUB_TOKEN and GITHUB_REPOSITORY in the environment):
 *   node scripts/codex-gate.mjs --pr <number> [--status]
 *       --status also sets a `codex-review` commit status on the PR's head, so
 *       the gate shows on the PR whichever event ran it (comment events have
 *       no check run of their own on the PR).
 *   node scripts/codex-gate.mjs --commit <sha>
 *       for a release: the merged pull request the commit came from must have
 *       passed. Exits 1 when it did not, or when no pull request is found.
 */
import { fileURLToPath } from "node:url";

const API = process.env.GITHUB_API_URL ?? "https://api.github.com";
const REPO = process.env.GITHUB_REPOSITORY ?? "";
const TOKEN = process.env.GITHUB_TOKEN ?? "";
const BOT = /^chatgpt-codex-connector(\[bot\])?$/;
const STATE = /<!--\s*codex-review-state:v1\s*([\s\S]*?)-->/;

async function gh(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/vnd.github+json", ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: HTTP ${res.status}`);
  return res.json();
}

/** The review state Codex last wrote, or null when it has not reported. */
export function reviewState(comments) {
  for (const c of [...comments].reverse()) {
    if (!BOT.test(c.user?.login ?? "")) continue;
    const m = STATE.exec(c.body ?? "");
    if (!m) continue;
    try {
      return JSON.parse(m[1].replace(/&#123;/g, "{").replace(/&#125;/g, "}").trim());
    } catch {
      return null;
    }
  }
  return null;
}

/** The verdict for one pull request at `headSha`: `{ ok, pending, reason }`. */
export function verdict(state, unresolvedCodexThreads, headSha) {
  const review = state?.code_review;
  if (!review || !review.status) return { ok: false, pending: true, reason: "Codex has not reviewed this pull request yet" };
  if (review.status !== "completed") return { ok: false, pending: true, reason: `Codex review is ${review.status}` };
  const reviewed = typeof review.commit_sha === "string" ? review.commit_sha : "";
  if (!headSha || reviewed !== headSha) {
    return {
      ok: false,
      pending: true,
      reason: `Codex reviewed ${reviewed.slice(0, 7) || "nothing"}, not the head ${String(headSha).slice(0, 7)}: comment "@codex review"`,
    };
  }
  if (unresolvedCodexThreads > 0) {
    return { ok: false, pending: false, reason: `${unresolvedCodexThreads} Codex review thread(s) unresolved` };
  }
  return { ok: true, pending: false, reason: "Codex review completed; nothing left open" };
}

/**
 * Codex threads not resolved, over every page. A lookup that fails — an error
 * in the response, or no thread list where one must be — throws rather than
 * reading as "none" (Codex on #181).
 */
export async function unresolvedThreads(number) {
  const [owner, name] = REPO.split("/");
  const query = `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{isResolved comments(first:1){nodes{author{login}}}}}}}}`;
  let open = 0;
  let after = null;
  for (;;) {
    const data = await gh("/graphql", { method: "POST", body: JSON.stringify({ query, variables: { owner, name, number, after } }) });
    if (data?.errors?.length) throw new Error(`review threads: ${data.errors.map((e) => e.message).join("; ")}`);
    const conn = data?.data?.repository?.pullRequest?.reviewThreads;
    if (!conn || !Array.isArray(conn.nodes) || !conn.pageInfo) throw new Error("review threads: no thread list in the response");
    open += conn.nodes.filter((t) => !t.isResolved && BOT.test(t.comments?.nodes?.[0]?.author?.login ?? "")).length;
    if (!conn.pageInfo.hasNextPage) return open;
    after = conn.pageInfo.endCursor;
  }
}

/** Every comment on the pull request, page by page. */
async function allComments(number) {
  const out = [];
  for (let page = 1; ; page++) {
    const batch = await gh(`/repos/${REPO}/issues/${number}/comments?per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new Error("comments: not a list");
    out.push(...batch);
    if (batch.length < 100) return out;
  }
}

async function check(number, headSha) {
  const comments = await allComments(number);
  return verdict(reviewState(comments), await unresolvedThreads(number), headSha);
}

/**
 * Check and publish: an earlier success on the head is withdrawn before
 * anything is read, and a check that fails leaves an error, never the old
 * success (Codex on #181).
 */
export async function publish(setStatus, checkFn) {
  await setStatus("pending", "Checking the Codex review");
  let v;
  try {
    v = await checkFn();
  } catch (err) {
    await setStatus("error", `Could not check the Codex review: ${err.message}`);
    throw err;
  }
  await setStatus(v.ok ? "success" : v.pending ? "pending" : "failure", v.reason);
  return v;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (!REPO || !TOKEN) throw new Error("GITHUB_REPOSITORY and GITHUB_TOKEN are required");
  const commit = opt("--commit");
  let number = Number(opt("--pr"));
  if (commit) {
    const pulls = await gh(`/repos/${REPO}/commits/${commit}/pulls`);
    const merged = pulls.find((p) => p.merged_at);
    if (!merged) throw new Error(`no merged pull request found for ${commit}: a release must come from a reviewed pull request`);
    number = merged.number;
  }
  if (!Number.isInteger(number) || number < 1) throw new Error("--pr <number> or --commit <sha> is required");
  // The head is read first, and the status goes on that same commit: one that
  // lands meanwhile gets its own run.
  const headSha = (await gh(`/repos/${REPO}/pulls/${number}`)).head.sha;
  const setStatus = (state, description) =>
    gh(`/repos/${REPO}/statuses/${headSha}`, {
      method: "POST",
      body: JSON.stringify({ state, context: "codex-review", description: description.slice(0, 140) }),
    });
  if (args.includes("--status")) {
    const v = await publish(setStatus, () => check(number, headSha));
    console.log(`[codex-gate] #${number} at ${headSha.slice(0, 7)}: ${v.reason}`);
    return;
  }
  const v = await check(number, headSha);
  console.log(`[codex-gate] #${number} at ${headSha.slice(0, 7)}: ${v.reason}`);
  if (!v.ok) process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`[codex-gate] ${err.message}`);
    process.exit(1);
  });
}
