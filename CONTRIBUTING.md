# Contributing to PageWise

Thanks for your interest in PageWise!

## Development setup

```bash
git clone https://github.com/hxddh/pagewise.git
cd pagewise
npm install
npm run tauri dev
```

## Project layout

```
src/                 React frontend
src-tauri/           Rust backend (Tauri)
src/i18n/            Translations (en, zh-CN)
scripts/             Version sync, secret scan
docs/                Security, release guides
docs/reviews/        Reviews and evaluations behind each round (index: README.md)
```

## Before submitting changes

```bash
npm test
npm run check:secrets
npm run build
# Rust changes (CI runs both with warnings as errors):
(cd src-tauri && cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings)
```

`npm run build` includes the complexity budget (`npm run check:budget`). If
your change raises a measure on purpose, re-record it with
`npm run check:budget -- --update` and say in the pull request which measure
rose and why; see [docs/RELEASE.md](docs/RELEASE.md).

## Pull requests

1. Fork and create a feature branch from `main`
2. Keep changes focused; match existing code style
3. Update `CHANGELOG.md` under **Unreleased** for user-visible changes
4. Do not commit API keys, `.env` files, or local `settings.json`

## Changelog entries

A CHANGELOG entry tells a reader what changed for them and, for a fix, what
was wrong. Keep it short:

- One bullet per change, in plain words: what it does now, what it did before
  if that matters, and the version or review section it comes from.
- No marketing language ("deeper", "sharper", "qualitative leap",
  "blazing"): if a change is faster, give the number; if it is better, say
  what it now gets right.
- Investigation, measurements and reasoning belong in the pull request or in
  `docs/reviews/`, linked from the entry, not in the entry itself.
- Security and data-loss fixes say so in their first words.

## Versioning

Edit `VERSION` and run `npm run version:sync`. Release maintainers tag `v*` after merging to `main`. When to release, and what major / minor / patch mean here, is in [docs/RELEASE.md](docs/RELEASE.md).

## Questions

Open a [GitHub Discussion](https://github.com/hxddh/pagewise/discussions) or issue for bugs and feature requests.
