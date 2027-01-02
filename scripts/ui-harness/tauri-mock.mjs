/**
 * A fake Tauri shell, so the app can be opened in a browser and looked at.
 *
 * Every UI review of PageWise up to 7.8 was done by reading code. The 5.3 one
 * said so in its first paragraph — it tried this exact thing, got a blank page
 * and `Cannot read properties of undefined (reading 'invoke')`, and concluded
 * "视觉设计我评不了". That is why "the UI is coarse" kept being raised and never
 * resolved: nobody could see it.
 *
 * The app checks for `__TAURI_INTERNALS__` and calls six Rust commands. That is
 * a small enough surface to fake, and faking it is worth more than any amount
 * of further reading.
 *
 * This runs as a Playwright init script — it is never imported by the app and
 * never reaches a bundle. The production code is untouched by it, which is the
 * point: a harness that required a code path in the app would be a harness that
 * could ship.
 *
 * Three things about Tauri v2 that are not obvious and cost an hour each:
 *
 *   1. `Store.get` destructures a `[value, exists]` tuple. Returning the bare
 *      value gives "(intermediate value) is not iterable" from inside the
 *      plugin, nowhere near the store call.
 *   2. `unlisten` reads `window.__TAURI_EVENT_PLUGIN_INTERNALS__`, a different
 *      global from `__TAURI_INTERNALS__`. Without it every listener teardown
 *      throws.
 *   3. `@tauri-apps/api/window` needs `metadata.currentWindow` present before
 *      the first import, or the module throws at load and the whole app is a
 *      blank page with no useful error.
 *
 * WHAT THIS IS NOT: the real thing. Chromium here, WebKitGTK / WebView2 /
 * WKWebView there. Font rasterization and a few CSS behaviours differ, so this
 * settles layout, empty states, duplicated copy and dead space — not pixels.
 * Do not assert a colour or a font metric from it.
 */

/**
 * Pages in the fixture the harness opens.
 *
 * It has to match, and it is not a detail. The mock reports the page count and
 * page text while pdf.js renders the real file, so a mock that claims more
 * pages than the PDF has produces "Invalid page request." on the canvas the
 * moment anything navigates past the end — which looks exactly like a
 * rendering bug and is the app reporting the truth about a lie it was told.
 *
 * That is the second false finding this harness produced. The first was page
 * text too short for `isRasterHeavyPage`, which raised the "Image-based PDF"
 * hint. Both come from the same mistake: fake data that is not internally
 * consistent with the real file underneath it. Anything surprising in a
 * screenshot gets checked against the fixture before it gets called a defect.
 *
 * The fixture is `text-pages.pdf`, three pages, generated for this harness
 * rather than borrowed from the Rust tests. The one-page fixture used before it
 * made the thumbnail, outline and marks sidebar impossible to photograph:
 * PreviewToolbar hides that whole control behind `totalPages > 1`, correctly,
 * so the sidebar simply did not exist to open. It nearly got reported as a
 * missing button — the fifth false finding this harness would have produced.
 */
export const FIXTURE_PAGE_COUNT = 3;

/** The document the mock shell reports. Long enough page text to matter. */
/**
 * The text runs `text-pages.pdf` really has on a page, with their rectangles.
 *
 * Dumped from `inspect::page_text_items` against the fixture itself, not
 * invented: bottom-left origin, PDF points, a Letter page. `FindingLayer` looks
 * the assistant's quoted wording up in these, so runs that are merely plausible
 * would place a finding somewhere the reader can see is wrong — and a
 * screenshot of that is worse than no screenshot.
 */
export const PAGE_RUNS = [
  { text: "# Section {page}", rect: { x: 72, y: 700, width: 100.06, height: 24 } },
  {
    text: "Lorem ipsum dolor sit amet, consetetur sadipscing elitr,",
    rect: { x: 72, y: 660, width: 293.44, height: 12 },
  },
  {
    text: "sed diam nonumy eirmod tempor invidunt ut labore on page {page}.",
    rect: { x: 72, y: 640, width: 330.16, height: 12 },
  },
];

/** The runs as one page of Markdown, the way the extractor reports them. */
export function pageText(page) {
  const [heading, ...body] = PAGE_RUNS.map((r) => r.text.replace("{page}", String(page)));
  return `${heading}\n\n${body.join(" ")}`;
}

export function sampleDocument(pageCount = FIXTURE_PAGE_COUNT) {
  return {
    page_count: pageCount,
    title: "Sample document",
    pages: Array.from({ length: pageCount }, (_, i) => ({
      page: i + 1,
      // `isRasterHeavyPage` treats a page under 48 characters as a scan and
      // shows the "Image-based PDF" hint. A short stub therefore produces a
      // banner that looks like a rendering bug and is the heuristic working
      // correctly on fake input — it cost one wrong finding already.
      // Word for word what `text-pages.pdf` actually renders, taken from the
      // extractor rather than approximated. It used to carry an extra clause
      // the fixture does not contain, which meant the mocked page text and the
      // page on screen disagreed — invisible until a feature started matching
      // one against the other.
      text: pageText(i + 1),
      needs_vision: false,
      has_table: false,
    })),
    // A real document has bookmarks, and without them the Outline tab is
    // disabled — so the sidebar's second tab could never be photographed.
    outline: Array.from({ length: pageCount }, (_, i) => ({
      title: `Section ${i + 1}`,
      page: i + 1,
      level: 1,
    })),
    links: [],
    figures: [],
  };
}

/**
 * The init script body, as a function Playwright serializes into the page.
 *
 * Takes its data as one argument because `addInitScript` passes exactly one.
 */
/**
 * A `models.json` with one OpenAI connection on a harness host and the
 * assistant role on `model` (docs/MODEL-CONFIG.md). The harness scripts Chat
 * Completions; against api.openai.com the app would take the Responses API.
 * Seed it with `files: { "models.json": harnessModels() }`.
 */
export function harnessModels(model = "gpt-4o") {
  return {
    models: {
      version: 1,
      connections: [{ id: "c_harness", kind: "openai", label: "OpenAI", baseURL: "https://harness.invalid/v1" }],
      roles: { assistant: { connection: "c_harness", model, reasoning: "auto", verbosity: "auto" }, vision: null, quick: null },
    },
  };
}

export function installTauriMock({ pdfB64, pdfUrl, pdfLength, doc, apiKey, settings, files: seedFiles, runs, runsByPage, identity }) {
  const store = new Map(Object.entries(settings ?? {}));
  // The other store files, seeded by name (20.0 split the app's one store into
  // settings.json, pagewise-v3-chats.json, marks.json, …). Values may be given
  // as objects; the app reads text.
  const files = new Map(
    Object.entries(seedFiles ?? {}).map(([name, value]) => [name, typeof value === "string" ? value : JSON.stringify(value)]),
  );
  // What Rust takes: `rules` of src-tauri/store-rules.json, written out as this function goes into the page as text.
  // store-rules.test.mjs holds it to that table's cases.
  const storeRules = {
    read: "^((finding-bodies|chats)/[0-9a-fA-F-]{8,64}\\.json|(?!\\.)[A-Za-z0-9._-]{1,64}\\.json|(marks|findings|pagewise-v3-chats|reader-context)\\.json\\.damaged)$",
    write: "^(?!.*\\.bak(\\.|$))((finding-bodies|chats)/[0-9a-fA-F-]{8,64}\\.json|(?!\\.)[A-Za-z0-9._-]{1,64}\\.json)$",
    remove: "^((finding-bodies|chats)/[0-9a-fA-F-]{8,64}\\.json|(index-cache|section-maps)\\.json\\.damaged)$",
    setAside: "^((preferences|models|drafts|recent|document-texts|index-cache|section-maps|marks|findings|pagewise-v3-chats|reader-context)|chats/[0-9a-fA-F-]{8,64})\\.json$",
    list: "^(finding-bodies|chats)$",
  };
  // What local OCR wrote, per document fingerprint (14.0). Exposed so a
  // harness can read back what would have reached the disk.
  const ocrCache = new Map();
  window.__HARNESS_OCR_CACHE__ = ocrCache;
  // Model requests in flight, by the app's id, for `model_request_cancel` (39.0).
  const modelRequests = new Map();

  // Tauri v2 routes unlisten through its own global, not through INTERNALS.
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };

  const bytes = (b64) => {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  };

  window.__TAURI_INTERNALS__ = {
    // Must exist before @tauri-apps/api/window is imported.
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
    transformCallback: (cb) => {
      const id = Math.floor(Math.random() * 1e9);
      window[`_tauriCb${id}`] = cb;
      return id;
    },
    unregisterCallback: (id) => {
      delete window[`_tauriCb${id}`];
    },
    convertFileSrc: (p) => `about:blank#${p}`,
    invoke: async (cmd, args) => {
      switch (cmd) {
        case "open_document_cmd":
          return doc;
        case "preflight_document_cmd":
          return {
            kind: "pdf",
            stamp: "harness-stamp",
            identity: identity ?? "",
          };
        case "document_kind_cmd":
          // 24.0: the shell decides PDF or image from the file's first bytes;
          // the harness only ever serves a PDF.
          return "pdf";
        case "page_text_items_cmd": {
          /*
           * Real text runs, so a located finding is exercised rather than
           * mocked away. `FindingLayer` looks the assistant's own wording up in
           * these; returning [] made every claim unlocatable, which is exactly
           * the state the feature exists to distinguish from a bad quote.
           */
          const page = args?.page ?? 1;
          if (page < 1 || page > (doc.page_count ?? 0)) return [];
          // A real document's own runs, page by page (the evaluation feeds
          // these from `eval/extract`), ahead of the fixture's shared ones.
          if (runsByPage) return runsByPage[page] ?? [];
          return (runs ?? []).map(({ text, rect }) => ({
            text: text.replace(/^#+\s*/, "").replace("{page}", String(page)),
            rect,
          }));
        }
        // Streamed through a channel since 39.0: a `{ len }` header, the bytes, then the length.
        case "read_file_bytes": {
          // A fixture too large for base64 (46.0) comes over HTTP, which is
          // closer to Tauri's raw IPC body than an array handed across.
          const data = pdfUrl ? new Uint8Array(await (await fetch(pdfUrl)).arrayBuffer()) : bytes(pdfB64);
          const channel = args?.onChunk;
          if (!channel?.onmessage) return Array.from(data);
          channel.onmessage({ len: data.length });
          channel.onmessage(data.buffer);
          return data.length;
        }
        // Ranges of the open PDF (46.0): pdf.js asks for what it parses.
        case "pdf_byte_length":
          return pdfUrl ? pdfLength : bytes(pdfB64).length;
        case "read_file_range": {
          const { start, end } = args ?? {};
          if (!pdfUrl) return bytes(pdfB64).slice(start, end).buffer;
          const res = await fetch(pdfUrl, { headers: { Range: `bytes=${start}-${end - 1}` } });
          return await res.arrayBuffer();
        }
        case "file_stamp_cmd":
          return "harness-stamp";
        case "extract_region_cmd":
          return { text: "", table: null, latex: null };
        // The key stays in Rust since 39.0: the webview learns only whether one is stored.
        case "has_api_key":
          return !!apiKey;
        case "set_api_key":
        case "delete_api_key":
          return null;
        // Model requests go through Rust since 39.0. The harness stands in with
        // a real `fetch` from the page, so Playwright's routes still answer it,
        // and adds the seeded key where Rust would add the stored one.
        case "model_request": {
          const { request, onEvent } = args ?? {};
          const controller = new AbortController();
          modelRequests.set(request.id, controller);
          const headers = new Headers(request.headers ?? []);
          headers.delete("authorization");
          const key = request.apiKey ?? apiKey;
          if (key) headers.set("authorization", `Bearer ${key}`);
          (async () => {
            try {
              const res = await fetch(request.url, {
                method: request.method,
                headers,
                body: request.body ?? undefined,
                signal: controller.signal,
              });
              onEvent.onmessage({ status: res.status, statusText: res.statusText, headers: [...res.headers.entries()] });
              if (res.body) {
                const reader = res.body.getReader();
                for (;;) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  onEvent.onmessage(value.slice().buffer);
                }
              }
              onEvent.onmessage({ end: true });
            } catch (err) {
              if (!controller.signal.aborted) onEvent.onmessage({ error: String(err?.message ?? err) });
            } finally {
              modelRequests.delete(request.id);
            }
          })();
          return null;
        }
        case "model_request_cancel":
          modelRequests.get(args?.id)?.abort();
          return null;
        case "file_identity_cmd":
          return identity ?? "";
        case "ocr_cache_read":
          return ocrCache.get(args?.identity) ?? null;
        case "ocr_cache_write":
          ocrCache.set(args?.identity, args?.json);
          return null;
        case "ocr_cache_stats":
          return [[...ocrCache.values()].reduce((n, j) => n + j.length, 0), ocrCache.size];
        case "ocr_cache_clear":
          ocrCache.clear();
          return null;
        // Local OCR runs in Rust since 31.0. The harness stands in for the
        // engine with one recognised line per page, at 300 dpi on a Letter
        // page, so everything the app does with a reading (layout, cache,
        // text layer, citations) still runs here.
        case "ocr_native_status":
          return { available: true, revision: "harness" };
        case "ocr_native_page": {
          const s = 72 / 300;
          return {
            page: args?.page ?? 1,
            width: 2550,
            height: 3300,
            toPdf: [s, 0, 0, -s, 0, 792],
            lines: [{ text: "Recognised by the harness engine", confidence: 0.97, quad: [[300, 450], [1800, 450], [1800, 510], [300, 510]] }],
            confidence: 0.97,
            ms: 5,
          };
        }
        case "watch_document_cmd":
        case "set_window_document":
        case "reveal_document_cmd":
        case "close_document_cmd":
          return null;
        default:
          break;
      }
      // The dialogs run in Rust since 21.0 and grant what they return; the
      // harness has no allowlist, so every path is granted.
      if (cmd === "pick_document" || cmd === "plugin:dialog|open") return window.__HARNESS_OPEN_PATH__ ?? null;
      if (cmd === "open_sample_document") return window.__HARNESS_OPEN_PATH__ ?? "/tmp/sample.pdf";
      if (cmd === "pick_save_path" || cmd === "plugin:dialog|save") return window.__HARNESS_SAVE_PATH__ ?? null;
      if (cmd === "path_granted") return true;
      if (cmd === "record_file_cmd") return "there";
      if (cmd === "encrypted_files_cmd") return args.files.map(() => false);
      if (cmd === "check_recent_paths") return (args?.paths ?? []).map(() => "granted");
      if (cmd === "take_pending_open_error") return null;
      // What an evidence export would write into the PDF (14.1), kept for the
      // harness to read back.
      if (cmd === "write_text_file") {
        window.__HARNESS_WRITES__ = [...(window.__HARNESS_WRITES__ ?? []), args];
        return null;
      }
      if (cmd === "export_annotated_pdf") {
        window.__HARNESS_EXPORTS__ = [...(window.__HARNESS_EXPORTS__ ?? []), args];
        return (args?.annotations ?? []).length;
      }
      // The app's own store files (20.0): one JSON object per file, read and
      // written whole, plus the side directory of kept answer bodies. The
      // harness seeds `settings` as the payload the app reads back.
      const takes = (rule, name) => {
        if (!new RegExp(storeRules[rule]).test(name ?? "")) throw "Invalid store file name";
      };
      const names = { store_read_cmd: ["read", args?.name], store_write_cmd: ["write", args?.name], store_list_cmd: ["list", args?.dir], store_set_aside_cmd: ["setAside", args?.name] }[cmd];
      if (names) takes(...names);
      if (cmd === "store_read_cmd") {
        if (args?.name === "settings.json") return JSON.stringify(Object.fromEntries(store));
        return files.get(args?.name) ?? null;
      }
      if (cmd === "store_write_cmd") {
        const name = args?.name;
        const contents = args?.contents ?? "";
        files.set(name, contents);
        if (name === "settings.json") {
          try {
            const parsed = JSON.parse(contents);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              store.clear();
              for (const [k, v] of Object.entries(parsed)) store.set(k, v);
            }
          } catch {
            // A torn write is the app's to report; the harness keeps the bytes.
          }
        }
        return null;
      }
      if (cmd === "store_list_cmd") {
        const dir = `${args?.dir}/`;
        return [...files.keys()].filter((k) => k.startsWith(dir));
      }
      if (cmd === "store_delete_cmd") {
        for (const n of args?.names ?? []) takes("remove", n);
        for (const n of args?.names ?? []) files.delete(n);
        return null;
      }
      if (cmd === "store_backup_cmd") return null;
      if (cmd === "store_set_aside_cmd") {
        files.set(`${args.name}.damaged`, files.get(args.name));
        files.delete(args.name);
        return null;
      }
      // [value, exists] — see the note at the top of this file.
      if (cmd?.startsWith("plugin:store|get")) {
        return [store.get(args?.key) ?? null, store.has(args?.key)];
      }
      if (cmd?.startsWith("plugin:store|set")) {
        store.set(args?.key, args?.value);
        return null;
      }
      if (cmd?.startsWith("plugin:store|keys")) return [...store.keys()];
      // Later than any release (39.0): at 0.0.0 the update check offered "PageWise X is
      // available" in every shot, a toast over the very UI the shots are of.
      if (cmd === "plugin:app|version") return "999.0.0-harness";
      if (cmd === "plugin:app|name") return "PageWise";
      // The system's right-click menus (47.0, `native-popup-menu.ts`): each menu and
      // item is a resource; a popup records what it would show, for a shot to read.
      if (cmd === "plugin:menu|new") {
        const rid = (window.__HARNESS_MENU_RID__ = (window.__HARNESS_MENU_RID__ ?? 0) + 1);
        const options = args?.options ?? {};
        window.__HARNESS_MENU_ITEMS__ ??= new Map();
        window.__HARNESS_MENU_ITEMS__.set(rid, options);
        return [rid, options.id ?? `menu-${rid}`];
      }
      if (cmd === "plugin:menu|popup") {
        const options = window.__HARNESS_MENU_ITEMS__?.get(args?.rid) ?? {};
        window.__HARNESS_LAST_POPUP__ = (options.items ?? []).map((item) => {
          const [rid] = Array.isArray(item) ? item : [];
          return window.__HARNESS_MENU_ITEMS__?.get(rid)?.text ?? null;
        });
        return null;
      }
      if (cmd === "plugin:resources|close") return null;
      return null;
    },
  };
}
