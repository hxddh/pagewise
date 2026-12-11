/**
 * Build a document's section map with the reader's own model (38.0).
 *
 * One call per section, three at a time, each reading only that section's
 * text (`section-map.ts`), with no reasoning asked for: a two-sentence summary
 * of text in front of the model needs none, and a thinking model would bill a
 * long book's worth of it. The run's abort stops the remaining calls; what was
 * summarised is kept, and the tool tells the model which sections are missing.
 */
import { generateText, type LanguageModel } from "ai";
import {
  cleanSummary,
  planSections,
  sectionText,
  SECTION_PROMPT,
  type MappedSection,
  type PlannedSection,
} from "../document/section-map";
import { loadSectionMap, onSectionMapsCleared, saveSectionMap, sectionMapFor } from "./section-map-store";
import { addIndexUsage } from "./usage-tracker";

export interface MapSource {
  path: string;
  identity?: string;
  stamp?: string;
  totalPages: number;
  pages: ReadonlyArray<{ page: number; text: string }>;
  headings: ReadonlyArray<{ title: string; page: number; level: number }>;
}

export interface MapModel {
  model: LanguageModel;
  providerOptions?: Parameters<typeof generateText>[0]["providerOptions"];
  /** The least thinking the model takes; a reasoning model otherwise spends the output cap on it. */
  reasoning?: Parameters<typeof generateText>[0]["reasoning"];
  /** The quick role's output limit (policy.ts); 300, or 1,200 with reasoning, when unset. */
  maxOutputTokens?: number;
}

/** Concurrent section calls. */
const PARALLEL = 3;
/** One section's deadline. */
const SECTION_TIMEOUT_MS = 60_000;
/**
 * How long one `outline` call spends building (39.0): under the run's tool
 * deadline (`agent-timeouts.ts`, 75 s), so a long book's map is built across a
 * few calls — each keeping what it finished — instead of being cut off whole.
 */
export const BUILD_BUDGET_MS = 55_000;

/** Sections summarised this session, so an empty reply is not asked for again and again. */
const attempted = new Set<string>();
onSectionMapsCleared(() => attempted.clear());
const attemptKey = (source: MapSource, s: PlannedSection) => `${source.identity || source.path}#${s.from}-${s.to}`;

/** Sections of a kept map still to summarise: no summary yet, text now, not tried this session. */
export function mapTodo(source: MapSource, held: readonly MappedSection[]): number[] {
  return held.flatMap((s, i) => (!s.summary && !attempted.has(attemptKey(source, s)) && sectionText(source.pages, s).trim() ? [i] : []));
}

export interface MapResult {
  sections: MappedSection[];
  /** Whether any section was summarised by this call. */
  built: boolean;
  /** Summary calls made by this call. */
  calls: number;
  /** Sections with text still unsummarised (a failure or the time budget); the next call carries on. */
  missing: number;
  /** Why they are missing, when a call failed. */
  error?: string;
}

/**
 * The map for a document: memory, then the store, then built. What a call
 * finishes is kept even when another section fails or time runs out (39.0:
 * one 429 used to throw away every summary already paid for); the sections
 * left are summarised by the next call, and the tool says how many remain.
 */
export async function sectionMap(
  source: MapSource,
  model: () => Promise<MapModel>,
  signal?: AbortSignal,
  summarise: (m: MapModel, text: string, signal?: AbortSignal) => Promise<string> = summariseWith,
  budgetMs = BUILD_BUDGET_MS,
  /** Called as each section is finished (summarised, empty or skipped), for the tool's progress. */
  onProgress?: (done: number, total: number) => void,
): Promise<MapResult> {
  const held = sectionMapFor(source.path, source.identity, source.stamp ?? "") ?? (await loadSectionMap(source.path, source.identity, source.stamp));
  const todo = held ? mapTodo(source, held) : null;
  if (held && todo!.length === 0) return { sections: held, built: false, calls: 0, missing: 0 };
  const plan: PlannedSection[] = held ?? planSections(source.headings, source.totalPages);
  if (plan.length === 0) return { sections: [], built: false, calls: 0, missing: 0 };
  const indices = todo ?? plan.map((_, i) => i);
  const m = await model();
  const out: MappedSection[] = held ? [...held] : plan.map((s) => ({ ...s, summary: "" }));
  // The first failure, or the time budget, stops the others: calls after it would
  // likely fail too. The reader's Stop does as well, through `signal`.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new DOMException("The map's time budget ran out", "TimeoutError")), budgetMs);
  const live = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  let next = 0;
  let calls = 0;
  let done = 0;
  let failure: { error: unknown } | null = null;
  let finished = 0;
  const progress = () => {
    finished += 1;
    try {
      onProgress?.(finished, indices.length);
    } catch {
      /* progress is advisory */
    }
  };
  onProgress?.(0, indices.length);
  const worker = async () => {
    try {
      while (next < indices.length && !failure) {
        live.throwIfAborted();
        const i = indices[next++]!;
        const section = plan[i]!;
        const text = sectionText(source.pages, section);
        // A section with no text (a scan nobody has read, a run of figures) is
        // listed with its pages and no summary rather than sent to be guessed at.
        if (!text.trim()) {
          progress();
          continue;
        }
        calls += 1;
        const summary = cleanSummary(await summarise(m, text, live));
        attempted.add(attemptKey(source, section));
        progress();
        if (!summary) continue;
        out[i] = { ...section, summary };
        done += 1;
      }
    } catch (error) {
      failure ??= { error: stop.signal.aborted && !signal?.aborted ? (stop.signal.reason ?? error) : error };
      stop.abort();
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL, indices.length) }, worker));
  } finally {
    clearTimeout(timer);
  }
  // Paid for, so kept — even when the reader stopped the run. Never persist an
  // all-empty map when the very first section failed before any succeeded (40.0).
  if (done > 0) await saveSectionMap(source.path, source.identity, source.stamp, out);
  signal?.throwIfAborted();
  const missing = mapTodo(source, out).length;
  const error = failure ? describe((failure as { error: unknown }).error) : undefined;
  return { sections: out, built: done > 0, calls, missing, ...(error ? { error } : {}) };
}

function describe(e: unknown): string {
  if (e && typeof e === "object" && (e as { name?: unknown }).name === "TimeoutError") return "time ran out";
  return (e instanceof Error ? e.message : String(e)).slice(0, 200);
}

/** Forget which sections were tried this session (called on Clear cache and tests). */
export function clearMapAttempts(): void {
  attempted.clear();
}

export const __resetMapAttemptsForTests = clearMapAttempts;

async function summariseWith(m: MapModel, text: string, signal?: AbortSignal): Promise<string> {
  const { text: out, usage } = await generateText({
    model: m.model,
    providerOptions: m.providerOptions,
    ...(m.reasoning ? { reasoning: m.reasoning } : {}),
    system: SECTION_PROMPT,
    prompt: `<section>\n${text}\n</section>`,
    // Room for a reasoning model's least thinking as well as two sentences.
    maxOutputTokens: m.maxOutputTokens ?? (m.reasoning ? 1_200 : 300),
    abortSignal: signal ? AbortSignal.any([signal, AbortSignal.timeout(SECTION_TIMEOUT_MS)]) : AbortSignal.timeout(SECTION_TIMEOUT_MS),
  });
  // Billed like any of the run's calls: counted in its usage, as vision reads are.
  addIndexUsage(usage);
  return out;
}
