# Release guide

## When to release (v45)

- **A fix for a security hole, or for anything that loses or corrupts the
  reader's data, ships at once as a patch release (N.M.x), on its own.** It
  carries no feature work, so it can be read and shipped the same day
  (21.0.1 is the example).
- **Feature work ships when it is ready**, as one release with one changelog
  section. There is no weekly slot and no waiting period between releases,
  major ones included: the maintainer decides when a round ships (the v42
  "at most once a week" rule was removed at the maintainer's request in v45).
- **The version number means something** (semver, from 43.0 on):
  - **major** only for a break: stored data or settings a previous version
    cannot read or that this version cannot read from a previous one, a
    removed feature, or a change to supported platforms (31.0 dropping Intel
    macOS is the model);
  - **minor** for new features and behaviour changes that keep everything a
    reader has;
  - **patch** for fixes only.
  An evaluation round (vN in `docs/reviews/`) is a unit of work, not a version
  number: it ships as whatever its contents are, usually a minor.
- **The complexity budget is not raised quietly.** A commit that pushes a
  measure over `scripts/complexity.snapshot.json` and re-records the snapshot
  in the same change passes the check, so the check alone does not hold the
  line: the pull request has to say which measure rose, by how much, and why
  (`npm run check:budget -- --explain` prints what each measure counts). A
  raise without that written reason is sent back in review.

## Version bump

1. Edit [`VERSION`](../VERSION) (canonical semver, e.g. `0.2.1`)
2. Sync all manifests:

   ```bash
   npm run version:sync
   ```

3. Update [`CHANGELOG.md`](../CHANGELOG.md)

## Pre-release checklist

```bash
npm run check:secrets
npm test
npm run build
npm run tauri build
```

Verify:

- [ ] No API keys in git history or working tree
- [ ] About screen shows correct version
- [ ] macOS `.dmg` opens and app launches
- [ ] Windows installer runs and the app starts (keys land in Credential Manager)
- [ ] Linux `.AppImage` runs (keys land in Secret Service — needs a running keyring daemon)
- [ ] Agent works with a tool-capable model
- [ ] Keychain read/write in Settings → Models → Connections (and the session-only notice when the store refuses)
- [ ] Local OCR on every platform's installed build (31.0): open a scanned PDF, its pages are read without a cloud call, a quote from it locates; Settings shows local OCR available
- [ ] The release commit's pull request shows `codex-review` passing (the release job checks it too)

## Artifacts

`release.yml` builds on three runners in parallel and attaches everything to one
release:

| Runner | `--bundles` | Produces |
|---|---|---|
| `macos-latest` (Apple Silicon) | `dmg,app` | `PageWise_<v>_aarch64.dmg` (the `.app` is built for the version check, not published) |
| `windows-latest` | `msi,nsis` | `PageWise_<v>_x64_en-US.msi`, `PageWise_<v>_x64-setup.exe` |
| `ubuntu-22.04` | `deb,appimage` | `pagewise_<v>_amd64.deb`, `pagewise_<v>_amd64.AppImage` |

Since 31.0 macOS is built for **Apple Silicon only, macOS 14 or later**. Local OCR runs on ONNX Runtime 1.28, which publishes no Intel macOS build and needs macOS 14; until 30.x the build was universal (aarch64 + x86_64) for macOS 12. The job builds natively on the arm64 runner, so bundles land under `src-tauri/target/release/bundle` like the other platforms.

Every platform's build fetches the local-OCR runtime first (`npm run ocr:fetch`, run by `beforeBuildCommand`): ONNX Runtime, PDFium and the PP-OCRv6 models, each pinned by SHA-256 in `scripts/fetch-ocr-runtime.mjs`, into `src-tauri/resources/ocr/`, which the per-platform `tauri.<os>.conf.json` bundles as `ocr/`. On Windows the Visual C++ runtime ONNX Runtime needs is copied from the runner beside the executable. The workflow fails a platform whose build lacks any of it.

Ubuntu 22.04 rather than `ubuntu-latest` on purpose: a binary's glibc floor is the image it was built on, so building on the oldest supported image is what lets it run on anything older.

**Still not produced:** any ARM Linux or ARM Windows build.

`fail-fast` is off, so one broken runner does not cancel the others and every platform's failure is seen in one run. The release job then publishes **every platform or none** (v31.1): it runs only when `needs.build.result == 'success'`, because 31.0 shipped with one installer missing after the job ran past a failed build. Re-run the failed job and the release follows. `scripts/workflow-guards.test.mjs` holds the condition.

## GitHub release

1. Commit and push to `main`
2. Tag:

   ```bash
   git tag -a v0.2.0 -m "PageWise 0.2.0"
   git push origin v0.2.0
   ```

3. GitHub Actions (`release.yml`) builds all three platforms and attaches them to the release, **or** upload local installers manually via the Releases UI.

### After the release: the installers, installed

`release.yml` publishes a **pre-release** (57.0). `installed-app.yml` runs once it has finished (or by hand, with a tag), and makes it the latest release when every platform has opened it; until then no app offers it. If a platform fails, re-run that job, or run the workflow by hand with the tag. A run for an older version never makes it the latest, and a run whose files were replaced since stops: the run for the new files decides (58.0). `release.yml` refuses a version that is already out; a fix to it is a new version. It installs the published `.dmg`, `.exe`, `.deb` and AppImage on their own systems, opens a PDF, checks that the page is really drawn, and keeps a screenshot of each for you to look at: title bar, icon, and the menu language on macOS. Then it marks a passage, renames the file and asks a model on the runner (60.0, `scripts/installed-journey.mjs`): a mark that did not stay with the file holds the release, anything else there is a warning to read in the run's summary. It does not cover the dialog that approves an address on this computer or network, since that needs the app's controls driven from outside; look at that one by hand.

### Code signing

The macOS bundle is **ad-hoc signed** — `bundle.macOS.signingIdentity: "-"` in `tauri.conf.json`. This is deliberate and is the supported option for a project without an Apple Developer certificate ([Tauri: Ad-Hoc Signing](https://v2.tauri.app/distribute/sign/macos/)).

Why it is not optional: on Apple Silicon, macOS requires every executable to carry a signature, and a **downloaded** `.app` that has none is not reported as an unverified developer — it is reported as *"PageWise is damaged and can't be opened. You should move it to the Trash."* 17.0.0 shipped that way and produced exactly that message: the published `.app` had no `Contents/_CodeSignature` at all. Ad-hoc signing gives the bundle a real signature, so the failure mode is the ordinary unverified-developer prompt, which has a way through (right-click → **Open** before macOS 15; **System Settings → Privacy & Security → Open Anyway** from macOS 15 on).

What it does **not** do is remove the prompt. Only notarization does, and its requirements are listed under "Signing roadmap" below.

Until then, the README's install section is the user-facing instruction, and it is the place to keep current: the "damaged" wording, the one-line `xattr -dr com.apple.quarantine` fix, and the macOS 15 change to the manual bypass are all recorded there.

### In-place updates (46.0)

On Windows and Linux PageWise can install a newer release itself
(`src-tauri/src/app_update.rs`). It downloads the installer, checks its
signature against a public key compiled into the build, and restarts. macOS
keeps the link to the release page until it is notarized (below). The code
and the workflow are in place, but **nothing happens until the owner sets the
key**. Until then every build offers the link, as before.

The key is a Tauri updater key (minisign). It is unrelated to Apple or Windows
code signing and costs nothing. Once, on the owner's own computer:

1. `npx tauri signer generate -w ~/.tauri/pagewise.key` and choose a password.
   Keep the private key file and its password safe: an installer is trusted
   only if it is signed with them. If the key is lost, the builds that hold the
   old public key can no longer update in place, and those readers must
   download the next release by hand.
2. Repository secrets: `TAURI_SIGNING_PRIVATE_KEY` (the contents of
   `~/.tauri/pagewise.key`) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
3. Repository variable, not a secret, since it is public:
   `PAGEWISE_UPDATER_PUBKEY` (the contents of `~/.tauri/pagewise.key.pub`).

With all three set, the Windows and Linux builds of the next release
are compiled to check signatures, and the `sign` job, the only one that is
given the key, signs their installers. The release then carries `.sig`
files beside the `.exe`, `.msi`, `.AppImage` and `.deb`, and a `latest.json`
(`scripts/updater-manifest.mjs`), which is what
`releases/latest/download/latest.json` serves to the updater.
`requireSignedVersion` is on, so an old installer offered under a newer
version number is refused.

The first release built with the key still has to be installed by hand. From
then on, its readers are offered "Install and restart". Readers on 45 and
earlier keep the link.

### Signing roadmap

Nothing below is configured; it is the list of what would be, so the work is
a known size when the certificates exist. No secret named here is set today.
(The updater key above is separate.)

**macOS — Developer ID + notarization.** Needs an Apple Developer Program
membership (USD 99/year) and a `Developer ID Application` certificate. Then:

1. Repository secrets: `APPLE_CERTIFICATE` (base64 `.p12`),
   `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` (e.g.
   `Developer ID Application: … (TEAMID)`), and for `notarytool` either
   `APPLE_ID` + `APPLE_PASSWORD` (app-specific) + `APPLE_TEAM_ID`, or an App
   Store Connect API key (`APPLE_API_ISSUER`, `APPLE_API_KEY`,
   `APPLE_API_KEY_PATH`).
2. In `release.yml`'s `Build` step, an `env:` that passes those only on the
   macOS runner (`if: runner.os == 'macOS'` on a separate step, or
   `${{ runner.os == 'macOS' && secrets.X || '' }}`); Tauri imports the
   certificate into a temporary keychain, signs, notarizes and staples when
   they are present.
3. `bundle.macOS.signingIdentity` stays `"-"` in `tauri.conf.json` for local
   builds; the env var overrides it in CI.
4. The README's `xattr` / "Open Anyway" instructions are removed in the same
   release, and the bundled OCR libraries (`ocr/*.dylib`) must be signed with
   the same identity or notarization rejects the bundle.

**Windows — Authenticode.** Today the installers are unsigned, so SmartScreen
warns ("Windows protected your PC") until the download builds reputation.
Two options:

- **Azure Trusted Signing** (no hardware token; for an individual or
  organisation that passes Microsoft's identity validation): an Azure
  account, a Trusted Signing account and certificate profile, and
  `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET` / `AZURE_TENANT_ID` secrets.
  `bundle.windows.signCommand` in `tauri.windows.conf.json` calls
  `trusted-signing-cli` (installed in a step before `Build`) with the
  endpoint, account and profile names.
- **An OV/EV code-signing certificate** from a CA: since 2023 the key must live
  on a hardware token or a cloud HSM, so in CI this is again a
  `signCommand` around the vendor's signing tool rather than a `.pfx` secret.

Either way the signature must cover the `.msi`, the NSIS `.exe` and the
bundled `onnxruntime.dll` / `pdfium.dll`.

**Linux** needs nothing to run; a detached GPG signature or a published
`SHA256SUMS` for the release assets would let readers verify downloads, and
is the cheapest of the three.

## Window material (18.0)

The main window is `transparent: true` with `macOSPrivateApi: true`, and the app asks for a material at runtime (`setEffects`: macOS vibrancy, Windows Mica) plus a theme-matched `setBackgroundColor`. Two consequences for a release:

- The capabilities file must keep `core:window:allow-set-effects` and `core:window:allow-set-background-color`. Neither is in `core:window:default`.
- Linux has no equivalent. The app is written so that the unsupported case is the plain opaque app: `data-material` is only set when the effect took, and the translucent surfaces are gated on it. A Linux screenshot showing a solid sidebar is correct, not a bug.

## CI

- **ci.yml** — secret scan, unit tests, frontend typecheck/build, version-sync
  drift check (including `Cargo.lock`), capability/workflow security guards,
  Windows checks, `cargo fmt --check` and `cargo clippy --all-targets --locked
  -- -D warnings` (Linux only, v42), and `cargo test --locked` (Rust, on all
  three platforms) on pushes to `main` and PRs targeting `main`
- **Action pinning** (v42) — every `uses:` names a full commit SHA with its
  tag in a trailing comment (`@<sha> # v4.4.0`); a tag can be moved, a SHA
  cannot. `dtolnay/rust-toolchain` has no release tags, so it is pinned to a
  commit of its `stable` branch and given `toolchain: stable` explicitly.
  `.github/dependabot.yml` proposes updates weekly (npm, cargo, actions), and
  `scripts/workflow-guards.test.mjs` fails on an unpinned action or a
  `curl … | sh`. The Ollama eval installs a pinned Ollama release checked
  against the SHA-256 in that release's `sha256sum.txt`.
- **codex-gate.yml** (31.0) — sets a `codex-review` commit status on each pull
  request (checking out the trusted default branch): pending until Codex's
  review of the head commit completes (after another push, comment `@codex
  review` to have the new head reviewed), failing while a thread Codex started
  is unresolved, passing once nothing is left open. It is a merge gate
  only if the repository requires it: Settings → Branches → `main` → require
  status checks → `codex-review`. `release.yml` checks the same for the pull
  request the release commit came from, so a release is gated either way.
- **release.yml** — triggered on `v*` tags or dispatched manually. Three jobs:
  `prepare` (tag/VERSION match, CHANGELOG section, secret scan, tests — all the
  failures that should not cost a build), `build` (the three-platform matrix),
  and `release` (verifies every bundle artifact matches the release version and
  publishes one release whose body is that version's CHANGELOG section followed
  by the generated commit list)
