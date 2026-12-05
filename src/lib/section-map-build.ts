/**
 * Build a document's section map with the reader's own model (38.0).
 *
 * One call per section, three at a time, each reading only that section's
 * text (`section-map.ts`), with no reasoning asked for: a two-sentence summary
 * of text in front of the model needs none, and a thinking model would bill a
 * long book's worth of it. The run's abort stops the remaining calls; sections
 * already summarised are kept only when every one finished — a half map would
 * read as the whole document.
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
import { loadSectionMap, saveSectionMap, sectionMapFor } from "./section-map-store";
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
}

/** Concurrent section calls. */
const PARALLEL = 3;
/** One section's deadline. */
const SECTION_TIMEOUT_MS = 60_000;

/** The map for a document: memory, then the store, then built. */
export async function sectionMap(
  source: MapSource,
  model: () => Promise<MapModel>,
  signal?: AbortSignal,
  summarise: (m: MapModel, text: string, signal?: AbortSignal) => Promise<string> = summariseWith,
): Promise<{ sections: MappedSection[]; built: boolean }> {
  const held = sectionMapFor(source.path, source.identity, source.stamp ?? "") ?? (await loadSectionMap(source.path, source.identity, source.stamp));
  // A section that had no text when the map was made (a scan not yet read) is
  // summarised once its pages have been read; the rest of the map is kept.
  const todo = held
    ? held.flatMap((s, i) => (!s.summary && sectionText(source.pages, s).trim() ? [i] : []))
    : null;
  if (held && todo!.length === 0) return { sections: held, built: false };
  const plan: PlannedSection[] = held ?? planSections(source.headings, source.totalPages);
  if (plan.length === 0) return { sections: [], built: false };
  const indices = todo ?? plan.map((_, i) => i);
  const m = await model();
  const out: MappedSection[] = held ? [...held] : new Array(plan.length);
  // The first failure stops the others: a map missing a section is not kept, so
  // every call after it would be paid for and thrown away.
  const stop = new AbortController();
  const live = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    try {
      while (next < indices.length && !failure) {
        live.throwIfAborted();
        const i = indices[next++]!;
        out[i] = await summariseSection(m, source, plan[i]!, live, summarise);
      }
    } catch (error) {
      failure ??= { error };
      stop.abort();
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, indices.length) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
  await saveSectionMap(source.path, source.identity, source.stamp, out);
  return { sections: out, built: true };
}

async function summariseSection(
  m: MapModel,
  source: MapSource,
  section: PlannedSection,
  signal: AbortSignal | undefined,
  summarise: (m: MapModel, text: string, signal?: AbortSignal) => Promise<string>,
): Promise<MappedSection> {
  const text = sectionText(source.pages, section);
  // A section with no text (a scan nobody has read, a run of figures) is
  // listed with its pages and no summary rather than sent to be guessed at.
  if (!text.trim()) return { ...section, summary: "" };
  return { ...section, summary: cleanSummary(await summarise(m, text, signal)) };
}

async function summariseWith(m: MapModel, text: string, signal?: AbortSignal): Promise<string> {
  const { text: out, usage } = await generateText({
    model: m.model,
    providerOptions: m.providerOptions,
    system: SECTION_PROMPT,
    prompt: `<section>\n${text}\n</section>`,
    maxOutputTokens: 300,
    abortSignal: signal ? AbortSignal.any([signal, AbortSignal.timeout(SECTION_TIMEOUT_MS)]) : AbortSignal.timeout(SECTION_TIMEOUT_MS),
  });
  // Billed like any of the run's calls: counted in its usage, as vision reads are.
  addIndexUsage(usage);
  return out;
}
