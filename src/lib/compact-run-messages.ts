import { PRUNE_DOCUMENT_TOOLS, type DocumentToolName } from "./document-tool-names";
import { compactToolOutput, isCompactedSummary } from "./prune-chat-history";
import { estimateTokens } from "./token-estimate";

/** Default ceiling, in estimated tokens, on uncompacted tool results inside one run. */
export const KEEP_RECENT_TOKENS = 12_000;

/** Always keep at least this many, however large they are. */
export const KEEP_RECENT_MIN = 1;

/** Batch compaction target ratio so consecutive steps stay append-only (KV cache friendly). */
const HYSTERESIS_TARGET_RATIO = 0.65;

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

function isToolResultPart(part: unknown): part is ToolCallPart {
  return (
    !!part &&
    typeof part === "object" &&
    (part as { type?: unknown }).type === "tool-result"
  );
}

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

export function compactRunMessages<M extends ModelMessageLike>(
  messages: readonly M[] | undefined,
  keepTokens: number = KEEP_RECENT_TOKENS,
): readonly M[] | M[] {
  if (!messages || messages.length === 0) return messages ?? [];

  const inputById = new Map<string, unknown>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (isToolCallPart(part) && typeof part.toolCallId === "string") {
        inputById.set(part.toolCallId, part.input);
      }
    }
  }

  // Identify the latest tool-result step (one or more consecutive trailing `tool`
  // messages with no `assistant` message after the first of them) so 100% of
  // parallel tool results from the step that just finished stay uncompacted.
  let lastToolEnd = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "tool") {
      lastToolEnd = i;
      break;
    }
  }
  let latestStepStart = lastToolEnd;
  while (latestStepStart > 0 && messages[latestStepStart - 1]?.role === "tool") {
    latestStepStart -= 1;
  }

  const sites: Array<{ message: number; part: number; chars: number; compacted: boolean; latestStep: boolean }> = [];
  messages.forEach((message, mi) => {
    if (message.role !== "tool" || !Array.isArray(message.content)) return;
    const inLatestStep = lastToolEnd >= 0 && mi >= latestStepStart && mi <= lastToolEnd;
    message.content.forEach((part, pi) => {
      if (!isToolResultPart(part)) return;
      const name = typeof part.toolName === "string" ? part.toolName : "";
      if (!PRUNE_DOCUMENT_TOOLS.has(name as DocumentToolName)) return;
      const val = outputValue(part.output);
      const compacted = isCompactedSummary(val);
      sites.push({
        message: mi,
        part: pi,
        chars: compacted ? 0 : sizeOf(val),
        compacted,
        latestStep: inLatestStep,
      });
    });
  });

  // Prune stale `look` image user turns older than the latest 2 image turns
  // independently of text tool-result token count so visual-heavy runs do not
  // accumulate megabytes of base64 images (42.0).
  const lookImageTurns: number[] = [];
  messages.forEach((m, mi) => {
    if (m.role !== "user" || !Array.isArray(m.content)) return;
    const hasLookText = m.content.some(
      (p) =>
        p &&
        typeof p === "object" &&
        (p as { type?: string }).type === "text" &&
        typeof (p as { text?: string }).text === "string" &&
        LOOK_IMAGE_LABEL_RE.test((p as { text: string }).text),
    );
    const hasImage = m.content.some(
      (p) => p && typeof p === "object" && (p as { type?: string }).type === "image",
    );
    if (hasLookText && hasImage) lookImageTurns.push(mi);
  });
  const pruneLookTurns = new Set<number>(
    lookImageTurns.length > 2 ? lookImageTurns.slice(0, lookImageTurns.length - 2) : [],
  );

  const byMessage = new Map<number, Set<number>>();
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
      let set = byMessage.get(site.message);
      if (!set) {
        set = new Set<number>();
        byMessage.set(site.message, set);
      }
      set.add(site.part);
    });
  }

  if (byMessage.size === 0 && pruneLookTurns.size === 0) return messages;

  let changed = false;
  const next = messages.map((message, mi) => {
    if (pruneLookTurns.has(mi) && Array.isArray(message.content)) {
      const label = message.content.find(
        (p) => p && typeof p === "object" && (p as { type?: string }).type === "text",
      ) as { text?: string } | undefined;
      const pageNum = label?.text?.match(LOOK_IMAGE_LABEL_RE)?.[1] ?? "?";
      changed = true;
      return {
        ...message,
        content: [{ type: "text", text: `[Page ${pageNum} image previously viewed — call look again if needed.]` }],
      } as M;
    }
    const parts = byMessage.get(mi);
    if (!parts || !Array.isArray(message.content)) return message;
    let messageChanged = false;
    const content = message.content.map((part, pi) => {
      if (!parts.has(pi) || !isToolResultPart(part)) return part;
      const value = outputValue(part.output);
      if (isCompactedSummary(value)) return part;
      const name = String(part.toolName);
      const id = typeof part.toolCallId === "string" ? part.toolCallId : "";
      const summary = compactToolOutput(name, inputById.get(id), value);
      if (summary === value) return part;
      messageChanged = true;
      changed = true;
      return { ...part, output: { type: "text", value: summary } };
    });
    if (!messageChanged) return message;
    return { ...message, content } as M;
  });

  return changed ? next : messages;
}
