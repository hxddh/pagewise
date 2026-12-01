import type { Context, ToolSet } from "@ai-sdk/provider-utils";
import { closeRunSteering, grantCorrectionSteps, openRunSteering } from "./agent-steering";

/** Steps a citation correction gets: read the pages it names, then answer. */
const CORRECTION_STEPS = 3;
import type { Agent, ChatTransport, UIMessage, UIMessageChunk } from "ai";
import { prepareHistoryForModel } from "./history-window";
import type { ProviderId } from "./types";
import { clearAgentProgress, subscribeAgentProgress } from "./agent-progress";
import { wrapStreamWithAgentProgress } from "./inject-progress-stream";
import { setAgentRunAbortSignal, clearAgentRunAbortSignal, isTimeoutReason, noteRunTimedOut, consumeRunTimedOut } from "./agent-abort";
import { consumePendingAgentContext } from "./agent-view-context";
import { buildRuntimeContext } from "./agent-runtime-context";
import {
  createUsageMetadataTracker,
  type PageWiseMessageMetadata,
  type PageWiseUIMessage,
} from "./message-metadata";

function isToolPart(
  part: UIMessage["parts"][number],
): part is UIMessage["parts"][number] & { state: string; output?: unknown; toolName?: string } {
  return part.type === "dynamic-tool" || part.type.startsWith("tool-");
}

function toolNameOf(part: UIMessage["parts"][number] & { toolName?: string }): string {
  return part.type === "dynamic-tool" ? (part.toolName ?? "") : part.type.slice(5);
}

export interface PagewiseChatTransportOptions<
  CALL_OPTIONS,
  TOOLS extends ToolSet,
  RUNTIME_CONTEXT extends Context,
> {
  agent?: Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>;
  getAgent?: () =>
    | Promise<Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>>
    | Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>;
  onError?: (error: unknown) => string;
  resolveModelLabel: () => Promise<string>;
  resolveProvider: () => Promise<ProviderId>;
  /** Sync UI when send-time validation repairs history (may drop trailing rows). */
  onMessagesRepaired?: (messages: PageWiseUIMessage[]) => void;
}

export class PagewiseChatTransport<
  CALL_OPTIONS = never,
  TOOLS extends ToolSet = {},
  RUNTIME_CONTEXT extends Context = Context,
> implements ChatTransport<PageWiseUIMessage>
{
  private agent: Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT> | undefined;
  private readonly getAgent?: () =>
    | Promise<Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>>
    | Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>;
  private readonly onError: (error: unknown) => string;
  private readonly resolveModelLabel: () => Promise<string>;
  private readonly resolveProvider: () => Promise<ProviderId>;
  private readonly onMessagesRepaired?: (messages: PageWiseUIMessage[]) => void;

  constructor({
    agent,
    getAgent,
    onError = () => "An error occurred.",
    resolveModelLabel,
    resolveProvider,
    onMessagesRepaired,
  }: PagewiseChatTransportOptions<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>) {
    this.agent = agent;
    this.getAgent = getAgent;
    this.onError = onError;
    this.resolveModelLabel = resolveModelLabel;
    this.resolveProvider = resolveProvider;
    this.onMessagesRepaired = onMessagesRepaired;
  }

  private async resolveAgent(): Promise<Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>> {
    if (this.agent) return this.agent;
    if (!this.getAgent) throw new Error("Chat transport configured without an agent");
    const loaded = await this.getAgent();
    this.agent = loaded;
    return loaded;
  }

  async sendMessages({
    messages,
    abortSignal,
  }: Parameters<ChatTransport<PageWiseUIMessage>["sendMessages"]>[0]): Promise<
    ReadableStream<UIMessageChunk>
  > {
    clearAgentProgress();

    const [
      agent,
      provider,
      { convertToModelMessages, toUIMessageStream, experimental_createSteering },
      { validateChatMessagesForSend },
      { resolveStreamingTransform },
    ] = await Promise.all([
      this.resolveAgent(),
      this.resolveProvider(),
      import("ai"),
      import("./validate-chat-messages"),
      import("./stream-transform"),
    ]);
    const validatedMessages = await validateChatMessagesForSend({
      messages,
      provider,
      tools: agent.tools as Parameters<typeof validateChatMessagesForSend>[0]["tools"],
    });
    if (messagesSignature(validatedMessages) !== messagesSignature(messages)) {
      this.onMessagesRepaired?.(validatedMessages);
    }

    // Trimmed on the way out only: reasoning from earlier turns is billed
    // output that would be re-charged as input on every later turn, and a long
    // conversation otherwise grows until it hits the model's context limit.
    // What is on screen and on disk is untouched.
    const modelMessages = await convertToModelMessages(
      prepareHistoryForModel(validatedMessages),
      { tools: agent.tools },
    );

    const model = await this.resolveModelLabel();
    const tracker = createUsageMetadataTracker(model);
    tracker.reset();

    const earlyProgress: Array<{ message: string; phase?: "tool" | "index" | "search" | "read" }> =
      [];
    const unsubEarly = subscribeAgentProgress((payload) => {
      earlyProgress.push(payload);
    });

    // The reader can talk to this run while it works (agent-steering.ts).
    const steering = experimental_createSteering();
    openRunSteering(steering);
    let result;
    try {
      consumeRunTimedOut();
      setAgentRunAbortSignal(abortSignal);
      const viewCtx = consumePendingAgentContext();
      const runtimeContext = buildRuntimeContext(viewCtx);
      result = await agent.stream({
        prompt: modelMessages,
        abortSignal,
        runtimeContext,
        experimental_steering: steering,
        experimental_transform: resolveStreamingTransform(),
        // Usage, then the citation check: an answer whose quotes are not on their pages
        // gets one step to fix them, in this run (run-citation-check.ts). The SDK awaits
        // this before it decides whether the run goes on.
        onStepEnd: chainStepEnd(tracker.onStepEnd, checkCitationsOnce(steering, runtimeContext.activeDocPath)),
        // A deadline and the Stop button both abort the run; only the reason
        // tells them apart. See `noteRunTimedOut`.
        onAbort: ({ reason }: { reason?: unknown }) => {
          if (isTimeoutReason(reason)) noteRunTimedOut();
        },
      } as Parameters<Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>["stream"]>[0]);

      const uiStream = toUIMessageStream({
        stream: result.stream,
        tools: agent.tools,
        originalMessages: validatedMessages,
        onError: this.onError,
        messageMetadata: tracker.messageMetadata,
      });

      return wrapStreamWithAgentProgress(uiStream, earlyProgress, {
        onStreamEnd: () => {
          closeRunSteering(steering);
          unsubEarly();
          clearAgentRunAbortSignal();
        },
      });
    } catch (error) {
      closeRunSteering(steering);
      unsubEarly();
      clearAgentRunAbortSignal();
      throw error;
    }
  }

  async reconnectToStream(
    _options: Parameters<ChatTransport<PageWiseUIMessage>["reconnectToStream"]>[0],
  ): Promise<ReadableStream<UIMessageChunk> | null> {
    return null;
  }
}

function chainStepEnd<S>(...hooks: Array<((step: S) => unknown) | undefined>): (step: S) => Promise<void> {
  return async (step) => {
    for (const hook of hooks) await hook?.(step);
  };
}

/**
 * The step hook that checks a finished answer's citations, once per run. A step
 * with tool calls is not an answer yet; a run already checked is not checked again.
 */
export function checkCitationsOnce(
  steering: { queue: (message: string, options?: { id?: string }) => unknown },
  path: string | null,
): (step: { text?: string; toolCalls?: ReadonlyArray<unknown> }) => Promise<void> {
  let checked = false;
  return async (step) => {
    if (checked || !path || (step.toolCalls?.length ?? 0) > 0 || !step.text?.includes("〔")) return;
    checked = true;
    const { docCache } = await import("./doc-cache");
    const { citationProblems, citationCheckMessage, CITATION_CHECK_ID } = await import("./run-citation-check");
    const totalPages = docCache.get(path)?.totalPages ?? 0;
    const problems = await citationProblems(path, totalPages, step.text).catch(() => []);
    if (problems.length > 0) {
      // Room to read the pages and answer, even when this answer used the run's last step.
      grantCorrectionSteps(CORRECTION_STEPS);
      void steering.queue(citationCheckMessage(problems), { id: `${CITATION_CHECK_ID}:${Date.now()}` });
    }
  };
}

export type { PageWiseMessageMetadata };

function toolOutputSig(output: unknown): string {
  if (typeof output === "string") {
    return `s${output.length}:${output.slice(0, 48)}`;
  }
  if (output && typeof output === "object") {
    try {
      const json = JSON.stringify(output);
      return `o${json.length}:${json.slice(0, 48)}`;
    } catch {
      return "o?";
    }
  }
  return "o0";
}

function metadataSig(message: UIMessage): string {
  const meta = (message as PageWiseUIMessage).metadata;
  if (!meta || typeof meta !== "object") return "";
  try {
    const json = JSON.stringify(meta);
    return `m${json.length}:${json.slice(0, 80)}`;
  } catch {
    return "m?";
  }
}

function messagesSignature(messages: UIMessage[]): string {
  let sig = `${messages.length}:`;
  for (const m of messages) {
    sig += `${m.id}#${m.role}#${metadataSig(m)}#`;
    if (!Array.isArray(m.parts)) {
      sig += "0;";
      continue;
    }
    sig += `${m.parts.length}:`;
    for (const part of m.parts) {
      if (part.type === "text" && "text" in part) {
        const text = typeof part.text === "string" ? part.text : "";
        sig += `t${text.length}:${text.slice(0, 64)};`;
      } else if (isToolPart(part)) {
        const name = toolNameOf(part);
        const out =
          part.state === "output-available" || part.state === "output-error"
            ? toolOutputSig(part.output)
            : "";
        sig += `u${name}#${part.state}${out};`;
      } else {
        sig += `${part.type};`;
      }
    }
    sig += ";";
  }
  return sig;
}
