import { globSync, readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Named, not the default glob: with none, any `*.test.ts` left at the
// repository root (an audit's scratch measurement, say) joined `npm test`.
// The evaluation suite has its own config (`eval/vitest.config.ts`).
const TEST_GLOBS = ["src/**/*.test.{ts,tsx}", "eval/lib/**/*.test.ts", "scripts/**/*.test.mjs"];

/**
 * Which of three projects a test file runs in, read from the file itself.
 *
 *   jsdom   — the file says `// @vitest-environment jsdom`. Component and
 *             hook tests; a DOM per file, isolated as before.
 *   node    — no DOM, but the file swaps modules or globals (`vi.mock`,
 *             `vi.doMock`, `vi.stubGlobal`, `vi.spyOn`, fake timers,
 *             `vi.resetModules`). Those need a fresh module graph per file, or
 *             one file's mock leaks into the next, so they stay isolated.
 *   shared  — everything else: plain functions over plain data. These share
 *             one module graph per worker (`isolate: false`), which skips
 *             re-importing the app's library modules for every file — most of
 *             what the suite used to spend before its first assertion.
 *
 * The comment is still the opt-in to a DOM, so a new component test needs
 * nothing here; a new pure test lands in `shared` on its own. If a shared file
 * ever starts to depend on fresh module state (a module-level cache it assumes
 * is empty), the fix is a reset hook in that module, or an `// @isolate`
 * comment in the file, which moves it to `node`.
 */
const MOCKS = /vi\.(?:mock|doMock|stubGlobal|stubEnv|resetModules|useFakeTimers|spyOn)\(/;
const JSDOM = /@vitest-environment\s+jsdom/;
/** A file that relies on fresh module state without mocking says so: `// @isolate`. */
const ISOLATE = /\/\/\s*@isolate\b/;

const buckets = { jsdom: [] as string[], node: [] as string[], shared: [] as string[] };
// `globSync` answers in the platform's separator; Vitest's `include` is a glob
// and wants forward slashes, or on Windows every project matches nothing.
for (const file of TEST_GLOBS.flatMap((glob) => globSync(glob)).map((f) => f.replaceAll("\\", "/"))) {
  const source = readFileSync(file, "utf8");
  if (JSDOM.test(source)) buckets.jsdom.push(file);
  else if (MOCKS.test(source) || ISOLATE.test(source)) buckets.node.push(file);
  else buckets.shared.push(file);
}

/** An empty project would fall back to its default glob; never let it. */
const only = (files: string[]) => (files.length > 0 ? files : ["__no_tests__"]);

export default defineConfig({
  test: {
    setupFiles: ["./src/test-setup-catalogs.ts"],
    // A file filter on the command line (`vitest run src/lib/x.test.ts`)
    // still works: each project intersects it with its own list.
    projects: [
      {
        extends: true,
        test: { name: "jsdom", environment: "jsdom", include: only(buckets.jsdom) },
      },
      {
        extends: true,
        test: { name: "node", environment: "node", include: only(buckets.node) },
      },
      {
        extends: true,
        test: {
          name: "shared",
          environment: "node",
          include: only(buckets.shared),
          isolate: false,
        },
      },
    ],
  },
});
