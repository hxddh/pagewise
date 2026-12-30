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

// A Chinese verb says who acts only by where it stands: "标出违约金" asks for a mark, "图中标出的点" speaks of one. So it
// counts at the head of its clause, or after "please", "for me", or what is to be taken ("把…").
const HEAD = "(?:(?:^|[，。；！,;!\\n]\\s*|然后|顺便|同时|接着|并|再)(?:麻烦|直接|全部|请|你|您|也|都|可以|在[^，。？?]{1,20}[页章节里中上])*|(?:请|帮我|给我|替我|帮忙)(?:全部|直接|也|都|在[^，。？?]{1,20}[页章节里中上])*)";
const TAKEN = `${HEAD}(?:把|将|对)[^。？?！!\\n]{1,40}?`;
const MARKING = "(?:标(?:出来|出|注|记|上|红|黄|亮|一下)|高亮|[划圈](?:出来|出|上|线|一下)|画(?:出来|出|线)|做(?:个|上)?标[注记])(?!的|了|规范|方法|方式|说明)";
const RECORDING = "(?:记录(?:下来|一下|在案|到|进|$|[。！!，,])|记(?:下来|下|到|进|一笔)|(?:存|写|录|加)[入到进][^。]{0,4}记录)(?!的|了)";
const EXPORTING = "导出(?!的|了|过程|公式|条件|式|关系)";

const ASKS: ReadonlyArray<readonly [AskedAction, RegExp]> = [
  ["export", new RegExp(`(?:^|[.;:,!?]\\s*|\\b(?:please|and|then|also|you)\\s+)(?:export\\s+(?:the|this|that|my|an?|it|all|your)\\b|save\\s[^.?!\\n]{0,40}\\bas\\s+(?:an?\\s+)?(?:pdf|file|report))|(?:${HEAD}|${TAKEN})${EXPORTING}`, "i")],
  ["mark", new RegExp(`(?:^|[.;:,!?]\\s*|\\b(?:please|and|then|also|you)\\s+)(?:highlight|underline|mark)\\s+(?:(?:up|out|down)\\s+)?(?:the|this|that|these|those|it|them|all|every|each|any|where|both|my|its|key|important|\\d)|(?:${HEAD}|${TAKEN})${MARKING}`, "i")],
  ["record", new RegExp(`(?:^|[.;:,!?]\\s*|\\b(?:please|and|then|also|you)\\s+)(?:record|note\\s+down|write\\s+down)\\s+(?:the|this|that|these|those|it|them|what|your|all|every|each|both|my|its)\\b|\\b(?:add|keep|save|put)\\s[^.?!\\n]{0,60}\\b(?:to|in)\\s+(?:the|my|your)\\s+record\\b|(?:${HEAD}|${TAKEN})${RECORDING}|(?:请|帮我|给我|替我)记录(?!的|里|中|了|显示|保存|要求)|^记录(?:这|该|第|以[上下]|关键|重要|所有)`, "i")],
];

/** The reader's own words: not the passage over the question, a checklist's items, nor what stands in quotation marks. */
const ownWords = (text: string) => text.replace(/^(?:>|\d+\. \[).*$/gm, "").replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/g, "it").trim();

/** What the reader asked to have done; null for a question. */
export function askedAction(question: string): AskedAction | null {
  const said = ownWords(question);
  if (NOT_A_REQUEST.test(said)) return null;
  return ASKS.find(([, re]) => re.test(said))?.[0] ?? null;
}

const CALLED_OFF =
  /\b(?:do(?:n['’]?t| not)|stop|without|no need to)\b[^.?!\n]{0,40}\b(?:highlight|mark|record|export|sav)|\bnever ?mind\b|\b(?:just|only) (?:explain|answer|tell)\b|(?:不要|不用|不必|无需|别|停止)[^，。？?]{0,12}(?:标|高亮|[划圈画]|记|导出|存)|算了|(?:不要|不用|不必)了|(?:只要?|直接)(?:解释|回答|说明|告诉)/i;

/**
 * What the reader wants done, once they have spoken while the answer was written (58.0): what they asked for and did not
 * call off. `pressing` is what their latest words ask for; only that is asked of the model again.
 */
export function wantedActions(question: string, said: readonly string[]): { wanted: AskedAction[]; pressing: AskedAction | null } {
  let wanted: AskedAction[] = [];
  let pressing: AskedAction | null = null;
  for (const words of [question, ...said]) {
    pressing = askedAction(words);
    if (pressing) wanted = [...wanted.filter((a) => a !== pressing), pressing];
    else if (CALLED_OFF.test(ownWords(words))) wanted = [];
  }
  return { wanted, pressing };
}

// Chinese says a thing is done with 已 before the verb or 了 after it. "我建议标注", "我会导出" and "我没有标注" say it is not.
const NOT_YET = "建议|可以|可供|您可|你可|如需|如果|需要|想要?|打算|准备|尚未|没有?|并未|未能|无法|是否|会在|不会|将会";
const LED = "(?:经|为您|为你|帮您|帮你|将|把)*";
const didIt = (verb: string, notAfter: string, led = LED) => {
  const between = `(?:${led}(?:(?!${NOT_YET})[^。\\n]){0,16}?)?`;
  return new RegExp(`(?:^|[，,。！!\\n]\\s*(?:并且?)?|我|并)已${between}${verb}(?!${notAfter})|我(?!们)${between}${verb}(?:出来|下来|好|完)?了`, "i");
};

const CLAIMS: ReadonlyArray<readonly [AskedAction, RegExp, RegExp]> = [
  ["mark", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?(?:highlighted|marked)\b|\bhave been (?:highlighted|marked) (?:in|on) (?:the|your) (?:document|pages?)\b|已经?(?:全部)?(?:标出|标注|高亮)(?=[。！!]|$)/i, didIt("(?:标出|标注|标记|高亮)", "的")],
  ["record", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?(?:recorded|noted down|added [^.\n]{0,60} to (?:the|your) record)\b|\b(?:has|have) been (?:recorded|added) (?:in|to) (?:the|your) record\b/i, didIt("记录", "的|在附|显示", "(?:经|为您|为你|帮您|帮你|将|把)+")],
  ["export", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?exported\b/i, didIt("导出", "的")],
];

/** What the answer says it did. A sentence with a citation is about the document. */
export function claimedAction(answer: string): AskedAction | null {
  const own = answer.split(/(?<=[。！？!?\n])|(?<=\.)\s+/).filter((s) => !/[〔《]/.test(s)).join("");
  return CLAIMS.find(([, english, chinese]) => english.test(own) || chinese.test(own))?.[0] ?? null;
}

/** What a tool's result did, where it did it. */
export function doneBy(result: unknown): AskedAction | null {
  const { toolName, output } = (result ?? {}) as { toolName?: string; output?: Record<string, unknown> };
  if (!output || typeof output !== "object") return null;
  // Words lit are gone at the next look: `highlighted` is no mark.
  if (toolName === "show") return Number(output.marked) > 0 ? "mark" : null;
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
