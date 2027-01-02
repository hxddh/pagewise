/**
 * What a run is to do beside answering: words marked, a finding recorded, a file exported, or a mark or an entry taken
 * back (58.0). Whether the reader asked for it is for the model to say (60.0): rules that read it out of their words missed
 * 24 requests of 57, and took 20 questions of 46 for one. Here is only whether the words could name one, what the answer
 * says was done, and what a tool's result did (`run-actions.ts`).
 */
export type AskedAction = "mark" | "record" | "export" | "unmark" | "withdraw";

export const INVERSE: Partial<Record<AskedAction, AskedAction>> = { mark: "unmark", unmark: "mark", record: "withdraw", withdraw: "record" };

/** The reader's own words: not the passage over the question, nor what stands in quotation marks. */
const ownWords = (text: string) => text.replace(/^>.*$/gm, "").replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/g, "it").trim();

export type Named = "mark" | "record" | "export" | "undo";
/** What was done of each, as a call says it. */
export const DONE_AS: Record<Named, readonly AskedAction[]> = { mark: ["mark"], record: ["record"], export: ["export"], undo: ["unmark", "withdraw"] };
/** Words that may name an action, and often name something else. A note is put on a mark (61.0). */
const NAMES: ReadonlyArray<readonly [Named, string]> = [
  ["undo", String.raw`\bun(?:do|-?mark|-?highlight)|\b(?:remov|delet|eras|clear|withdraw|retract)|\bget rid of|\btake\b.*\b(?:back|off|away)\b|撤[销回掉]|取消|去[掉除]|清[除掉空]|删|移除|[擦抹]掉|不要了`],
  ["mark", String.raw`\b(?:highlight|underlin|flag)|\bmark(?:s|ed|ing)?\b|(?<![招投中商指目坐达])标(?![的准题书识签价段])|高亮|(?<![计规策])划(?!分|转|拨)|圈|画|批注|[加写贴留做][^的]{0,4}(?:备注|注释|便签)|\bannotat|\bbookmark\s+(?:this|that|it|the|page)\b|\b(?:put|add|leave|attach|make)\b.*\b(?:an?|another)\s+(?:\w+\s+)?(?:note|comment|box)\b`],
  ["record", String.raw`\brecord|\b(?:note|write|jot)\b.*\bdown\b|\bnote of\b|(?<!登|忘|标|笔)记(?!得|者)|[存写录放][入到进]|收藏(?![品家馆])|\b(?:save|keep)\s+(?:this|that|these|those)\b(?!.*\b(?:as|pdf|file)\b)|\b(?:to|in)\s+(?:my|the)\s+(?:notes|record)\b`],
  ["export", String.raw`\bexport|\b(?:save|download)\b.*\b(?:as|pdf|file)\b|导出|[另保]存[为成]|下载[为成到下]|生成[^的]{0,6}(?:PDF|文件)`],
];
/** What an export is of, which is not asked for beside it: "export the record", 把标注导出 (62.0). */
const NOTES = String.raw`(?:(?:the|my|your|our|all|these|those|this|of|assistant['’]s)\s+)*(?:records?|highlights|marks|notes|annotations|bookmarks|(?:highlighted|marked|recorded)\s+\w+)\b`;
const NOTES_ZH = "(?:记录|标注|标记|高亮|批注|划线|笔记)";
const LIST_ZH = `${NOTES_ZH}(?:\\s*(?:[和及与、]|以及)\\s*${NOTES_ZH})*`;
const EXPORTED = new RegExp(
  String.raw`(\b(?:export|save|download)\s+)${NOTES}(?:(?:,|\s+and|\s+or)\s+${NOTES})*|((?:导出|下载)(?:全部|所有|我的|这些|本文|当前|一下|的){0,3})${LIST_ZH}(?![了过](?!的))|[把将]?(?:全部|所有|我的|这些|的){0,3}${LIST_ZH}(?:都|全部)?((?:导出|下载|[另保]存[为成]))`,
  "gi",
);

/** "The same for clause 10": a request only after one. */
const AGAIN = /\b(?:same|again|likewise|as well|too)\b|同样|一样|照|也.{0,2}这[样么]|再[来做]/i;

/** Not to do it: before the name, or right after it. A request that has a "not" in it may be taken for one, and is then only not followed up. */
const NOT = String.raw`(?:\b(?:not|never|no(?!-)|nothing|none|neither|nor|without|avoid|refrain|skip|stop|rather|hold off|dont|(?:leave|keep) (?:the|those|these|your|my|them|it|all))\b|n['’]t\b(?! forget)|(?<!n['’]t |not )\bforget)`;
const NOT_AFTER = String.raw`(?:\w*\s+(?:nothing|none|no(?!-)|neither)\b|.*\bmyself\b)`;
// 不 and 免 open the names of clauses too: 标出免责条款, 高亮不可抗力条款 were taken for refusals (61.0).
const NOT_ZH = "(?:(?<![分特区级类个])别(?![的人忘])|(?<!能)不(?=[要用必需须想许准得能应再做去给把将帮急劳]|希望|喜欢|(?:标|高亮|划|圈|画|记|导出|保存|收藏|批注))|勿|免(?=得|了)|没(?!错)|无[需须]|停止|禁止|暂|谁[让叫]|自己|保留|留着)";
/** What is said no to after its name ends on the no: 标注就不用了. */
const NOT_AFTER_ZH = "(?:不(?:用|必|要|需要?|行|喜欢)|没有?必要|免|算|别)[了吧]*$";
/** Nothing more said than no. */
const ALL_OFF = /\bnever ?mind\b|算了|^(?:please\s+)?(?:do(?:n['’]t| not)|stop)(?: (?:that|it|please))?$|^(?:请|先|都)*(?:不要|不用|不必|别)了?$/i;

const clausesOf = (words: string) => ownWords(words).split(/[，,。；;：:—!?！？\n]|\.(?=\s|$)|\b(?:but|just|then|instead)\b|然后|但/i).map((s) => s.trim()).filter(Boolean);

/** Whether a clause says not to do what `name` names. */
function refuses(clause: string, name: string): boolean {
  if (!/\p{Script=Han}/u.test(clause)) return new RegExp(`${NOT}.*(?:${name})|(?:${name})${NOT_AFTER}`, "i").test(clause);
  // What stands between 把 and the verb is what it is done to: 把不合理的条款标出来.
  const bare = clause.replace(/能不能|可不可以|要不要/g, "").replace(new RegExp(`[把将].*?(?=${name})`, "i"), "");
  return new RegExp(`${NOT_ZH}[^的]*(?:${name})|(?:${name})[^的]*${NOT_AFTER_ZH}`, "i").test(bare);
}

/** A question, which may be about marks and records, and not a request put as one: "can you…", "what about…", 能不能. */
const QUESTION = /^(?:and |so |but )?(?:what|which|who|whose|when|where|why|how|does|do|did|is|are|was|were|has|have)\b(?! about\b| don['’]t you\b)|^(?!.*(?:请|帮|把|给我|麻烦|能不能|能否|可不可以|可以.*吗|标出|标注|标一|导出|收藏)).*(?:什么|多少|哪|谁|为何|怎么|怎样|如何|是否|是不是|有没有|多久|几[个条年月天次]|吗$)|^(?:哪|有没有|是否|为什么|什么)(?!.*(?:请|帮|把|给我|麻烦|标出)).*[过了的]$|[注亮存录出藏][过了](?:什么|哪|多少|几|吗|没)/i;

/** What `words` name to be done, which of it they ask for outright, and which they say not to do. */
function readWords(words: string, again: boolean): Record<"named" | "asked" | "refused", Set<Named>> {
  const [named, asked, refused] = [new Set<Named>(), new Set<Named>(), new Set<Named>()];
  let no = false;
  for (const clause of clausesOf(words)) {
    if (ALL_OFF.test(clause)) return { named: new Set(), asked: new Set(), refused: new Set(NAMES.map(([action]) => action)) };
    const bare = clause.replace(EXPORTED, (_, ...verbs: Array<string | undefined>) => verbs.slice(0, 3).join(""));
    const here = NAMES.filter(([, name]) => new RegExp(name, "i").test(bare));
    const not = here.filter(([, name]) => (no && /\bn?or\b|或/i.test(clause)) || refuses(bare, name));
    no = not.length > 0;
    for (const [action] of not) refused.add(action);
    // "Remove the marks" asks for no mark.
    const [first] = here;
    for (const [action] of first?.[0] === "undo" ? [first] : here) {
      named.add(action);
      if (!QUESTION.test(clause)) asked.add(action);
    }
    if (again && here.length === 0 && AGAIN.test(clause) && !new RegExp(`${NOT}|${NOT_ZH}`, "i").test(clause)) named.add("mark").add("record");
  }
  return { named, asked, refused };
}

/**
 * The actions the reader's words may ask for. Said not to, a thing is not in it, whatever else they say of it: a refusal
 * is never followed by asking the model whether it was a request. `again` and `undo`: there is something done, to do again or take back.
 */
export function mayAskFor(words: string, { again = false, undo = true } = {}): Named[] {
  const { named, refused } = readWords(words, again);
  return [...named].filter((a) => !refused.has(a) && (undo || a !== "undo"));
}

/**
 * What the reader has asked for by name (61.0), after `words`: `before` was still to be done when they said them. Kept to
 * what is surely a request, for it is told as one: "which records must be kept?" names an action too.
 */
export function stillAsked(before: readonly Named[], words: string): Named[] {
  const { asked, refused } = readWords(words, false);
  return [...new Set([...before, ...asked])].filter((a) => !refused.has(a));
}

// Chinese says a thing is done with 已 before the verb or 了 after it. "我建议标注", "我会导出" and "我没有标注" say it is not.
const NOT_YET = "建议|可以|可供|您可|你可|如需|如果|需要|想要?|打算|准备|尚未|没有?|并未|未能|无法|是否|会在|不会|将会";
const LED = "(?:经|为您|为你|帮您|帮你|将|把)*";
const TOOK_BACK = "撤[销回]|取消|清除|去掉|删除|移除";
const didIt = (verb: string, notAfter: string, led = LED, never = NOT_YET) => {
  const between = `(?:${led}(?:(?!${never})[^。\\n]){0,16}?)?`;
  return new RegExp(`(?:^|[，,。！!\\n]\\s*(?:并且?)?|我|并|均|都)已${between}(?:${verb})(?!${notAfter})|我(?!们)${between}(?:${verb})(?:出来|下来|好|完)?了`, "i");
};

const CLAIMS: ReadonlyArray<readonly [AskedAction, RegExp, RegExp]> = [
  ["unmark", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?(?:removed|cleared|undone|deleted|taken\s+(?:off|away))\b[^.\n]{0,40}\b(?:marks?|highlight\w*)\b|\b(?:marks?|highlights?)\b[^.\n]{0,24}\b(?:have been|are now|were)\s+(?:removed|cleared|undone)\b/i, didIt(`(?:${TOOK_BACK})[^。\\n]{0,16}(?:标[注记]|高亮)|(?:标[注记]|高亮)[^。\\n]{0,6}(?:${TOOK_BACK})`, "的")],
  ["withdraw", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?(?:withdrawn|removed|deleted|struck)\b[^.\n]{0,40}\b(?:entry|entries|finding|record)\b/i, didIt(`(?:${TOOK_BACK})[^。\\n]{0,16}(?:记录|条目)|(?:记录|条目)[^。\\n]{0,6}(?:${TOOK_BACK})`, "的")],
  ["mark", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?(?:highlighted|marked)\b|\b(?:have been|(?:is|are) now) (?:highlighted|marked)\b(?!\s+(?:with|by|for|as)\b)|已经?(?:全部)?(?:标出|标注|高亮)(?=[。！!]|$)/i, didIt("标出|标注|标记|高亮", "的", LED, `${NOT_YET}|${TOOK_BACK}`)],
  ["record", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?(?:recorded|noted down|added [^.\n]{0,60} to (?:the|your) record)\b|\b(?:has|have) been (?:recorded|added) (?:in|to) (?:the|your) record\b/i, didIt("记录", `的|在附|显示|[^。\\n]{0,6}(?:${TOOK_BACK})`, "(?:经|为您|为你|帮您|帮你|将|把)+", `${NOT_YET}|${TOOK_BACK}`)],
  ["export", /\bI(?:['’]ve| have)?\s+(?:now\s+|also\s+)?exported\b/i, didIt("导出", "的")],
];

/** What the answer says it did, where `not` says of the words it says it in that it is not so. A sentence with a citation is about the document. */
export function claimedActions(answer: string, not: (action: AskedAction, said: string) => boolean = () => true): AskedAction[] {
  const own = answer.split(/(?<=[。！？!?\n])|(?<=\.)\s+/).filter((s) => !/[〔《]/.test(s));
  return CLAIMS.filter(([action, english, chinese]) => {
    const says = (s: string) => english.test(s) || chinese.test(s);
    const said = own.filter(says);
    // Put over two sentences, it is in neither.
    return (said.length > 0 || !says(own.join("")) ? said : [own.join("")]).some((s) => not(action, s));
  }).map(([action]) => action);
}

/** What a tool's result did, where it did it. */
export function doneBy(result: unknown): AskedAction | null {
  const { toolName, output } = (result ?? {}) as { toolName?: string; output?: Record<string, unknown> };
  if (!output || typeof output !== "object") return null;
  // Words lit are gone at the next look: `highlighted` is no mark.
  if (toolName === "show") return Number(output.marked) > 0 ? "mark" : Number(output.unmarked) > 0 ? "unmark" : null;
  if (toolName === "record") return output.withdrawn ? "withdraw" : output.recorded === true || output.reason === "already recorded" ? "record" : null;
  // Whatever came of it, the reader had the dialog or the tool's own word on it.
  if (toolName === "export") return "export";
  return null;
}

/** What a call set out to do, whatever came of it. */
export function triedBy(call: unknown): AskedAction | null {
  const { toolName, input } = (call ?? {}) as { toolName?: string; input?: { marks?: unknown; unmark?: unknown; op?: unknown } };
  if (toolName === "show") return input?.unmark ? "unmark" : input?.marks ? "mark" : null;
  return toolName === "record" ? (input?.op === "withdraw" ? "withdraw" : "record") : null;
}

/** Sent once, after an answer to words that may have asked for something, where nothing was done: the model knows whether they did. */
export const ACTION_NOTE =
  "Action check — nothing was marked, recorded, exported or taken back. If the reader asked for that, call the tool now: show with `marks` " +
  "(each with its page and exact words; a clause's number is not its page) or `unmark`: true, record (`op`: \"withdraw\" takes an entry back), or export; " +
  "then say in one sentence, in the reader's language, what was done. Do only what they asked for. If they did not ask, reply only 〔—〕. Do not repeat your answer.";
