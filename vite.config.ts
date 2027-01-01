import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error a script, without types
import { withPlaces, withPlainProfiles } from "./scripts/pdf-worker.mjs";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async () => ({
  // React Compiler (1.0) through the Rust transform, which is the path
  // @vitejs/plugin-react 6 documents for Vite 8 / Rolldown. It memoizes what
  // the codebase used to do by hand: the comparison functions on PageSlot,
  // MessageContent and the memo boundaries that three refs existed to work
  // around. 18.0 deleted those by hand first, so the compiler has less to
  // correct — what it adds is the next component that would have needed one.
  //
  // `reportDiagnostics` (42.x): a component the compiler bails out of used to
  // fall back to plain React without a word — a stray rule suppression or a
  // latest-value ref written during render silently cost PageSlot, PageScroller
  // and usePdfViewer their memoization. Recoverable diagnostics now surface as
  // build warnings, so the next one is seen when it is written, not in an audit.
  plugins: [
    {
      // Temml's fallback for its warnings is a reference to `console.error`, which `dropConsole` (calls only) leaves (50.0).
      name: "quiet-temml",
      transform: (code: string, id: string) => (id.includes("/temml/") ? code.replace("|| console.error;", "|| (() => {});") : null),
    },
    {
      // Colour scans drawn as fast as plain ones (55.0), and the letters' places (60.0). The build only: `vite dev` serves pdf.js as it is.
      name: "pdf-worker",
      generateBundle(_options: unknown, bundle: Record<string, { type: string; source?: string | Uint8Array }>) {
        const workers = Object.entries(bundle).filter(([name]) => /pdf\.worker/.test(name));
        if (workers.length !== 1) throw new Error(`expected one pdf.js worker in the bundle, found ${workers.length}`);
        const worker = workers[0]![1];
        worker.source = withPlaces(withPlainProfiles(typeof worker.source === "string" ? worker.source : new TextDecoder().decode(worker.source)));
      },
    },
    react({ compiler: { reportDiagnostics: true } })],

  build: {
    // The floor is the oldest engine any shipped bundle can run in, and it is
    // not macOS's (42.x re-derivation):
    //   - macOS: WKWebView, `minimumSystemVersion` 14.0 → Safari 17.
    //   - Windows: WebView2, evergreen Chromium — always current.
    //   - Linux: WebKitGTK through `libwebkit2gtk-4.1`, built on Ubuntu 22.04
    //     (docs/RELEASE.md) whose release shipped WebKitGTK 2.36 — WebKit of
    //     Safari 15.4's vintage. Ubuntu does backport WebKitGTK, but the .deb
    //     declares no minimum, so an un-updated 22.04 is a real install.
    // So `safari15.4`, not `safari16.4`/`es2022`: class static blocks (ES2022)
    // and OffscreenCanvas 2D both arrived with Safari 16.4 / WebKitGTK 2.40, and
    // emitting a static block white-screens a 2.36 webview. OffscreenCanvas is
    // feature-detected by pdf.js at run time (worker rendering, src/lib/pdf.ts)
    // and needs nothing from the syntax target. Never target Chrome here: an
    // older Chromium target emits syntax WebKit can't parse.
    target: "safari15.4",
    // Keep heavy deferred feature chunks out of `index.html`'s cold-boot
    // `<link rel="modulepreload">` list (27.0–28.0).
    modulePreload: {
      resolveDependencies(_filename: string, deps: string[]) {
        return deps.filter(
          (d: string) => !/(?:^|\/)(?:ai-sdk|ai-openai|zod|pdfjs|markdown)-/.test(d),
        );
      },
    },
    // `rolldownOptions`: Vite 8's bundler is Rolldown. Use native `codeSplitting.groups`
    // with explicit priorities and `includeDependenciesRecursively: false` (28.0):
    // `manualChunks` defaults to `includeDependenciesRecursively: true` at equal
    // priority 0, which caused `markdown` to swallow `react`/`jsx-runtime` and
    // forced cold boot to execute 1.34 MB of deferred chunks before WelcomeView.
    rolldownOptions: {
      output: {
        minify: { compress: { dropConsole: true, dropDebugger: true } },
        codeSplitting: {
          groups: [
            {
              name: "vendor",
              // The transform's class-field helpers come in as virtual modules
              // ("\0@oxc-project+runtime@…/helpers/…"), with no node_modules path:
              // without the second pattern they landed in whichever chunk used them
              // first — pdfjs — and every first-party class then imported pdf.js at
              // boot (44.x; check-bundle.mjs could not see it until then).
              test: /node_modules[\\/](react|react-dom|react-is|scheduler|tslib|use-sync-external-store|@oxc-project)[\\/]|@oxc-project\+runtime@/,
              priority: 100,
            },
            {
              name: "preload-helper",
              // Vite's `__vitePreload` (the `\0vite/preload-helper` virtual module). Vite
              // 8.4.4 began placing it in whichever chunk used it first — `ai-sdk` — and
              // every dynamic import at boot then imported the AI SDK statically (47.0).
              test: /vite[\\/]preload-helper/,
              priority: 90,
            },
            {
              name: "pdfjs",
              // Not the `?url` asset modules (worker / renderer URLs): they are two
              // strings pdf-loader needs eagerly, and inside this group they made the
              // boot-path pdf chunk statically import all of pdf.js.
              test: /node_modules[\\/]pdfjs-dist[\\/](?!.*\?url$)/,
              priority: 70,
            },
            {
              name: "zod",
              test: /node_modules[\\/]zod[\\/]/,
              priority: 60,
            },
            {
              name: "ai-openai",
              test: /node_modules[\\/]@ai-sdk[\\/]openai[\\/]/,
              priority: 55,
            },
            {
              name: "ai-sdk",
              // `@vercel/oidc` comes with `ai` (its gateway); on its own it was a chunk
              // named `index-browser`, which reads as a boot entry (47.0).
              test: /node_modules[\\/](ai|@ai-sdk[\\/](react|provider|provider-utils)|@vercel[\\/]oidc)[\\/]/,
              priority: 50,
            },
            {
              name: "markdown",
              test: /node_modules[\\/](react-markdown|remark-gfm)[\\/]/,
              priority: 40,
            },
          ],
        },
      },
    },
  },

  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
