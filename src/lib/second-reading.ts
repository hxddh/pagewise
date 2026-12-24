import { generateText } from "ai";
import { quickCallOptions } from "../model/policy";
import { languageModel } from "../model/registry";
import { ensureRole } from "../model/roles";
import { claimBefore, coCitationsBefore } from "./answer-tables";
import { answerAsShown } from "./context-echo";
import { checkCitation, comparedText } from "./citation-check";
import { extractCitations } from "./citations";
import { getPageWiseMetadata, type PageWiseMessageMetadata, type PageWiseUIMessage } from "./message-metadata";
import { noteReadings, readingKey } from "./second-reading-store";
import { parseSecondReading, SECOND_READING_PROMPT, secondReadingRequest, type Compared } from "./second-reading-prompt";

/** As many sentences, and as much source, as one call carries; the rest keep the rules' verdict. */
const MAX_ITEMS = 12;
const MAX_PASSAGE = 1_600;
const MAX_CHARS = 12_000;
const TIMEOUT_MS = 90_000;

/** The sentences of `texts` whose quotes were found, each with the passage it is compared with. */
async function toCompare(path: string, totalPages: number, texts: readonly string[]): Promise<Compared[]> {
  const out = new Map<string, Compared>();
  let chars = 0;
  for (const text of texts) {
    const cites = extractCitations(text).filter((c) => c.quote);
    // All first: a sentence's passages include those of its other citations.
    const checks = await Promise.all(cites.map((c) => checkCitation(path, totalPages, c).catch(() => null)));
    cites.forEach((c, i) => {
      const claim = claimBefore(text, c.index);
      const passage = checks[i] && comparedText(checks[i]!, claim, path, coCitationsBefore(text, c.index));
      if (!passage || passage.length > MAX_PASSAGE || out.size >= MAX_ITEMS || chars + passage.length > MAX_CHARS) return;
      const key = readingKey(claim, passage);
      if (out.has(key)) return;
      out.set(key, { claim, passage });
      chars += passage.length;
    });
  }
  return [...out.values()];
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
    const items = await toCompare(path, totalPages, texts);
    if (items.length === 0 || signal.aborted) return;
    const role = await ensureRole("quick", signal);
    if (!role || signal.aborted) return;
    const call = quickCallOptions(role);
    const { text, usage } = await generateText({
      model: languageModel(role),
      providerOptions: call.providerOptions,
      ...(call.reasoning !== undefined ? { reasoning: call.reasoning } : {}),
      maxOutputTokens: call.maxOutputTokens,
      system: SECOND_READING_PROMPT,
      prompt: secondReadingRequest(items),
      // One call per answer: a failure leaves the rules' verdicts, and is not tried again.
      maxRetries: 0,
      abortSignal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
    if (signal.aborted) return;
    const said: Record<string, boolean> = {};
    parseSecondReading(text, items.length).forEach((wrong, i) => {
      if (wrong !== null) said[readingKey(items[i]!.claim, items[i]!.passage)] = wrong;
    });
    noteReadings(said);
    // One of the answer's side calls: in the totals, and in what is taken off them to show the answer's own.
    const spent = getPageWiseMetadata(answer);
    const [read, wrote] = [usage?.inputTokens ?? 0, usage?.outputTokens ?? 0];
    save(answer.id, {
      secondReading: said,
      ...(spent?.inputTokens !== undefined ? { inputTokens: spent.inputTokens + read } : {}),
      ...(spent?.outputTokens !== undefined ? { outputTokens: spent.outputTokens + wrote } : {}),
      ...(spent?.totalTokens !== undefined ? { totalTokens: spent.totalTokens + read + wrote } : {}),
      indexInputTokens: (spent?.indexInputTokens ?? 0) + read,
      indexOutputTokens: (spent?.indexOutputTokens ?? 0) + wrote,
    });
  } catch {
    // Offline, stopped, or refused: nothing the reader asked for has failed.
  }
}
