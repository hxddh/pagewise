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

type Named = "mark" | "record" | "export" | "undo";
/** Words that may name an action, and often name something else. */
const NAMES: ReadonlyArray<readonly [Named, string]> = [
  ["undo", String.raw`\bun(?:do|-?mark|-?highlight)|\b(?:remov|delet|eras|clear|withdraw|retract)|\bget rid of|\btake\b.*\b(?:back|off|away)\b|撤[销回掉]|取消|去[掉除]|清[除掉空]|删|移除|[擦抹]掉|不要了`],
  ["mark", String.raw`\b(?:highlight|underlin|flag)|\bmark(?:s|ed|ing)?\b|(?<![招投中商指目坐达])标(?![的准题书识签价段])|高亮|(?<![计规策])划(?!分|转|拨)|圈|画`],
  ["record", String.raw`\brecord|\b(?:note|write|jot)\b.*\bdown\b|\bnote of\b|(?<!登|忘|标|笔)记(?!得|者)|[存写录][入到进]`],
  ["export", String.raw`\bexport|\bsave\b.*\b(?:as|pdf|file)\b|导出|[另保]存[为成]`],
];
/** "The same for clause 10": a request only after one. */
const AGAIN = /\b(?:same|again|likewise|as well|too)\b|同样|一样|照|也.{0,2}这[样么]|再[来做]/i;

/** Not to do it: before the name, or right after it. A request that has a "not" in it may be taken for one, and is then only not followed up. */
const NOT = String.raw`(?:\b(?:not|never|no(?!-)|nothing|none|neither|nor|without|avoid|refrain|skip|stop|rather|hold off|dont|(?:leave|keep) (?:the|those|these|your|my|them|it|all))\b|n['’]t\b(?! forget)|(?<!n['’]t |not )\bforget)`;
const NOT_AFTER = String.raw`(?:\w*\s+(?:nothing|none|no(?!-)|neither)\b|.*\bmyself\b)`;
const NOT_ZH = "(?:(?<![分特区级类个])别(?![的人忘])|不(?![忘妨对错]|好意思)|勿|免|没(?!错)|无[需须]|停止|禁止|暂|谁[让叫]|自己|保留|留着)";
/** Nothing more said than no. */
const ALL_OFF = /\bnever ?mind\b|算了|^(?:please\s+)?(?:do(?:n['’]t| not)|stop)(?: (?:that|it|please))?$|^(?:请|先|都)*(?:不要|不用|不必|别)了?$/i;

const clausesOf = (words: string) => ownWords(words).split(/[，,。；;：:—!?！？\n]|\.(?=\s|$)|\b(?:but|just|then|instead)\b|然后|但/i).map((s) => s.trim()).filter(Boolean);

/** Whether a clause says not to do what `name` names. */
function refuses(clause: string, name: string): boolean {
  if (!/\p{Script=Han}/u.test(clause)) return new RegExp(`${NOT}.*(?:${name})|(?:${name})${NOT_AFTER}`, "i").test(clause);
  // What stands between 把 and the verb is what it is done to: 把不合理的条款标出来.
  const bare = clause.replace(/能不能|可不可以|要不要/g, "").replace(new RegExp(`[把将].*?(?=${name})`, "i"), "");
  return new RegExp(`${NOT_ZH}[^的]*(?:${name})|(?:${name})[^的]*${NOT_ZH}[^的]*$`, "i").test(bare);
}

/**
 * The actions the reader's words may ask for. Said not to, a thing is not in it, whatever else they say of it: a refusal
 * is never followed by asking the model whether it was a request. `again` and `undo`: there is something done, to do again or take back.
 */
export function mayAskFor(words: string, { again = false, undo = true } = {}): Named[] {
  const named = new Set<Named>();
  const refused = new Set<Named>();
  let no = false;
  for (const clause of clausesOf(words)) {
    if (ALL_OFF.test(clause)) return [];
    const here = NAMES.filter(([, name]) => new RegExp(name, "i").test(clause));
    const not = here.filter(([, name]) => (no && /\bn?or\b|或/i.test(clause)) || refuses(clause, name));
    no = not.length > 0;
    for (const [action] of not) refused.add(action);
    // "Remove the marks" asks for no mark.
    const [first] = here;
    for (const [action] of first?.[0] === "undo" ? [first] : here) named.add(action);
    if (again && here.length === 0 && AGAIN.test(clause) && !new RegExp(`${NOT}|${NOT_ZH}`, "i").test(clause)) named.add("mark").add("record");
  }
  return [...named].filter((a) => !refused.has(a) && (undo || a !== "undo"));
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

/** What the answer says it did. A sentence with a citation is about the document. */
export function claimedActions(answer: string): AskedAction[] {
  const own = answer.split(/(?<=[。！？!?\n])|(?<=\.)\s+/).filter((s) => !/[〔《]/.test(s)).join("");
  return CLAIMS.filter(([, english, chinese]) => english.test(own) || chinese.test(own)).map(([action]) => action);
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
