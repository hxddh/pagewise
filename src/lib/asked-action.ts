/**
 * What the reader asked to have done — words marked, a finding recorded, a file exported, or a mark or an entry taken
 * back — and what the answer says it did (58.0). Read clause by clause (59.0): a request is a clause that begins with
 * its verb, so a question about marks, and what a document says of records, are none without a rule that says so.
 * Whether it was done is not read here but from the tools' results and the stores (`run-actions.ts`).
 */
export type AskedAction = "mark" | "record" | "export" | "unmark" | "withdraw";

export const INVERSE: Partial<Record<AskedAction, AskedAction>> = { mark: "unmark", unmark: "mark", record: "withdraw", withdraw: "record" };

/** The reader's own words: not the passage over the question, a checklist's items, nor what stands in quotation marks. */
const ownWords = (text: string) => text.replace(/^(?:>|\d+\. \[).*$/gm, "").replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/g, "it").trim();

// ---- English

/** What may stand before the verb of a request: "could you please also", "in section 3", "if so". */
const LEAD =
  /^(?:(?:and|but|then|also|so|now|next|finally|first|please|kindly|just|ok(?:ay)?|hey|hi|if (?:so|any|there (?:is|are) (?:one|any|some))|can|could|would|will|you|i(?:['’]d| would) (?:like|love)|i (?:want|need)|help|me|to|let['’]s|go ahead and|make sure|remember|don['’]?t forget|do not forget|try|(?:on|in|from|for) (?:pages?|sections?|clauses?|articles?|chapters?|tables?|parts?|p\.?)\s*[\w.–-]+)\b[\s,]*)*/i;
const PLACE = "(?:sections?|clauses?|articles?|pages?|paragraphs?|chapters?|tables?|parts?)";
const DOING: ReadonlyArray<readonly [AskedAction, RegExp]> = [
  ["export", /^export\s+(?:the|this|that|my|an?|it|all|your|as|to|everything|annotated)\b|^save\s.{0,40}\bas\s+(?:an?\s+)?(?:pdf|file|report)/i],
  // "Mark Twain wrote" is no request, "Mark Section 5" is.
  ["mark", /^(?:[Hh]ighlight|[Uu]nderline|[Ff]lag)\s+(?!(?:is|was|means?)\b)|^[Mm]ark\s+(?:(?:up|out|down)\s+)?(?:[a-z\d]|(?:Section|Clause|Article|Page|Paragraph|Chapter|Table|Part)\b)/],
  ["mark", /^(?:add|put|leave|place|draw)\s+(?:an?\s+|some\s+|the\s+)?(?:highlights?|marks?|underlines?)\b/i],
  ["record", /^(?:record|(?:note|write|jot)\s+down)\s+(?:the|this|that|these|those|it|them|what|which|where|your|all|every|each|any|both|my|its|key|main|important|findings?|conclusions?)\b|^(?:make|take)\s+(?:a\s+)?note\s+of\b|^(?:add|keep|save|put)\s.{0,60}\b(?:to|in)\s+(?:the|my|your)\s+record\b/i],
];
/** "Have it highlighted", not "have you highlighted it", nor "has it been"; and not "I need the highlighted clause explained". */
const WANTED_DONE = new RegExp(
  "^(?:(?:please|can you|could you)\\s+)?(?:i(?:['’]d like| want| need)|have(?!\\s+(?:you|we|i|they)\\b)|get)\\b(?!.*\\bbeen\\b).{1,60}\\b(?<!\\b(?:you|we|i|they|the|an?|my|your|all|any|every|each|what(?:['’]s| is)?)\\s+)" +
    "(highlighted|marked|underlined|recorded|exported)(?=\\s*(?:$|[^\\w\\s-])|\\s+(?:in|for|to|as|on|at|with|and|or|too|also|please|now|first|again|instead|so|before)\\b)", "i");
/** A clause that says not to: "I want no clauses highlighted", "highlight nothing", "I'd rather not have it marked". */
const REFUSED = new RegExp(
  "^(?:i(?:['’]d)?\\s+)?(?:(?:would\\s+)?(?:rather|prefer)\\s+)?(?:never|not|need(?:n['’]?t| not)|avoid|refrain|skip|no(?!-)|nothing|none|neither)\\b" +
    "|^(?:have|get|keep|highlight|mark|underline|flag|record|export|note\\s+down)\\s+(?:nothing|none|no(?!-)|neither)\\b", "i");
const UNDOING = /^(?:undo|remove|clear|delete|erase|un-?mark|un-?highlight|drop|get rid of|withdraw|retract|take\s+(?:back|off|away)|take\s.*\b(?:back|off|away))\b/i;
const OF_MARKS = /\b(?:un-?)?(?:mark(?:s|ed)?|highlight(?:s|ed|ing)?|underlin\w*)\b|标(?!的?[额物]|的是|准|书|题)|高亮|划线/i;
const OF_RECORD = /\b(?:record(?:ed|s)?|entry|entries|findings?|noted?)\b|记录|条目|记的|记下/i;
/** "Undo that", "撤销刚才的操作": what was done last. */
const LAST_DONE = /^(?:undo|take back|take (?:that|it|them|those) back|remove (?:it|them|those|these|that))(?:\s+(?:that|it|this|them|those|these|again|please|all|last|the|step|change|action))*\W*$|^(?:撤销|取消|撤回)(?:掉|刚才|刚刚|上一?步|所有|全部|操作|它们?|这个|那个|一下|吧|的)*\W*$/i;
const AGAIN = new RegExp(`^(?:do|repeat|apply)\\s+(?:that|this|it|the same(?: thing)?|likewise)\\b|^(?:the\\s+)?same\\s+(?:for|with|on|in|thing|again)\\b|^(?:again|likewise)\\s+(?:for|on|in|with)\\b|^${PLACE}\\s*[\\w.]+\\s*(?:too|as well)\\W*$`, "i");
/** A sentence that asks, not one that tells to do. */
const QUESTION = /^(?:who|whom|whose|what|when|where|which|why|how|is|are|was|were|do|does|did|has|have|had|should|shall|must|may)\b(?<!\bdo(?= (?:that|this|it|the same)\b))/i;
/** After "and" a verb is a request only where the sentence began with one: "the vendor shall keep logs and record the calls" is not. */
const COMMAND = /^(?:find|look|search|check|review|read|go|tell|show|give|list|explain|summari[sz]e|compare|identify|extract|translate|analy[sz]e|see|pick|get|work|describe|outline|locate|highlight|underline|flag|mark|record|note|write|export|save|add|remove|clear|undo|delete|answer|correct|fix|quote)\b/i;

// ---- Chinese

const LEAD_ZH = /^(?:麻烦|劳驾|请|你|您|也|都|全部|直接|可不可以|可以|可否|能否|能不能|能|帮我|给我|替我|帮忙|重点|一并|统一|逐[一条]|分别|如果有的话|如果有|如有|若有|有的话|我想让你|我想|我要你|记得|先|再|就|那么|那|好的?|现在|第[^，。的]{1,8}?[页章节条款](?:[里中上内])?|在[^，。？?]{1,20}?[页章节里中上内])*/;
const VERB_ZH: ReadonlyArray<readonly [AskedAction, string]> = [
  ["export", "导出(?!的|了|过程|公式|条件|式|关系)"],
  ["mark", "(?:标(?:出来|出|给我|注|记|上|红|黄|亮|一下)|高亮|[划圈](?:出来|出|上|线|一下)|画(?:出来|出|线)|做(?:个|上)?标[注记])(?!来?的|了|规范|方法|方式|说明|在哪)"],
  ["record", "(?:记录(?:下来|一下|在案|到|进|$)|记(?:下来|下|到|进|一笔)|(?:存|写|录|加)[入到进].{0,4}记录)(?!的|了)"],
];
/** After 请, or after 并 and 然后, 记录 is a verb whatever follows. */
const RECORDS_ZH = /^记录(?!的|里|中|了|显示|保存|要求)/;
const RECORDS_THIS = /^记录(?:这|该|第|以[上下]|关键|重要|所有)/;
const POLITE_ZH = /(?:请|帮我|给我|替我|麻烦你?)(?:也|都|全部|直接|重点|一并|逐[一条])*/;
const UNDO_ZH = "(?:撤[销回掉]|取消|去掉|去除|清除|清掉|清空|删除|删掉|移除|擦掉|抹掉|不要了)";
const AGAIN_ZH = /照(?:着)?(?:这样|此|这么|上面|做|办)|同样(?:处理|操作|做|来)|也(?:是)?(?:这样|这么|一样)(?:做|处理|来|$)|(?:一样|同上)$|再(?:做|来)一[次遍]/;
const ASKS_BACK = /[？?]$|[吗呢]$|在?哪里|什么$/;
const NOT_ZH = "(?:不(?:要|用|必|需要|想|希望|许|准|得|该|应)|无[需须]|没(?:有)?必要|没[让叫要]|谁[让叫]|(?<![要分特区级类个])别(?![忘的人])|[请切]勿|禁止|停止|暂不|免得|(?<!要)不(?=再?(?:[把将]|标[出注记]|高亮|记录|导出)))(?!忘)";
/** A clause that says not to: the refusal stands before 把 or the verb itself, or ends it. Not "把不需要付款的条款标出来", nor "把禁止行为标出来". */
const REFUSED_ZH = new RegExp(
  `^[^把将]*?(?:${NOT_ZH}[^把将的]*把|(?:不要|不用|不必|[请切]勿|无需|(?<![要分特区级类个])别)(?!忘)[^把将的]*将)` +
    `|${NOT_ZH}(?:再|也|都|全部?|一并|逐[一条]|给我|帮我|替我|你|您|去|继续|重复|被|现在|先)*(?:标|高亮|[划圈画]|记|导出|存|录)[^的]*$` +
    "|(?:标[^的]*|高亮|记录|下来|导出)(?:就|先|都|也)*(?:(?:不用|不必|免|算)了?|(?<=先)不要)吧?$",
);
/** Whose duty a document states: what follows is told, not asked for. */
const DUTY = /应当?|须|必须|负责|有权|不得|\b(?:shall|must|should|(?:has|have|is|are)\s+(?:required\s+)?to|will)\b/i;

function inChinese(clause: string, joined: boolean): AskedAction[] {
  const [bare, back] = [clause.replace(LEAD_ZH, ""), ASKS_BACK.test(clause)];
  if (REFUSED_ZH.test(clause)) return [];
  const lead = clause.slice(0, clause.length - bare.length);
  const polite = /请|帮|给我|替我|麻烦|能|可以|可否/.test(lead) || /^[把将对]/.test(bare);
  if (back && !polite && !POLITE_ZH.test(clause)) return [];
  if (new RegExp(`^${UNDO_ZH}|^[把将].{1,40}?${UNDO_ZH}|^[^？?]{1,24}?(?:都|全|全部)?${UNDO_ZH}\\W*$`).test(bare) && !/^(?:不|别)/.test(bare)) {
    if (OF_MARKS.test(bare)) return ["unmark"];
    if (OF_RECORD.test(bare)) return ["withdraw"];
  }
  const after = POLITE_ZH.exec(clause);
  const asked = after ? clause.slice(after.index + after[0].length) : "";
  const found = VERB_ZH.filter(([, verb]) =>
    new RegExp(`^(?:[把将对].{1,40}?)?${verb}`).test(bare) || (asked && new RegExp(`^(?:[把将对].{1,40}?)?${verb}`).test(asked)) || new RegExp(`^.{1,40}?(?:都|全部|全|也|一样|统统|地方|条款|内容)${verb}(?:出来|下来|一下|吧)?$`).test(bare),
  ).map(([action]) => action);
  if (found.length === 0 && (RECORDS_THIS.test(bare) || (RECORDS_ZH.test(bare) && (joined || lead.includes("请"))) || RECORDS_ZH.test(asked))) return ["record"];
  return found.slice(0, 1);
}

function inEnglish(clause: string): AskedAction[] {
  const bare = clause.replace(LEAD, "");
  if (REFUSED.test(bare)) return [];
  if (UNDOING.test(bare)) return /^un-?(?:mark|high)/i.test(bare) || OF_MARKS.test(bare) ? ["unmark"] : OF_RECORD.test(bare) ? ["withdraw"] : [];
  const passive = WANTED_DONE.exec(clause)?.[1];
  if (passive) return [/^r/i.test(passive) ? "record" : /^e/i.test(passive) ? "export" : "mark"];
  return DOING.filter(([, re]) => re.test(bare)).slice(0, 1).map(([action]) => action);
}

/** A part of a sentence at its "and"s, where what follows one can be a request. */
function joinedIn(part: string, chinese: boolean, asks: boolean): string[] {
  if (chinese) return part.split(/(?<!合)并且?|(?<!不|别|勿|不[要用必想]|不需要)再/);
  if (asks || !COMMAND.test(part.trim().replace(LEAD, ""))) return [part];
  // "Explain how they mark and record the calls": there only "and mark them" is one.
  return part.split(/\b(?:how|why)\b/i.test(part) ? /\band\b(?=\s+\w+\s+(?:it|them|those|these|each)\b)/i : /\b(?:and|but)\b/i);
}

/** What the reader asked to have done, all of it; nothing for a question. `earlier` is what they said before, for "do that again". */
export function askedActions(words: string, earlier: readonly string[] = []): AskedAction[] {
  const out = new Set<AskedAction>();
  const before = () => (earlier.length === 0 ? [] : askedActions(earlier.at(-1)!, earlier.slice(0, -1)));
  for (const sentence of ownWords(words).split(/(?<=[!?！？])|[。；;\n]+|\.(?=\s|$)/).map((s) => s.trim())) {
    const chinese = /\p{Script=Han}/u.test(sentence);
    const asks = !chinese && QUESTION.test(sentence);
    const clauses = sentence
      .split(chinese ? /[，,：:]|然后|顺便|同时|接着|另外/ : /[,:—]|\b(?:then|please)\b/i)
      .flatMap((part, i) => joinedIn(part, chinese, asks).map((clause, k) => ({ clause: clause.trim(), first: i + k === 0 })));
    const states = DUTY.test(clauses[0]!.clause) && !POLITE_ZH.test(clauses[0]!.clause) && !COMMAND.test(clauses[0]!.clause.replace(LEAD, ""));
    for (const { clause, first } of clauses) {
      if (!clause || (states && !first && !POLITE_ZH.test(clause))) continue;
      const found = chinese ? inChinese(clause, !first) : inEnglish(clause);
      const bare = clause.replace(chinese ? LEAD_ZH : LEAD, "");
      if (found.length > 0) for (const action of found) out.add(action);
      else if (LAST_DONE.test(bare)) for (const action of before().flatMap((a) => INVERSE[a] ?? [])) out.add(action);
      else if (!asks && !ASKS_BACK.test(clause) && (AGAIN.test(bare) || (AGAIN_ZH.test(clause) && !new RegExp(NOT_ZH).test(clause)))) for (const action of before()) out.add(action);
    }
  }
  return [...out];
}

const ALL_OFF = /\bnever ?mind\b|\b(?:just|only) (?:explain|answer|tell)\b|算了|(?:不要|不用|不必)了|(?:只要?|直接)(?:解释|回答|说明|告诉)/i;
/** "Don't highlight anything", up to where it goes on with something else; not "don't forget to". */
const NOT_TO =
  /\b(?:do(?:n['’]?t| not)|stop|without|no need to)\b(?!\s+(?:forget|hesitate))(?:(?!\b(?:but|just|instead|then)\b)[^.?!,;\n]){0,60}|(?<![要分特区级类个])(?:不要|不用|不必|不需要|不想|无需|别|勿|停止)(?!忘)[^，。；？?！!\n]{0,40}/gi;
const NAMED: ReadonlyArray<readonly [AskedAction, RegExp]> = [
  ["mark", /\b(?:highlight|mark|underlin)|标(?!的|准|题|书)|高亮|[划圈画]/i],
  ["record", /(?<!\b(?:the|my|your) )\brecord|(?<![标忘笔])记/i],
  ["export", /\b(?:export|sav)|导出|存/i],
];

/** What the reader's words call off, by what they name: not to do it, or not to take it back. */
function calledOff(words: string): AskedAction[] {
  const own = ownWords(words);
  if (ALL_OFF.test(own)) return ["mark", "record", "export", "unmark", "withdraw"];
  const refused = own.split(/[，,。；;：:—!?！？\n]|\.(?=\s|$)|\b(?:but|and|then)\b/i).map((s) => s.trim()).filter((s) => REFUSED_ZH.test(s) || REFUSED.test(s.replace(LEAD, "")));
  return [...(own.match(NOT_TO) ?? []), ...refused].flatMap((said) => {
    if (/\b(?:undo|remove|clear|delete|take|withdraw)/i.test(said) || new RegExp(UNDO_ZH).test(said)) return OF_MARKS.test(said) ? ["unmark"] : OF_RECORD.test(said) ? ["withdraw"] : [];
    return NAMED.filter(([, verb]) => verb.test(said)).map(([action]) => action);
  });
}

/**
 * What the reader wants done, once they have spoken while the answer was written (58.0): what they asked for and did not
 * call off. `pressing` is what their latest words ask for; only that is asked of the model again.
 */
export function wantedActions(question: string, said: readonly string[], earlier: readonly string[] = []): { wanted: AskedAction[]; pressing: AskedAction[] } {
  let wanted: AskedAction[] = [];
  let pressing: AskedAction[] = [];
  const heard = [...earlier];
  for (const words of [question, ...said]) {
    pressing = askedActions(words, heard);
    const off = [...calledOff(words), ...pressing, ...pressing.map((a) => INVERSE[a])];
    wanted = [...wanted.filter((a) => !off.includes(a)), ...pressing];
    heard.push(words);
  }
  return { wanted, pressing };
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

const CALL: Record<AskedAction, string> = {
  mark: "nothing was marked. Call show with `marks`: the places you just named, each with its page and exact words (a clause's number is not its page)",
  record: "nothing was recorded. Call record with the claim, its pages and the exact words",
  export: "nothing was exported. Call export",
  unmark: "your marks are still there. Call show with `unmark`: true, and with `marks` when only some are to go",
  withdraw: "the entry is still in the record. Call record with `op`: \"withdraw\" and its id",
};

export function notDoneMessage(actions: readonly AskedAction[]): string {
  return (
    `Action check — the reader asked for something to be done, and ${actions.map((a) => CALL[a]).join("; and ")}. ` +
    "Make the call itself; do not write it as text and do not repeat your answer. Then say in one sentence, in the reader's language, what was done."
  );
}
