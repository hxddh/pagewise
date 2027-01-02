import { tokenize } from "./ranked-search";

/** What a follow-up is made of, and how an answer is to be put: words no page is found by. */
const FOLLOW_UP =
  /\b(?:why|ok(?:ay)?|yes|no|sure|thanks?|please|sorry|and|but|more|else|again|too|same|another|other|others|next|previous|last|first|second|third|former|latter|ones?|two|both|things?|parts?|points?|this|that|explain|elaborate|tell|say|said|shows?|means?|meant|thinks?|wrong|right|instead|actually|really|short(?:er|ly)?|brief(?:ly)?|simpl[ey]r?|plain(?:ly)?|longer|details?|detailed|words?|sentences?|examples?|answer|question|english|chinese|continue|go on|look|see|here|there|just|only|do)\b|[这那它其][个些里份张句段]?|第?[一二三四五六七八九十两几\d]+[个点种页段句]|上一|下一|前者|后者|最后|前面|后面|刚才|另外|其他|还有|继续|详细|具体|简单|简短|解释|说明|翻译|总结|意思|理解|回答|中文|英文|例子|举例|不对|错了|本页|当前页|页|再|更|说|讲|看|请|你|我|好|短|长|点/gi;
const QUESTION_ZH = /什么时候|什么|一下|为什么|为何|怎么样?|怎样|如何|哪[里儿些个]|多少|有没有|能不能|可以|是不是|是否|吗|呢|吧|了|的|是|在|有|也|都|对|就|要/g;

/** "And the tenant?", 那乙方呢？: what is asked of them was said in the question before (61.0). */
const LEANS_BACK = /^\s*(?:(?:and|but|or|so|what (?:about|if)|how about|(?:the )?same for)\b|那么?(?![个些天时年种])|如果|换成)|呢\s*[?？]?\s*$/i;
const MAX_LEANING = 40;

/** `words` with the question they lean on, `before`, for what they name themselves is not what is asked. */
export function inContext(words: string, before: string): string {
  return before && words.length <= MAX_LEANING && LEANS_BACK.test(words) ? `${before} ${words}` : words;
}

/** Whether words name anything to look for. "And the second one?" does not: what they are about was said before. */
export function hasContentWords(words: string): boolean {
  const rest = words.replace(FOLLOW_UP, " ").replace(QUESTION_ZH, " ");
  // One Chinese character alone is the rest of a word, and a figure alone is anything's.
  return tokenize(rest).some((t) => (/\p{Script=Han}/u.test(t) ? t.length > 1 : /\p{L}/u.test(t)));
}
