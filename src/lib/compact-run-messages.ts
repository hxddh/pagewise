import { mapToolResults, validateModelMessages, type ModelMessage } from "ai";
import { PRUNE_DOCUMENT_TOOLS, type DocumentToolName } from "./document-tool-names";
import { compactToolOutput, isCompactedSummary } from "./prune-chat-history";
import { estimateTokens } from "./token-estimate";

/** Default ceiling, in estimated tokens, on uncompacted tool results inside one run. */
export const KEEP_RECENT_TOKENS = 12_000;

/** Always keep at least this many, however large they are. */
export const KEEP_RECENT_MIN = 1;

/** Batch compaction target ratio so consecutive steps stay append-only (KV cache friendly). */
const HYSTERESIS_TARGET_RATIO = 0.65;

/** `look` images kept in a run's messages: the newest two, whichever form they ride in. */
const KEEP_LOOK_IMAGES = 2;

/** Shared label emitted on `look` image turns by `agent.ts` and matched during compaction. */
export function lookImageLabel(page: number): string {
  return `Page ${page}, as \`look\` sees it.`;
}

const LOOK_IMAGE_LABEL_RE = /^Page (\d+), as `look` sees it\.$/;

interface ToolCallPart {
  type: string;
  toolCallId?: unknown;
  toolName?: unknown;
  input?: unknown;
  output?: unknown;
}

interface ModelMessageLike {
  role: string;
  content: unknown;
}

type Output = { type: string; value?: unknown };

function isToolCallPart(part: unknown): part is ToolCallPart {
  return (
    !!part && typeof part === "object" && (part as { type?: unknown }).type === "tool-call"
  );
}

function outputValue(output: unknown): unknown {
  if (output && typeof output === "object" && "value" in (output as object)) {
    return (output as { value: unknown }).value;
  }
  return output;
}

/** Estimated tokens, not characters: a page of Chinese costs about four times its English length (v33). */
function sizeOf(value: unknown): number {
  if (typeof value === "string") return estimateTokens(value);
  try {
    return estimateTokens(JSON.stringify(value) ?? "");
  } catch {
    return 0;
  }
}

/** A tool-result `content` output that carries an image (a `look` on the Responses API). */
function contentImageLabel(output: unknown): { page: string } | null {
  const o = output as Output | undefined;
  if (o?.type !== "content" || !Array.isArray(o.value)) return null;
  const items = o.value as Array<{ type?: string; text?: string; mediaType?: string }>;
  const hasImage = items.some((i) => (i.type === "file" || i.type === "image-data" || i.type === "file-data") && /^image/.test(i.mediaType ?? "image"));
  if (!hasImage) return null;
  const label = items.find((i) => i.type === "text" && typeof i.text === "string" && LOOK_IMAGE_LABEL_RE.test(i.text));
  return { page: label?.text?.match(LOOK_IMAGE_LABEL_RE)?.[1] ?? "?" };
}

const previouslyViewed = (page: string) => `[Page ${page} image previously viewed — call look again if needed.]`;

/** Clamp a measured-to-estimated token ratio to something believable. */
function clampScale(scale: number | undefined): number {
  if (scale === undefined || !Number.isFinite(scale) || scale <= 0) return 1;
  return Math.min(4, Math.max(0.5, scale));
}

/**
 * Shorten the tool results a run has moved past.
 *
 * The newest tool-result exchange (`mapToolResults`' `exchangesFromEnd === 0`:
 * every parallel result of the step that just finished) is never touched. Once
 * the uncompacted results exceed `keepTokens`, older ones are summarised in a
 * batch down to 65% of it (hysteresis), so the steps after stay append-only
 * and the provider's prompt cache keeps hitting. `tokenScale` converts the
 * estimate to what the provider actually counted (agent.ts measures it from
 * real `inputTokens`); `look` images beyond the newest two are replaced by a
 * line saying they were seen.
 */
export function compactRunMessages<M extends ModelMessageLike>(
  messages: readonly M[] | undefined,
  keepTokens: number = KEEP_RECENT_TOKENS,
  options: { tokenScale?: number } = {},
): readonly M[] | M[] {
  if (!messages || messages.length === 0) return messages ?? [];
  const scale = clampScale(options.tokenScale);

  const inputById = new Map<string, unknown>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (isToolCallPart(part) && typeof part.toolCallId === "string") {
        inputById.set(part.toolCallId, part.input);
      }
    }
  }

  type Site = { message: number; part: number; chars: number; compacted: boolean; latestStep: boolean };
  const sites: Site[] = [];
  /** `look` images in order: user turns (chat APIs) and tool-result content (Responses). */
  const lookImages: Array<{ message: number; part?: number; page: string }> = [];

  // Survey only: the transform returns nothing, so nothing changes.
  mapToolResults(messages as unknown as ModelMessage[], (ctx) => {
    if (ctx.role !== "tool") return undefined;
    const image = contentImageLabel(ctx.output);
    if (image) lookImages.push({ message: ctx.messageIndex, part: ctx.partIndex, page: image.page });
    if (!PRUNE_DOCUMENT_TOOLS.has(ctx.toolName as DocumentToolName)) return undefined;
    const val = outputValue(ctx.output);
    const compacted = isCompactedSummary(val);
    sites.push({
      message: ctx.messageIndex,
      part: ctx.partIndex,
      chars: compacted ? 0 : sizeOf(val) * scale,
      compacted,
      latestStep: ctx.exchangesFromEnd === 0,
    });
    return undefined;
  });

  // Prune stale `look` image user turns older than the latest 2 image turns
  // independently of text tool-result token count so visual-heavy runs do not
  // accumulate megabytes of base64 images (42.0).
  messages.forEach((m, mi) => {
    if (m.role !== "user" || !Array.isArray(m.content)) return;
    const label = m.content.find(
      (p) =>
        p &&
        typeof p === "object" &&
        (p as { type?: string }).type === "text" &&
        typeof (p as { text?: string }).text === "string" &&
        LOOK_IMAGE_LABEL_RE.test((p as { text: string }).text),
    ) as { text: string } | undefined;
    const hasImage = m.content.some(
      (p) => p && typeof p === "object" && (p as { type?: string }).type === "image",
    );
    if (label && hasImage) lookImages.push({ message: mi, page: label.text.match(LOOK_IMAGE_LABEL_RE)?.[1] ?? "?" });
  });
  lookImages.sort((a, b) => a.message - b.message || (a.part ?? -1) - (b.part ?? -1));
  const staleImages = lookImages.length > KEEP_LOOK_IMAGES ? lookImages.slice(0, lookImages.length - KEEP_LOOK_IMAGES) : [];
  const pruneLookTurns = new Map<number, string>();
  const pruneLookResults = new Map<string, string>();
  for (const img of staleImages) {
    if (img.part === undefined) pruneLookTurns.set(img.message, img.page);
    else pruneLookResults.set(`${img.message}:${img.part}`, img.page);
  }

  const compactSites = new Set<string>();
  const totalUncompacted = sites.reduce((sum, s) => sum + s.chars, 0);
  if (sites.length > 0 && totalUncompacted > keepTokens) {
    const targetChars = Math.max(1, Math.floor(keepTokens * HYSTERESIS_TARGET_RATIO));
    let kept = 0;
    let keptChars = 0;
    const keepSite = new Set<number>();

    for (let i = sites.length - 1; i >= 0; i -= 1) {
      const s = sites[i]!;
      if (s.latestStep) {
        keepSite.add(i);
        kept += 1;
        keptChars += s.chars;
        continue;
      }
      if (s.compacted) continue;
      if (kept >= KEEP_RECENT_MIN && keptChars + s.chars > targetChars) break;
      keepSite.add(i);
      kept += 1;
      keptChars += s.chars;
    }

    sites.forEach((site, idx) => {
      if (keepSite.has(idx) || site.compacted) return;
      compactSites.add(`${site.message}:${site.part}`);
    });
  }

  if (compactSites.size === 0 && pruneLookTurns.size === 0 && pruneLookResults.size === 0) return messages;

  let changed = false;
  const mapped = mapToolResults(messages as unknown as ModelMessage[], (ctx) => {
    const key = `${ctx.messageIndex}:${ctx.partIndex}`;
    const stalePage = pruneLookResults.get(key);
    if (stalePage !== undefined) {
      const o = ctx.output as Output;
      const texts = (Array.isArray(o.value) ? (o.value as Array<{ type?: string; text?: string }>) : [])
        .filter((i) => i.type === "text" && typeof i.text === "string" && !LOOK_IMAGE_LABEL_RE.test(i.text))
        .map((i) => i.text!);
      changed = true;
      return { type: "text", value: [...texts, previouslyViewed(stalePage)].join("\n") };
    }
    if (!compactSites.has(key)) return undefined;
    const value = outputValue(ctx.output);
    if (isCompactedSummary(value)) return undefined;
    const summary = compactToolOutput(ctx.toolName, inputById.get(ctx.toolCallId), value);
    if (summary === value) return undefined;
    changed = true;
    return typeof summary === "string" ? { type: "text", value: summary } : { type: "json", value: summary as never };
  }) as unknown as M[];

  const next = mapped.map((message, mi) => {
    const page = pruneLookTurns.get(mi);
    if (page === undefined || !Array.isArray(message.content)) return message;
    changed = true;
    return { ...message, content: [{ type: "text", text: previouslyViewed(page) }] } as M;
  });

  return changed ? next : messages;
}

/** Issues `validateModelMessages` reports that mean a tool call lost its result, or a result its call. */
const PAIRING_ISSUES = new Set([
  "duplicate-tool-call",
  "orphaned-tool-result",
  "duplicate-tool-result",
  "missing-tool-result",
  "tool-name-mismatch",
]);

/** Throw on a broken history in development and tests; fall back quietly in the app. */
const STRICT = Boolean(import.meta.env?.DEV) || import.meta.env?.MODE === "test";

/**
 * The messages a step is about to send, checked after compaction and image
 * injection: every tool call must still have its result (and the reverse),
 * or the provider rejects the whole request. In development and tests a
 * broken history throws; in the app the step falls back to the SDK's own,
 * unmodified messages and `onInvalid` records why — locally, never sent.
 */
export function checkRunMessages<M>(
  candidate: readonly M[],
  original: readonly M[],
  onInvalid?: (issues: string[]) => void,
): readonly M[] {
  if (candidate === original) return candidate;
  const result = validateModelMessages({
    messages: candidate as unknown as ModelMessage[],
    allowTrailingPendingToolCalls: true,
  });
  if (result.valid) return candidate;
  const pairing = result.issues.filter((i) => PAIRING_ISSUES.has(i.code));
  if (pairing.length === 0) return candidate;
  const lines = pairing.map((i) => `${i.code}: ${i.message}`);
  if (STRICT) throw new Error(`Run messages lost tool-call pairing after compaction — ${lines.join("; ")}`);
  onInvalid?.(lines);
  return original;
}

/**
 * Estimated tokens of a step's messages, as `compactRunMessages` counts them:
 * text and tool results by `estimateTokens`, an image at `imageTokens`.
 */
export function estimateMessagesTokens(messages: readonly ModelMessageLike[] | undefined, imageTokens = 1_600): number {
  let total = 0;
  for (const m of messages ?? []) {
    if (typeof m.content === "string") {
      total += estimateTokens(m.content);
      continue;
    }
    if (!Array.isArray(m.content)) continue;
    for (const part of m.content as Array<Record<string, unknown>>) {
      if (!part || typeof part !== "object") continue;
      if (part.type === "text" || part.type === "reasoning") total += estimateTokens(String(part.text ?? ""));
      else if (part.type === "image") total += imageTokens;
      else if (part.type === "tool-call") total += sizeOf(part.input);
      else if (part.type === "tool-result") {
        const o = part.output as Output | undefined;
        if (o?.type === "content" && Array.isArray(o.value)) {
          for (const i of o.value as Array<{ type?: string; text?: string }>) {
            total += i.type === "text" ? estimateTokens(i.text ?? "") : imageTokens;
          }
        } else total += sizeOf(outputValue(o));
      }
    }
  }
  return total;
}

/** Of those, what is not a document tool's whole result: the conversation, the calls, the summaries. */
export function estimateOtherTokens(messages: readonly ModelMessageLike[] | undefined): number {
  let results = 0;
  for (const m of messages ?? []) {
    if (m.role !== "tool" || !Array.isArray(m.content)) continue;
    for (const part of m.content as Array<{ type?: string; toolName?: string; output?: unknown }>) {
      if (part?.type !== "tool-result" || !PRUNE_DOCUMENT_TOOLS.has(part.toolName as DocumentToolName)) continue;
      const value = outputValue(part.output);
      if (!isCompactedSummary(value)) results += estimateMessagesTokens([{ role: "tool", content: [part] }]);
    }
  }
  return Math.max(0, estimateMessagesTokens(messages) - results);
}

/**
 * How many real tokens one estimated token is, from what the provider counted
 * (`inputTokens`) against what was estimated for the same requests. Measured
 * on the growth between the run's first measured step and its largest (the latest can be
 * smaller, once older pages have gone), so the
 * system prompt and tool block — sent every time and estimated nowhere — cancel
 * out. 1 until a run has grown by enough to measure (and clamped to 0.5–4):
 * `estimateTokens` counts a CJK character as one token, which tokenizers do
 * not agree on, and a scanned page's OCR noise is denser still.
 */
export function measuredTokenScale(samples: ReadonlyArray<TokenSample>): number {
  const { est, act } = growthOf(samples);
  return hasMeasuredScale(samples) ? clampScale(act / est) : 1;
}

/** Whether that is measured yet, or the estimate taken as it is. */
export function hasMeasuredScale(samples: ReadonlyArray<TokenSample>): boolean {
  const { est, act } = growthOf(samples);
  return est >= 1_500 && act > 0;
}

interface TokenSample {
  estimated: number;
  actual: number;
}

function growthOf(samples: ReadonlyArray<TokenSample>): { est: number; act: number } {
  const first = samples[0];
  if (!first) return { est: 0, act: 0 };
  const most = samples.reduce((a, b) => (b.estimated > a.estimated ? b : a));
  return { est: most.estimated - first.estimated, act: most.actual - first.actual };
}
