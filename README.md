# PageWise

A local-first desktop PDF reader where **every AI answer cites the exact page and verbatim passage it rests on — and verifies both on your machine**.

Built with **Tauri 2**, **React 19**, and the [Vercel AI SDK](https://ai-sdk.dev). Reading, instant full-text search (`⌘F`), highlights, margin notes, and scanned-page OCR work offline out of the box with no account and no API key. When you connect an LLM, only the pages the assistant reads are sent to the provider you choose — and, the first time you ask about the whole of a document of 30 pages or more, each section's text, so your model can write that document's section map.

## Download

Installers for every release are published on [GitHub Releases](https://github.com/hxddh/pagewise/releases):

| Platform | Asset |
|---|---|
| macOS 14+ (Apple Silicon) | `PageWise_<version>_aarch64.dmg` |
| Windows (x86-64) | `PageWise_<version>_x64-setup.exe` or `PageWise_<version>_x64_en-US.msi` |
| Linux (x86-64) | `pagewise_<version>_amd64.AppImage` or `.deb` |

## Highlights

- **First a reader, instant on open** — Smooth virtualized scrolling, per-document **Fit Width** (`⌘0`) and **Fit Page** (`⌘9`), **Two pages** side by side, cursor-anchored trackpad pinch-to-zoom, reader **Back / Forward** history (`Alt+←` / `Alt+→`), printed page labels (`iv`, `A-3`), internal GoTo links, top-right non-blocking search (`⌘F`, `Enter` / `⇧Enter` / `⌘G`) with BM25 related-page fallback, session-only in-memory password unlock for encrypted PDFs, Light, Dark or System appearance, and a **White**, **Warm** or **Dim** page tone.
- **Scanned pages you can select, search, and cite** — Local OCR (PP-OCRv6 in Rust, English and Chinese with one model, offline) populates a geometry-calibrated text layer over rotated and cropped scanned pages so you can drag-select text, highlight passages across page breaks, search, and verify citations without spending a cloud call.
- **The Living Margin** — Close the assistant column and keep asking from the compact floating bar: live tool progress, mid-run steering, uncited summary cards, and cited passages stream directly into the page's outer margin with colour-coded verification ties.
- **Citations checked in the run** — Every factual sentence cites its page and verbatim wording (`〔p12 "…"〕`). PageWise locates those words on the page — handling Markdown formatting, ligatures, hyphenated line breaks, multi-column tables and struck-out revisions — and checks that the sentence's figures, units and dates are in the quoted passage. Once the answer is complete, the quick model reads the same sentences against the same passages, in one call. When a quote does not hold, the assistant gets one more step, in the same answer, to read the page — and its correction replaces the sentence it corrects.
- **Long documents** — A book-length PDF is searched by relevance, not page order: a section whose heading carries the words comes first, the table of contents last, and every hit says which section it is in. Ask about the whole of a 300-page document and the assistant builds a **section map** — a line or two per section, with its pages, written once by your model from each section's own text and kept for that document — then reads the parts the question turns on. The map also appears under each entry in the outline sidebar.
- **Answers in your language** — Ask in Chinese about an English contract (or the reverse) and the answer comes back in the language you asked in, with the quotes left in the document's own words.
- **Keep, and the Record** — One verb for saving: **Keep** a highlighted passage or a dragged region (`[Ask about this] [Keep]`), or an answer; attach notes right in the margin; everything kept — and the assistant's verified conclusions — is in the **Record** ledger, persisted locally and carried across file renames/moves by content fingerprint.
- **Three clean exports** — **Report (`.md`)** with findings, trust status, and what you kept; **PDF with evidence** writing highlights and pop-up notes directly into a standard PDF copy; and **Conversation (`.md`)** (plus **CSV with sources** under any cited table).
- **Providers & privacy** — First-run setup is one screen: pick **OpenAI**, **DeepSeek**, **OpenRouter**, **Ollama (local)** or another OpenAI-compatible address, enter a key, and the app lists the service's models, picks one for answers and one that can see images for scanned pages, and tests both before saving. If the service has no model that can see images, scanned pages are read on your computer, or you can add OpenRouter for them in one step. Model requests are made by the desktop side, which binds each stored key to its connection's origin and sends it only there, so a key in the OS credential store never reaches the web view. Where the credential store refuses a key (Linux without a running Secret Service), it is kept in memory for this session only and never written to disk. Proxy settings (`HTTPS_PROXY` / OS proxy with CIDR & wildcard `NO_PROXY`; no PAC) are re-read every few seconds, so a proxy switched on or off applies without a restart. For Ollama, start the server with `OLLAMA_CONTEXT_LENGTH=32768`: its OpenAI-compatible endpoint ignores the window an app asks for, and the app reads what fits in the window Ollama actually runs. API keys live in Windows Credential Manager or the Linux Secret Service; on macOS, where the app is not notarized, in an owner-only file in the app's data folder (see [docs/SECURITY.md](docs/SECURITY.md)). Zero telemetry; at most once a day the app asks GitHub whether a newer release exists, and offers its page.

## Prerequisites (building from source)

| Requirement | Notes |
|-------------|-------|
| [Node.js](https://nodejs.org/) 22+ | Frontend & tooling |
| [Rust](https://www.rust-lang.org/tools/install) | Tauri backend |

## Quick start

```bash
git clone https://github.com/hxddh/pagewise.git
cd pagewise
npm install
npm run tauri dev
```

## Configuration

Everything lives in one Settings page across three groups:

- **Appearance** — Light, Dark or System for the window; English and 简体中文. The page tone (**White**, **Warm** paper, or **Dim** for reading in the dark) changes only the page and is chosen in the zoom menu, beside the page sizes.
- **Reading** — Reading text scale, local OCR for scanned pages, pages read in the cloud (`Off` / `Auto` / `All`), and, under the last, how much text has been read from pages (with the section maps), which can be cleared.
- **Models** — Three roles, each a connection and a model: **Assistant** (with **Thinking** — Automatic or the levels that model supports), **Scans** (a model that can see images; same as the assistant if unset) and **Quick tasks** (writing section maps, and reading each answer's cited sentences once more against their passages; the assistant if unset). Scans and Quick tasks are one line under the Assistant until its **Change** is pressed. Each role shows what its model can do and where that came from. **Connections**: any number, each with its base URL, key, a test, and for OpenAI-compatible addresses extra headers and declared capabilities. Under each answer: the model that answered, its tokens, cache reads, reasoning tokens, and any setting that model ignored.

See [docs/SECURITY.md](docs/SECURITY.md) for credential storage details.

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Vite dev server |
| `npm run tauri dev` | Desktop app in development |
| `npm run build` | Production frontend build (runs complexity budget check) |
| `npm run tauri build` | Build platform installers |
| `npm test` | Unit, CSS hygiene, i18n, capability, and carrier tests |
| `npm run eval` | Offline evaluation suite: search, quote location, number verification, PDF annotations, and OCR (see [eval/README.md](eval/README.md)) |
| `npm run perf` | Performance budgets for boot, open, scrolling, thumbnails, search, a streamed answer, a long chat, the Record, 20 documents in turn and a scanned document (`scripts/perf-probe.mjs`) |
| `npm run ui:inventory` | Verify UI budgets, contrast, layout non-clipping, and sentence tallies against a running dev server |
| `npm run check:secrets` | Pre-release secret scan |
| `npm run version:sync` | Sync `VERSION` → `package.json`, Cargo, and fallback constants |

## macOS & Windows first launch notes

Releases are not code-signed by a certificate authority yet: the macOS bundle is ad-hoc signed (`signingIdentity: "-"`) and **not notarized**, and the Windows installers are **unsigned**, so both systems warn on first launch. If macOS Gatekeeper blocks first launch after download, run once:

```bash
xattr -dr com.apple.quarantine /Applications/PageWise.app
```

Or attempt to open PageWise once, then open **System Settings → Privacy & Security** and click **Open Anyway**. On Windows SmartScreen, choose **More info → Run anyway**. See [docs/RELEASE.md](docs/RELEASE.md) for release details and the signing roadmap.

## Architecture

```
React 19 UI  →  PagewiseChatTransport + ToolLoopAgent (Vercel AI SDK)
             →  Tauri invoke  →  Rust (pdf-inspector, lopdf annotations, atomic stores, grants,
                                     local OCR: PDFium + PP-OCRv6 on ONNX Runtime)
             →  Credential Manager / Secret Service / owner-only vault (macOS)  →  API keys
```

## Contributing & License

See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under MIT — see [LICENSE](LICENSE).
