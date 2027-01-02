import { generateText } from "ai";
import { quickCallOptions } from "../model/policy";
import { languageModel } from "../model/registry";
import { ensureRole } from "../model/roles";
import { uncitedComparisons } from "./answer-sentences";
import { claimBefore, coCitationsBefore } from "./answer-tables";
import { answerAsShown } from "./context-echo";
import { checkCitation, comparedText, evaluateClaimAgainstPassage, hardAgainst } from "./citation-check";
import { hardToTell } from "./claim-contrasts";
import { extractCitations } from "./citations";
import { docCache } from "./doc-cache";
import { getPageWiseMetadata, type PageWiseMessageMetadata, type PageWiseUIMessage } from "./message-metadata";
import { quantities, statedIn } from "./quantities";
import { clearedKey, noteReadings, readingKey, readingOf } from "./second-reading-store";
import { addIndexUsage } from "./usage-tracker";
import {
  COMPARE_PROMPT,
  COMPARE_TOKENS,
  compareRequest,
  parseCompared,
  parseSecondReading,
  SECOND_READING_PROMPT,
  secondReadingRequest,
  type Compared,
  needsSum,
  SUPPORT_PROMPT,
  WORK_PROMPT,
} from "./second-reading-prompt";

/** As many sentences, and as much source, as one call carries. */
const MAX_ITEMS = 12;
const MAX_CHARS = 12_000;
/** As many as are read of one answer (55.0), one call after another; those past it keep the rules' verdict. */
const MAX_READ = 40;
const MAX_PASSAGE = 1_600;
const TIMEOUT_MS = 90_000;
/** As many marked sentences to a call as are asked about again: on a processor alone each takes 12 s, one after another. */
const MAX_AGAIN = 6;
/** Calls at once to one model (62.0): twelve together is what a provider refuses, and a model on the reader's computer cannot do. */
const AT_ONCE = 3;
/** As long as an answer waits to hear whether a mark on its wording holds (57.0): the marks not heard of by then stay marks. */
const CONFIRM_MS = 30_000;

type Role = NonNullable<Awaited<ReturnType<typeof ensureRole>>>;

/** One short call to the quick model. A failure is not tried again: the verdicts there were stand. */
function quickCall(role: Role, signal: AbortSignal, timeout: number) {
  const call = quickCallOptions(role);
  return (system: string, prompt: string, room = 0) =>
    generateText({
      model: languageModel(role),
      providerOptions: call.providerOptions,
      ...(call.reasoning !== undefined ? { reasoning: call.reasoning } : {}),
      maxOutputTokens: call.maxOutputTokens + room,
      system,
      prompt,
      maxRetries: 0,
      abortSignal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });
}

/** `each` of every item, `AT_ONCE` at a time. */
async function fewAtOnce<T>(items: readonly T[], each: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) await each(item);
  }));
}

/** Sentences asked about while their answer was being written: the reading after it takes the verdict as it is. */
const askedAhead = new Set<string>();

/** What the quick model says of each, asked on its own. Nothing is said of one it gave no verdict on in time, or where there is no model. */
async function askedAlone(system: string, items: readonly Compared[], signal: AbortSignal | undefined, said: (item: Compared, wrong: boolean) => void): Promise<void> {
  try {
    if (items.length === 0) return;
    const within = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(CONFIRM_MS)]);
    const role = await ensureRole("quick", within);
    if (!role || within.aborted) return;
    const ask = quickCall(role, within, CONFIRM_MS);
    await fewAtOnce(items, async (item) => {
      if (within.aborted) return;
      const reply = await ask(system, compareRequest(item), COMPARE_TOKENS).catch(() => null);
      if (!reply) return;
      addIndexUsage(reply.usage);
      const verdict = parseCompared(reply.text);
      if (verdict !== null) said(item, verdict);
    });
  } catch {
    // Offline or stopped: nothing is said.
  }
}

/**
 * Whether the quick model, asked of each on its own, also finds that the claim contradicts its passage (57.0): what a
 * mark on wording needs before anything is corrected for it. No model, no verdict and no time left are all a no.
 */
export async function contradictionsConfirmed(items: readonly Compared[], signal?: AbortSignal): Promise<boolean[]> {
  const known = new Map(items.map((x) => [x, readingOf(x.claim, x.passage)]));
  await askedAlone(COMPARE_PROMPT, items.filter((x) => known.get(x) === undefined).slice(0, MAX_AGAIN), signal, (x, wrong) => {
    known.set(x, wrong);
    const key = readingKey(x.claim, x.passage);
    askedAhead.add(key);
    noteReadings({ [key]: wrong });
  });
  return items.map((x) => known.get(x) === true);
}

/** Whether each passage is evidence for its sentence (62.0); null where nobody said. */
export async function supported(items: readonly Compared[], signal?: AbortSignal): Promise<Array<boolean | null>> {
  const said = new Map<Compared, boolean>();
  await askedAlone(SUPPORT_PROMPT, items.slice(0, MAX_AGAIN), signal, (x, wrong) => void said.set(x, !wrong));
  return items.map((x) => said.get(x) ?? null);
}

/** The sentences of `texts` whose quotes were found, each with the passage it is compared with, a call's worth at a time. */
async function toCompare(path: string, totalPages: number, texts: readonly string[], whole: string): Promise<{ batches: Compared[][]; hard: Compared[]; total: number; known: Record<string, boolean> }> {
  /** Uncited comparisons, unless a page of the document states their figures: the passages cited are not all it says. */
  const uncited = (): Compared[] => {
    const found = uncitedComparisons(path, whole);
    if (found.length === 0) return [];
    const pages = docCache.getPages(path);
    return found.flatMap((x) => {
      const digits = x.claim.match(/\d+(?:[.,]\d+)*/g);
      if (!digits) return [];
      const near = quantities(pages.flatMap((p) => (digits.some((d) => p.text.includes(d)) ? [p.text] : [])).join("\n"), { implicit: true });
      return quantities(x.claim).some((q) => !statedIn(q, near)) ? [{ ...x, worked: true }] : [];
    });
  };
  const seen = new Set<string>();
  const items: Compared[] = [];
  const known: Record<string, boolean> = {};
  for (const text of texts) {
    const cites = extractCitations(text).filter((c) => c.quote);
    // All first: a sentence's passages include those of its other citations.
    const checks = await Promise.all(cites.map((c) => checkCitation(path, totalPages, c).catch(() => null)));
    cites.forEach((c, i) => {
      const claim = claimBefore(text, c.index);
      const passage = checks[i] && comparedText(checks[i]!, claim, path, coCitationsBefore(text, c.index));
      if (!passage) return;
      const hard = hardAgainst(checks[i]!, claim, c.quote, path, coCitationsBefore(text, c.index));
      const key = (hard ? clearedKey : readingKey)(claim, passage);
      if (seen.has(key)) return;
      seen.add(key);
      if (hard) {
        items.push({ claim, passage, hard });
        return;
      }
      const read = askedAhead.has(key) ? readingOf(claim, passage) : undefined;
      if (read !== undefined) {
        known[key] = read;
        return;
      }
      items.push({ claim, passage, worked: needsSum(claim, passage) && evaluateClaimAgainstPassage(claim, passage, c.quote).length === 0 });
    });
  }
  // Every quote is checked by now: they are read beside what the answer cites.
  for (const item of uncited()) {
    if (item.passage.length > MAX_PASSAGE) continue;
    seen.add(readingKey(item.claim, item.passage));
    items.push(item);
  }
  const fits = items.filter((x) => x.passage.length <= MAX_PASSAGE);
  return { batches: inCalls(fits.filter((x) => !x.hard)), hard: fits.filter((x) => x.hard).slice(0, MAX_AGAIN), total: seen.size, known };
}

/** The sentences as calls carry them, those the rules tell least of first (59.0): a long answer is not read to its end. Never in more calls than as they stand. */
function inCalls(items: readonly Compared[]): Compared[][] {
  const pack = (list: readonly Compared[]) => {
    const batches: Compared[][] = [];
    let chars = 0;
    for (const item of list.slice(0, MAX_READ)) {
      if (batches.length === 0 || batches.at(-1)!.length >= MAX_ITEMS || chars + item.passage.length > MAX_CHARS) {
        batches.push([]);
        chars = 0;
      }
      batches.at(-1)!.push(item);
      chars += item.passage.length;
    }
    return batches;
  };
  const asWritten = pack(items);
  const ordered = pack(items.map((item) => ({ item, n: hardToTell(item.claim, item.passage) })).sort((a, b) => b.n - a.n).map((x) => x.item));
  return ordered.length <= asWritten.length ? ordered : asWritten;
}

export interface AfterAnswer {
  messages: readonly PageWiseUIMessage[];
  /** The answer that has just finished, when there is one. */
  finished: string | null;
  path: string;
  totalPages: number;
  signal: AbortSignal;
  save: (messageId: string, kept: Partial<PageWiseMessageMetadata>) => void;
}

/** Puts back what earlier answers were told, and reads the one that just finished. Never fails: the rules' verdicts stand. */
export async function readAnswersAgain({ messages, finished, path, totalPages, signal, save }: AfterAnswer): Promise<void> {
  noteReadings(Object.assign({}, ...messages.map((m) => getPageWiseMetadata(m)?.secondReading ?? {})) as Record<string, boolean>);
  const answer = finished ? messages.find((m) => m.id === finished) : undefined;
  if (!answer || !path) return;
  try {
    const texts = answer.parts.flatMap((p) => (p.type === "text" && p.text.includes("〔") ? [answerAsShown(p.text)] : []));
    // As the footer reads the answer: whole, so that both compare the same words.
    const whole = answerAsShown(answer.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n")).trim();
    const { batches, hard, total, known } = await toCompare(path, totalPages, texts, whole);
    if (signal.aborted) return;
    const left = (said: Record<string, boolean>) => total - Object.keys(said).length;
    if (Object.keys(known).length > 0) save(answer.id, { secondReading: known, secondReadingLeft: left(known) });
    if (batches.length + hard.length === 0) return;
    const role = await ensureRole("quick", signal);
    if (!role || signal.aborted) return;
    const call = quickCall(role, signal, TIMEOUT_MS);
    let [read, wrote] = [0, 0];
    const ask = async (system: string, prompt: string, room = 0) => {
      const { text, usage } = await call(system, prompt, room);
      read += usage?.inputTokens ?? 0;
      wrote += usage?.outputTokens ?? 0;
      return text;
    };
    // As many as ever in all, though those marked now stand together in the first calls (59.0).
    let again = MAX_AGAIN * batches.length;
    const readBatch = async (items: Compared[]): Promise<Record<string, boolean>> => {
      const wrong = parseSecondReading(await ask(SECOND_READING_PROMPT, secondReadingRequest(items)), items.length);
      if (signal.aborted) return {};
      // What it would mark, it is asked about again, to say what each side states before it judges (51.0). Before anything is marked: a mark that comes and goes is worse than a late one.
      const marked = items.flatMap((_, i) => (wrong[i] ? [i] : []));
      // One sentence to a call: six together is what makes a small model mark a right one.
      const asked = marked.slice(0, again);
      again -= asked.length;
      await fewAtOnce(asked, async (i) => {
        const said = await ask(COMPARE_PROMPT, compareRequest(items[i]!), COMPARE_TOKENS).catch(() => "");
        if (parseCompared(said) === false) wrong[i] = false;
        else if (items[i]!.worked && parseCompared(said)) {
          const worked = await ask(WORK_PROMPT, compareRequest(items[i]!), COMPARE_TOKENS).catch(() => "");
          if (parseCompared(worked) === false) wrong[i] = false;
        }
      });
      const said: Record<string, boolean> = {};
      wrong.forEach((w, i) => {
        if (w !== null) said[readingKey(items[i]!.claim, items[i]!.passage)] = w;
      });
      return said;
    };
    // What the page itself is against stays marked unless the model, asked of it alone and then to work it out, finds it
    // right both times (62.0). No answer is no such thing, and is not kept as one.
    const readHard = async (items: Compared[]): Promise<Record<string, boolean>> => {
      const said: Record<string, boolean> = {};
      await fewAtOnce(items, async (x) => {
        let wrong: boolean | null = false;
        for (const prompt of [COMPARE_PROMPT, WORK_PROMPT]) {
          if (wrong === false) wrong = signal.aborted ? null : parseCompared(await ask(prompt, compareRequest(x), COMPARE_TOKENS).catch(() => ""));
        }
        if (wrong !== null) said[clearedKey(x.claim, x.passage)] = wrong;
      });
      return said;
    };
    // One call at a time: a model on the reader's own computer answers one at a time anyway. What each says is
    // kept as it comes, so a call that fails, or a new question, takes only its own sentences with it.
    const spent = getPageWiseMetadata(answer);
    let said = known;
    for (const items of [...(hard.length > 0 ? [hard] : []), ...batches]) {
      const verdicts = await (items === hard ? readHard(items) : readBatch(items)).catch(() => null);
      if (signal.aborted) return;
      if (!verdicts || Object.keys(verdicts).length === 0) continue;
      said = { ...said, ...verdicts };
      noteReadings(verdicts);
      // One of the answer's side calls: in the totals, and in what is taken off them to show the answer's own.
      save(answer.id, {
        secondReading: said,
        secondReadingLeft: left(said),
        ...(spent?.inputTokens !== undefined ? { inputTokens: spent.inputTokens + read } : {}),
        ...(spent?.outputTokens !== undefined ? { outputTokens: spent.outputTokens + wrote } : {}),
        ...(spent?.totalTokens !== undefined ? { totalTokens: spent.totalTokens + read + wrote } : {}),
        indexInputTokens: (spent?.indexInputTokens ?? 0) + read,
        indexOutputTokens: (spent?.indexOutputTokens ?? 0) + wrote,
      });
    }
  } catch {
    // Offline, stopped, or refused: nothing the reader asked for has failed.
  }
}
