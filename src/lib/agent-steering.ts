import type { Experimental_Steering as Steering, Experimental_SteeringOutcome as SteeringOutcome } from "ai";

/**
 * Talking to a run while it works (v33).
 *
 * The AI SDK carries the reader's words into the loop itself: a note sent
 * mid-run is added at the next step boundary as a user message, a run whose
 * answer was already finished goes on for another step to take it, the
 * transcript records it as a `steering-message` part where it was received,
 * and every note resolves as delivered or not. Until v33 the app did all of
 * that by hand — a module queue, run generations, a per-run cap, a wrapper
 * text telling the model what an interruption is, and two paths reclaiming
 * notes a run finished before. Here the one job left is the app's own: a note
 * the run did not take goes back to the reader, never lost.
 */
let current: Steering | null = null;
/** Steps granted to the open run for a correction the app queued (run-citation-check.ts). */
let granted = 0;
const reclaimListeners = new Set<(text: string) => void>();
/**
 * The notes this run was given — the reader's words and the app's own (the
 * citation check). They reach the provider as plain user messages, so a shim
 * that has to find where the reader's turn began (DeepSeek's reasoning replay,
 * llm.ts) asks here which user messages are notes rather than the question (v35).
 */
const runNotes = new Set<string>();

/** What the reader said that the run has not taken yet (58.0): shown at once, and the running step ends for it. */
let waiting: readonly string[] = [];
const waitingListeners = new Set<() => void>();

function setWaiting(next: readonly string[]): void {
  waiting = next;
  for (const fn of waitingListeners) fn();
}

/** What the reader said that the open run has taken, in order (58.0). */
let heard: readonly string[] = [];
export function heardSteers(): readonly string[] {
  return heard;
}

export function waitingSteer(): readonly string[] {
  return waiting;
}

export function subscribeWaitingSteer(fn: () => void): () => void {
  waitingListeners.add(fn);
  return () => void waitingListeners.delete(fn);
}

/** The page the run last knew to be in view, and what was said since, in order: with the page then when it had changed (60.0), "and this page?" */
let inView: number | null = null;
let said: Array<{ text: string; page: number | null }> = [];
/** The page each message was said on: a step asked again is given the same messages. */
let pageOf = new WeakMap<object, number | null>();
const withPage = (text: string, page: number) => `${text}\n\n(Now with page ${page} in view.)`;

const wordsOf = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((c: { text?: string }) => c.text ?? "").join("") : "");

/**
 * A step's messages as the model is to have them: the page beside the words said with another in view. Neither shown
 * nor kept. `taken` are those of them the step has just received; what is put beside them goes on to the later steps.
 */
export function withSteerPages<M extends { role: string; content: unknown }>(messages: M[], taken: ReadonlyArray<{ content: unknown }> = []): M[] {
  for (const m of taken) {
    if (pageOf.has(m)) continue;
    const at = said.findIndex((s) => s.text === wordsOf(m.content));
    pageOf.set(m, at < 0 ? null : said.splice(at, 1)[0]!.page);
  }
  if (!taken.some((m) => pageOf.get(m))) return messages;
  return messages.map((m) => {
    const page = pageOf.get(m);
    return page ? { ...m, content: withPage(wordsOf(m.content), page) } : m;
  });
}

/** The steering for the run being started; it ends with the run. `page`: the one in view when it was asked. */
export function openRunSteering(steering: Steering, page: number | null = null): void {
  current = steering;
  inView = page;
  said = [];
  pageOf = new WeakMap();
  granted = 0;
  heard = [];
  setWaiting([]);
  runNotes.clear();
}

/** Remember a note the app queues for the open run (see `runNotes`). */
export function noteRunNote(text: string): void {
  runNotes.add(text.trim());
}

/** Whether `text` is one of the open run's notes, not the reader's question. */
export function isRunNote(text: string): boolean {
  return runNotes.has(text.trim());
}

/**
 * Room for a correction the app queues after an answer: without it, an answer
 * written on the run's last allowed step ends the run before the queued note
 * is delivered (Codex on #212). Read by the agent's stop condition.
 */
export function grantCorrectionSteps(steps: number): void {
  granted += steps;
}

export function correctionStepsGranted(): number {
  return granted;
}

export function closeRunSteering(steering: Steering): void {
  if (current !== steering) return;
  current = null;
  setWaiting([]);
}

/**
 * Send the reader's words to the run in progress. Returns false when no run is
 * open to take them; a note the run then does not take is handed back through
 * `subscribeReclaimedSteer`.
 */
export function steerRun(text: string, page?: number): boolean {
  const trimmed = text.trim();
  if (!current || !trimmed) return false;
  runNotes.add(trimmed);
  const turned = page && inView && page !== inView ? page : null;
  said.push({ text: trimmed, page: turned });
  if (turned) runNotes.add(withPage(trimmed, turned));
  if (page) inView = page;
  // At once (52.0): a request the model has not begun to answer is made again with these words in it.
  // Until then they waited for that answer to be written first. A tool at work is let finish, and
  // an answer begun ends with its sentence (58.0, `steady-stream.ts`).
  setWaiting([...waiting, trimmed]);
  void current.steer(trimmed, { interrupt: true }).then((outcome: SteeringOutcome) => {
    const at = waiting.indexOf(trimmed);
    if (at >= 0) setWaiting(waiting.filter((_, i) => i !== at));
    if (outcome.type === "not-delivered") emitReclaimedSteer(trimmed);
    else heard = [...heard, trimmed];
  });
  return true;
}

export function subscribeReclaimedSteer(fn: (text: string) => void): () => void {
  reclaimListeners.add(fn);
  return () => reclaimListeners.delete(fn);
}

function emitReclaimedSteer(text: string): void {
  for (const fn of reclaimListeners) fn(text);
}

/** Test seam. */
export function __resetRunSteeringForTests(): void {
  current = null;
  said = [];
  pageOf = new WeakMap();
  granted = 0;
  heard = [];
  setWaiting([]);
  runNotes.clear();
  reclaimListeners.clear();
}
