# Security

## API keys

PageWise stores LLM API keys outside the webview and never in the git repository: in the **operating system credential store** on Windows and Linux, and on macOS in an owner-only file that is not encrypted by PageWise (why: [MODEL-CONFIG.md, "Where a key is kept on macOS"](MODEL-CONFIG.md#where-a-key-is-kept-on-macos)):

| Platform | Storage |
|----------|---------|
| macOS | Owner-only `0600` atomic vault (`api-keys.vault` inside `app_data_dir`, plain JSON, included in backups, unreachable from `store_read_cmd`/`store_write_cmd`); deleting or replacing a key rewrites its `.bak` too (47.1.0) |
| Windows | Credential Manager (`pagewise` service, consolidated `api-keys-v2` vault) |
| Linux | Secret Service (`pagewise` service, consolidated `api-keys-v2` vault) |

Implementation: `src-tauri/src/secrets.rs`, `src/model/keys.ts`. The design is in [MODEL-CONFIG.md](MODEL-CONFIG.md).

### How a key is used

Keys are stored per connection (`c_` + 4–16 lowercase letters or digits), not per provider, and each is bound to the origin of the connection's base URL at the moment it is saved. Model requests are made in Rust (`src-tauri/src/model_proxy.rs`): a request may only go to the same origin as its connection's `baseURL` in `models.json`, a stored key is sent only when that origin is the one it was bound to, metadata and link-local hosts are always refused, an address on this computer or the local network is contacted only once the reader has allowed that origin in a native dialog (47.1.0, `src-tauri/src/local_endpoints.rs`), and Ollama connections never carry a key. Changing a connection's base URL to another origin deletes its key, so the key has to be entered again. Every connection is saved before it is tested, so there is no request to an unsaved address. Incoming auth, cookie and hop-by-hop headers are dropped. Requests refresh `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` or the macOS / Windows proxy setting with a short TTL (`src-tauri/src/system_proxy.rs`, supporting CIDR and prefix-wildcard bypass rules, no PAC).

### When the credential store refuses a key

In practice this is Linux without a running Secret Service (no GNOME Keyring / KWallet daemon). Since 44.0 the key is then kept **in memory for this session only**: the web view holds it and sends it with each request to that connection's origin, under the same origin rule as a stored key. Nothing is written to disk, Settings says the key is session-only, and it has to be entered again after a restart. Before 44.0 such a key was mirrored in plain text in `settings.json`; that file and the mirror are gone, and keys stored by earlier versions under provider names are neither read nor kept.

### Local files

Every JSON store the app keeps is written atomically — a temp file, `fsync`, rename — and a file that cannot be read is left exactly as it is and reported, never read as empty and written over (20.0). The OCR cache, the Markdown export and the annotated PDF are written the same way since 21.0; before that the first two renamed or wrote without `fsync`, and the export wrote in place. A store written by a later PageWise is not written by an earlier one at all (21.0). Store files are addressed by a validated single-component name under the app data directory, by our own Rust commands; the webview has no general file access to them.

### What leaves your machine

- Extracted document text sent to your configured LLM endpoint (since 50.0 also the passages an answer cites, to the model set for quick tasks)
- Optional vision payloads when using multimodal indexing
- OpenRouter requests include `HTTP-Referer` and `X-Title` headers (no secrets)
- The update check (31.0): one `GET https://api.github.com/repos/hxddh/pagewise/releases/latest`, at most once a day, 15 seconds after launch, and again when you choose Check for updates in Settings → About. It carries the webview's ordinary headers and nothing else — no document, setting, key or identifier — and is answered by comparing the release tag with the running version on your computer. A newer version is offered; nothing is downloaded until you take the offer. Offline or rate-limited, it is silent (`src/lib/update-check.ts`).
- Taking that offer. On macOS, and in every build made without the update key (`PAGEWISE_UPDATER_PUBKEY`), it opens the GitHub release page in your browser and the app downloads nothing. A Windows or Linux build made with the key updates itself (46.0): it asks `https://github.com/hxddh/pagewise/releases/latest/download/latest.json` for the installer, downloads it from that release, and checks its signature against the public key compiled into the app. The signature also covers the version number, so an older installer offered as a newer one is refused. Only then does the app save your work, run the installer and restart. If the download or the check fails, nothing is installed and the release page opens instead (`src-tauri/src/app_update.rs`).

### What stays local

- PDF/image files (read from paths you choose)
- Chat threads, one file per document (`chats/<id>.json`), with an index (`pagewise-v3-chats.json`) from document path to thread and from content fingerprint to path, so a renamed file keeps its conversation
- Connections and model roles without keys (`models.json`), and preferences (`preferences.json`)
- Recent files list (`recent.json`)
- The documents you have granted (`granted-documents.list`, written and read only by Rust — see below)
- The reader's marks (`marks.json`) and the record of findings (`findings.json`), each kept per document by path and content fingerprint, with each kept answer's full text in `finding-bodies/<id>.json` beside it
- What was typed and not sent or saved yet (`drafts.json`): the question in the ask box, a question being edited, a conclusion being rewritten, kept per document until it is sent, saved or cancelled
- The vision page cache (`index-cache.json`) — text the reader paid for, kept so it is not paid for twice
- Recognised text for scanned documents (`ocr/`, one file per document fingerprint, pruned to 256 MB)

Local OCR (31.0) runs in the Rust process: PDFium renders the page from the snapshot already read for the document, and PP-OCRv6 Small on ONNX Runtime reads it. Nothing leaves the computer. The runtime and models ship inside the app and are loaded from its own resource directory by absolute path (never from a system search path, where Windows can hold an older `onnxruntime.dll`); each was pinned by SHA-256 when the build fetched it (`scripts/fetch-ocr-runtime.mjs`): the models from oar-ocr's v0.7.0 release with the digests pdf-inspector pins, ONNX Runtime 1.28.0 from Microsoft's PyPI wheels, PDFium chromium/8230 from bblanchon/pdfium-binaries. The models are never downloaded at run time.

The webview reaches these files only through `store_read_cmd` / `store_write_cmd` (`src-tauri/src/store_io.rs`), which take a validated name — one `.json` component, or one inside `chats/` or `finding-bodies/` — resolved under the app data directory.

### Grants and the asset protocol

The webview can ask whether a path is granted, never grant one (21.0, `src-tauri/src/grants.rs`). A document becomes readable only through something you did outside the webview, observed in Rust: a file picked in the open dialog, dropped on the window, or handed to the app at launch or by the OS — and each is checked to be a document (by its first bytes) within the size cap before it is granted. A grant is one file, never a folder. Granted documents are remembered in `granted-documents.list` (at most 256, oldest dropped first), which no store command can address. Writing is narrower still: a save dialog makes the one file it returned writable, once, and nothing about it is persisted.

PDF bytes are streamed over chunked Tauri IPC (`read_file_bytes`), while standalone images use Tauri's `asset://` protocol, whose scope is **empty** in `tauri.conf.json`; granting a document adds exactly that file to it, before the IPC commands accept the path. Arbitrary `$HOME` reads are not possible.

## Pre-release checks

Before tagging a release, run:

```bash
npm run check:secrets   # scan tracked source for hardcoded credentials
npm test
npm run build
```

The CI workflow (`ci.yml`) runs the secret scan on pushes to `main` and on pull requests targeting `main`.

## Reporting vulnerabilities

If you discover a security issue, please open a private report via GitHub Security Advisories on [hxddh/pagewise](https://github.com/hxddh/pagewise/security/advisories/new) rather than filing a public issue.

## Developer hygiene

- Never commit `.env` files with real keys
- Use placeholder values in tests only (e.g. `sk-test`)
- Avoid logging `LlmSettings` objects containing `apiKey` — this is a code-review
  guideline, not an automatically enforced guarantee, so review diffs accordingly
