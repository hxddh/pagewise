/**
 * Is there a newer PageWise? (v31 E8)
 *
 * One request to GitHub's "latest release" for this repository — nothing else
 * is sent, no document, no setting — compared with the running version. There
 * is no in-app installer: a newer version is offered as a link to its release
 * page, where the reader downloads it, so the app holds no signing keys and
 * the release process is unchanged (docs/reviews/2026-11-29-pagewise-v31-evaluation.md §3.10).
 *
 * Since 46.0, on Windows and Linux, a build that carries the release signing
 * key installs the release itself instead (`src-tauri/src/app_update.rs`):
 * the installer is downloaded, its signature checked, and the app restarts.
 * macOS, and any build without the key, keeps the link.
 *
 * Settings → About checks on request; the app checks by itself at most once a
 * day, and offers each new version until the reader acts on it or dismisses
 * it. Offline or rate-limited, it says nothing.
 */
import { openUrl } from "@tauri-apps/plugin-opener";
import { invokeCmd } from "./invoke-cmd";
import { flushBeforeExit } from "./exit-flush";
import { isTauriRuntime } from "./runtime";

const REPO_URL = "https://github.com/hxddh/pagewise";
const LATEST_RELEASE_API = "https://api.github.com/repos/hxddh/pagewise/releases/latest";

/** At most one unprompted check a day. */
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const LAST_CHECK_KEY = "pagewise.updateCheckedAt";
const OFFERED_KEY = "pagewise.updateOffered";

export interface Release {
  version: string;
  url: string;
}

/** Whether `latestTag` (`v31.0.1`) is a later version than `current` (`31.0.0`). */
export function isNewerSemver(latestTag: string, current: string): boolean {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]!
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(latestTag);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/** The newer release, null when this is the latest; throws when GitHub cannot be asked. */
export async function newerRelease(current: string, fetchImpl: typeof fetch = fetch): Promise<Release | null> {
  const res = await fetchImpl(LATEST_RELEASE_API, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { tag_name?: unknown; html_url?: unknown };
  const tag = typeof data.tag_name === "string" ? data.tag_name.trim() : "";
  if (!tag || !isNewerSemver(tag, current)) return null;
  const url =
    typeof data.html_url === "string" && data.html_url.startsWith(`${REPO_URL}/releases/`)
      ? data.html_url
      : `${REPO_URL}/releases/latest`;
  return { version: tag.replace(/^v/i, ""), url };
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private storage unavailable: the check simply runs again next launch.
  }
}

/**
 * The reader acted on the offer of `version`, or dismissed it: it is not
 * offered again. Called from the toast, not when it is shown (v31.1) — an
 * offer that was never seen through comes back with the next day's check.
 */
export function markReleaseOffered(version: string): void {
  store(OFFERED_KEY, version);
}

/**
 * The unprompted check: a release to offer, or null — when it was checked in
 * the last day, nothing is newer, the reader saw this version's offer through
 * already, or the request failed.
 */
export async function releaseToOffer(
  current: string,
  now = Date.now(),
  fetchImpl: typeof fetch = fetch,
): Promise<Release | null> {
  const last = Number(stored(LAST_CHECK_KEY) ?? 0);
  // Either way: a last check in the future is a clock that was put right since, and nothing was checked until then (58.0).
  if (Number.isFinite(last) && Math.abs(now - last) < CHECK_EVERY_MS) return null;
  store(LAST_CHECK_KEY, String(now));
  let release: Release | null;
  try {
    release = await newerRelease(current, fetchImpl);
  } catch {
    return null;
  }
  return release && stored(OFFERED_KEY) !== release.version ? release : null;
}

/** Whether this build installs a release itself (Windows and Linux with the signing key, 46.0). */
export async function canInstallInPlace(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return (await invokeCmd<boolean>("app_update_supported")) === true;
  } catch {
    return false;
  }
}

/** The version installed and waiting for its restart. */
let installed: string | null = null;

async function restartInto(): Promise<"unsaved" | "done"> {
  if (!(await flushBeforeExit("update"))) return "unsaved";
  await invokeCmd("app_update_restart");
  return "done";
}

/**
 * Take the reader to `release`: installed in place and restarted where this
 * build can, else its release page. A download that fails (offline, a
 * signature that does not match, the manifest naming another version) opens
 * the page too, so the offer never just stops.
 *
 * Between the download and the install the app stops a running answer and
 * saves (exit-flush.ts), as closing the window does: the install ends the
 * process. While a write still fails nothing is installed, the reader is told,
 * and the offer stays: `"unsaved"`. Where the install returns (Linux, after a
 * password prompt the reader can work on behind), it saves once more before the
 * restart; with that save failing, taking the offer again only restarts.
 */
export async function getRelease(release: Release): Promise<"unsaved" | "done"> {
  if (installed === release.version) return restartInto();
  if (await canInstallInPlace()) {
    let downloaded = false;
    try {
      await invokeCmd("app_update_download", { version: release.version });
      downloaded = true;
    } catch {
      // Fall through to the page.
    }
    if (downloaded) {
      if (!(await flushBeforeExit("update"))) return "unsaved";
      try {
        await invokeCmd("app_update_install");
        installed = release.version;
        return await restartInto();
      } catch {
        // Fall through to the page.
      }
    }
  }
  await openUrl(release.url).catch(() => {});
  return "done";
}
