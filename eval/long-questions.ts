/**
 * Lookups in the long documents (38.0): `eval/corpus/long/`, fetched by
 * `npm run eval:fetch`. A query is what a model would type, in a reader's
 * words; the answer is wording on the page, and the right page is found from
 * it, as in `search.eval.ts`.
 *
 * Kept out of `QUESTIONS`: that set is the live baseline, and its documents are
 * the short corpus.
 */
import type { Question } from "./questions";

type Spec = Omit<Question, "id" | "kind">;

const SPECS: Spec[] = [
  { doc: "rfc9110", query: "which methods are read-only safe", question: "Which request methods count as safe?", answer: "if their defined semantics are essentially read-only" },
  { doc: "rfc9110", query: "repeating the same request has the same effect", question: "What does idempotent mean for a method?", answer: "the intended effect on the server of multiple identical requests with that method is the same as the effect for a single such request" },
  { doc: "rfc9110", query: "minimum URI length to support", question: "How long a URI should every implementation support?", answer: "8000 octets in protocol elements" },
  { doc: "rfc9110", query: "status code when request body is too big", question: "Which status code says the request body is too large?", answer: "The 413 (Content Too Large) status code indicates" },
  { doc: "rfc9110", query: "status for a resource that was permanently removed", question: "What status code means a resource is permanently gone?", answer: "The 410 (Gone) status code indicates" },
  { doc: "rfc9110", query: "server overloaded or down for maintenance", question: "What does a server answer when it is overloaded?", answer: "due to a temporary overload or scheduled maintenance" },
  { doc: "rfc9110", query: "limit how many proxies forward a request", question: "How can a client stop a request being forwarded endlessly?", answer: "to limit the number of times that the request is forwarded by proxies" },
  { doc: "rfc9110", query: "method that echoes the request back", question: "Which method echoes the request back?", answer: "application-level loop-back of the request message" },
  { doc: "rfc9110", query: "tunnel through a proxy", question: "How does a client open a tunnel through a proxy?", answer: "establish a tunnel to the destination origin server" },
  { doc: "rfc9110", query: "referer spelling", question: "Why is Referer spelled that way?", answer: "though the field name is misspelled" },
  { doc: "rfc9110", query: "418 teapot joke", question: "What happened to status code 418?", answer: "which has been deployed as a joke often enough" },
  { doc: "rfc9110", query: "preferred language of the response", question: "How does a browser ask for a response in a given language?", answer: "to indicate the set of natural languages that are preferred in the response" },
  { doc: "rfc9110", query: "header giving body size in bytes", question: "Which header gives the size of the body?", answer: "data length as a decimal non-negative integer number of octets" },
  { doc: "rfc9110", query: "not modified cached copy still valid", question: "When does a server answer 304?", answer: "if it were not for the fact that the condition evaluated to false" },
  { doc: "rfc9110", query: "strong versus weak validators", question: "What is the difference between strong and weak validators?", answer: "Weak validators are easy to generate but are far less useful for comparisons" },
  { doc: "rfc9110", query: "header listing supported methods", question: "Which header lists the methods a resource supports?", answer: "lists the set of methods advertised as supported by the target resource" },
  { doc: "rfc9110", query: "when the message was created timestamp", question: "Which header says when a message was sent?", answer: "represents the date and time at which the message was originated" },

  // One term, as a model often types it: the exact phrase is on many pages, the table of contents first.
  { doc: "rfc9110", query: "ETag", question: "What is the ETag header?", answer: "field in a response provides the current entity tag" },
  { doc: "rfc9110", query: "Vary", question: "What does the Vary header do?", answer: "header field in a response describes what parts of a request message" },
  { doc: "rfc9110", query: "If-None-Match", question: "What does If-None-Match do?", answer: "header field makes the request method conditional on a recipient cache or origin server either not having any current representation" },
  { doc: "rfc9110", query: "Retry-After", question: "What does Retry-After look like?", answer: "Retry-After: 120" },
  { doc: "sanguo-1-24", query: "禰衡", question: "禰衡是誰？", answer: "吾友禰衡，字正平，其才十倍於我" },
  { doc: "sanguo-1-24", query: "白門樓", question: "白門樓發生了什麼？", answer: "白門樓呂布殞命" },

  { doc: "sanguo-1-24", query: "桃園結義 誓詞", question: "劉關張桃園結義時發了什麼誓？", answer: "不求同年同月同日生" },
  { doc: "sanguo-1-24", query: "曹操 殺呂伯奢 說", question: "曹操殺了呂伯奢後說了什麼？", answer: "寧教我負天下人" },
  { doc: "sanguo-1-24", query: "曹操 借刀 刺殺董卓", question: "曹操拿什麼刀去刺董卓？", answer: "聞司徒有七星寶刀一口" },
  { doc: "sanguo-1-24", query: "曹操 劉備 天下英雄", question: "曹操煮酒論英雄時對劉備說了什麼？", answer: "今天下英雄，惟使君與操耳" },
  { doc: "sanguo-1-24", query: "曹操 馬踏麥田 軍法", question: "曹操的馬踏壞麥田後怎麼處置自己？", answer: "乃以劍割自己之髮" },
  { doc: "sanguo-1-24", query: "李肅 說呂布 赤兔馬", question: "李肅用什麼說動呂布背叛丁原？", answer: "某聞主公有名馬一匹" },
  { doc: "sanguo-1-24", query: "貂蟬 王允府中 身份", question: "貂蟬是什麼人？", answer: "乃府中歌伎貂蟬也" },
  { doc: "sanguo-1-24", query: "太史慈 救 孔融", question: "太史慈為什麼去救孔融？", answer: "原來孔融與太史慈" },
  { doc: "sanguo-1-24", query: "孔融 推薦 禰衡", question: "孔融怎樣推薦禰衡？", answer: "吾友禰衡，字正平，其才十倍於我" },
  { doc: "sanguo-1-24", query: "吉平 醫生 董承", question: "吉平是什麼人？", answer: "人皆呼為吉平，當時名醫也" },
  { doc: "sanguo-1-24", query: "傳國玉璽 丟失", question: "傳國玉璽是什麼時候不見的？", answer: "不見了傳國玉璽" },
  { doc: "sanguo-1-24", query: "呂布 射戟 罷兵", question: "呂布轅門射戟時立了什麼約？", answer: "吾若一箭射中戟上小枝" },
  { doc: "sanguo-1-24", query: "王允 之死 跳樓", question: "王允是怎麼死的？", answer: "允自宣平門樓上跳下樓去" },
  { doc: "sanguo-1-24", query: "張飛 鞭打督郵", question: "張飛怎麼對待督郵？", answer: "直到縣前馬樁上縛住" },
];

export const LONG_QUESTIONS: Question[] = SPECS.map((s, i) => ({ ...s, kind: "lookup", id: `${s.doc}/long-${i + 1}` }));
