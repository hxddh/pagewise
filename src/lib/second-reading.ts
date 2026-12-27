import { generateText } from "ai";
import { quickCallOptions } from "../model/policy";
import { languageModel } from "../model/registry";
import { ensureRole } from "../model/roles";
import { claimBefore, coCitationsBefore } from "./answer-tables";
import { answerAsShown } from "./context-echo";
import { checkCitation, comparedText, evaluateClaimAgainstPassage } from "./citation-check";
import { extractCitations } from "./citations";
import { getPageWiseMetadata, type PageWiseMessageMetadata, type PageWiseUIMessage } from "./message-metadata";
import { noteReadings, readingKey } from "./second-reading-store";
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
  WORK_PROMPT,
} from "./second-reading-prompt";

/** As many sentences, and as much source, as one call carries. */
const MAX_ITEMS = 12;
const MAX_CHARS = 12_000;
/** As many as are read of one answer (55.0), one call after another; those past it keep the rules' verdict. */
const MAX_READ = 40;
const MAX_PASSAGE = 1_600;
const TIMEOUT_MS = 90_000;
/** As many of a call's marked sentences as are asked about again: on a processor alone each takes 12 s, one after another. */
const MAX_AGAIN = 6;

/** The sentences of `texts` whose quotes were found, each with the passage it is compared with, a call's worth at a time. */
async function toCompare(path: string, totalPages: number, texts: readonly string[]): Promise<{ batches: Compared[][]; total: number }> {
  const seen = new Set<string>();
  const batches: Compared[][] = [];
  let taken = 0;
  let chars = 0;
  for (const text of texts) {
    const cites = extractCitations(text).filter((c) => c.quote);
    // All first: a sentence's passages include those of its other citations.
    const checks = await Promise.all(cites.map((c) => checkCitation(path, totalPages, c).catch(() => null)));
    cites.forEach((c, i) => {
      const claim = claimBefore(text, c.index);
      const passage = checks[i] && comparedText(checks[i]!, claim, path, coCitationsBefore(text, c.index));
      if (!passage) return;
      const key = readingKey(claim, passage);
      if (seen.has(key)) return;
      seen.add(key);
      if (passage.length > MAX_PASSAGE || taken >= MAX_READ) return;
      if (batches.length === 0 || batches.at(-1)!.length >= MAX_ITEMS || chars + passage.length > MAX_CHARS) {
        batches.push([]);
        chars = 0;
      }
      batches.at(-1)!.push({ claim, passage, worked: needsSum(claim, passage) && evaluateClaimAgainstPassage(claim, passage, c.quote).length === 0 });
      taken += 1;
      chars += passage.length;
    });
  }
  return { batches, total: seen.size };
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
    const { batches, total } = await toCompare(path, totalPages, texts);
    if (batches.length === 0 || signal.aborted) return;
    const role = await ensureRole("quick", signal);
    if (!role || signal.aborted) return;
    const call = quickCallOptions(role);
    let [read, wrote] = [0, 0];
    const ask = async (system: string, prompt: string, room = 0) => {
      const { text, usage } = await generateText({
        model: languageModel(role),
        providerOptions: call.providerOptions,
        ...(call.reasoning !== undefined ? { reasoning: call.reasoning } : {}),
        maxOutputTokens: call.maxOutputTokens + room,
        system,
        prompt,
        // A failure is not tried again: the verdicts there were stand.
        maxRetries: 0,
        abortSignal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      read += usage?.inputTokens ?? 0;
      wrote += usage?.outputTokens ?? 0;
      return text;
    };
    const readBatch = async (items: Compared[]): Promise<Record<string, boolean>> => {
      const wrong = parseSecondReading(await ask(SECOND_READING_PROMPT, secondReadingRequest(items)), items.length);
      if (signal.aborted) return {};
      // What it would mark, it is asked about again, to say what each side states before it judges (51.0). Before anything is marked: a mark that comes and goes is worse than a late one.
      const marked = items.flatMap((_, i) => (wrong[i] ? [i] : []));
      // One sentence to a call: six together is what makes a small model mark a right one.
      await Promise.all(marked.slice(0, MAX_AGAIN).map(async (i) => {
        const said = await ask(COMPARE_PROMPT, compareRequest(items[i]!), COMPARE_TOKENS).catch(() => "");
        if (parseCompared(said) === false) wrong[i] = false;
        else if (items[i]!.worked && parseCompared(said)) {
          const worked = await ask(WORK_PROMPT, compareRequest(items[i]!), COMPARE_TOKENS).catch(() => "");
          if (parseCompared(worked) === false) wrong[i] = false;
        }
      }));
      const said: Record<string, boolean> = {};
      wrong.forEach((w, i) => {
        if (w !== null) said[readingKey(items[i]!.claim, items[i]!.passage)] = w;
      });
      return said;
    };
    // One call at a time: a model on the reader's own computer answers one at a time anyway. What each says is
    // kept as it comes, so a call that fails, or a new question, takes only its own sentences with it.
    const spent = getPageWiseMetadata(answer);
    let said: Record<string, boolean> = {};
    for (const items of batches) {
      const verdicts = await readBatch(items).catch(() => null);
      if (signal.aborted) return;
      if (!verdicts) continue;
      said = { ...said, ...verdicts };
      noteReadings(verdicts);
      // One of the answer's side calls: in the totals, and in what is taken off them to show the answer's own.
      save(answer.id, {
        secondReading: said,
        secondReadingLeft: total - Object.keys(said).length,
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
