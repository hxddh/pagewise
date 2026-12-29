/**
 * Whether the reader asked for something to be done — words marked, a finding recorded, a file exported — and
 * whether it was (58.0). A small model answered "recorded" and called nothing, and nothing said so.
 */
export type AskedAction = "mark" | "record" | "export";

/** On the app's own note: it is neither the reader's words nor a check of the answer's quotes. */
export const ACTION_CHECK_ID = "action-check";

/** How to do it, whether it was, or to undo it: not a request for it. */
const NOT_A_REQUEST =
  /\b(?:how|where|which|why|whether|did|does|was|were|is|are|has|have)\b[^.?!\n]{0,60}\b(?:highlight|mark|record|export|sav)\w*\b|\b(?:don['’]?t|do not|without|stop|un-?mark|remove|clear|delete)\b|怎么|怎样|如何|有没有|是否|哪里|哪些.{0,12}[了过]|能否.{0,4}吗|不要|不用|别[标记导]|取消|去掉|清除|删除|移除|撤销/i;

const ASKS: ReadonlyArray<readonly [AskedAction, RegExp]> = [
  ["export", /(?:^|[.;:,!?]\s*|\b(?:please|and|then|also|you)\s+)(?:export\s+(?:the|this|that|my|an?|it|all|your)\b|save\s[^.?!\n]{0,40}\bas\s+(?:an?\s+)?(?:pdf|file|report))|导出/i],
  ["mark", /(?:^|[.;:,!?]\s*|\b(?:please|and|then|also|you)\s+)(?:highlight|underline|mark)\s+(?:(?:up|out|down)\s+)?(?:the|this|that|these|those|it|them|all|every|each|any|where|both|my|its|key|important|\d)|(?:标|划|圈|画)(?:注|记|示)?(?:出来|出|上|亮|红|黄|一下)|(?:请|帮我|把|将|给我).{0,40}(?:标注|标记|高亮|划线)|^\s*(?:标注|标记|高亮)/i],
  ["record", /(?:^|[.;:,!?]\s*|\b(?:please|and|then|also|you)\s+)(?:record|note\s+down|write\s+down)\s+(?:the|this|that|these|those|it|them|what|your|all|every|each|both|my|its)\b|\b(?:add|keep|save|put)\s[^.?!\n]{0,60}\b(?:to|in)\s+(?:the|my|your)\s+record\b|记录(?:下来|一下|在案|到|进)|记(?:下来|下|到记录|一笔)|(?:存|写|录|加)[入到进].{0,6}记录|(?:请|帮我|把|将).{0,40}记录(?:$|[。！!，,])|^\s*记录[^的]/i],
];

/** What the reader asked to have done; null for a question. */
export function askedAction(question: string): AskedAction | null {
  if (NOT_A_REQUEST.test(question)) return null;
  return ASKS.find(([, re]) => re.test(question.trim()))?.[0] ?? null;
}

const CLAIMS: ReadonlyArray<readonly [AskedAction, RegExp]> = [
  ["mark", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?(?:highlighted|marked)\b|\bhave been (?:highlighted|marked) (?:in|on) (?:the|your) (?:document|pages?)\b|(?:已|我)(?:经|为您|为你|将|把)?[^。\n]{0,16}(?:标出|标注|标记|高亮)/i],
  ["record", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?(?:recorded|noted down|added [^.\n]{0,60} to (?:the|your) record)\b|\b(?:has|have) been (?:recorded|added) (?:in|to) (?:the|your) record\b|(?:已|我)(?:经|为您|为你|将|把)[^。\n]{0,16}记录|(?:^|[，,。\n]\s*(?:并)?)已记录|并已记录/i],
  ["export", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?exported\b|(?:已|我)(?:经|为您|为你|将|把)?[^。\n]{0,16}导出/i],
];

/** What the answer says it did. A sentence with a citation is about the document. */
export function claimedAction(answer: string): AskedAction | null {
  const own = answer.split(/(?<=[。！？!?\n])|(?<=\.)\s+/).filter((s) => !/[〔《]/.test(s)).join("");
  return CLAIMS.find(([, re]) => re.test(own))?.[0] ?? null;
}

/** What a tool's result did, where it did it. */
export function doneBy(result: unknown): AskedAction | null {
  const { toolName, output } = (result ?? {}) as { toolName?: string; output?: Record<string, unknown> };
  if (!output || typeof output !== "object") return null;
  if (toolName === "show") return Number(output.marked) > 0 || output.highlighted === true ? "mark" : null;
  if (toolName === "record") return output.recorded === true || output.reason === "already recorded" ? "record" : null;
  // Whatever came of it, the reader had the dialog or the tool's own word on it.
  if (toolName === "export") return "export";
  return null;
}

const CALL: Record<AskedAction, string> = {
  mark: "nothing was marked. Call show with `marks`: the page and exact words of each place",
  record: "nothing was recorded. Call record with the claim, its pages and the exact words",
  export: "nothing was exported. Call export",
};

export function notDoneMessage(action: AskedAction): string {
  return (
    `Action check — the reader asked for something to be done, and ${CALL[action]}. ` +
    "Make the call itself; do not write it as text and do not repeat your answer. Then say in one sentence, in the reader's language, what was done."
  );
}
