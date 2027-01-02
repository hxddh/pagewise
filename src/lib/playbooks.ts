/**
 * Verified Playbooks, structured Record matrix export, Draft-from-Record
 * synthesis, and zero-key sample-document seeding (42.0).
 *
 * Every Playbook runs through PageWise's existing 6-tool agent loop and
 * deterministic verification gate (`finding-gate.ts` + `evaluateClaimAgainstPassage`),
 * so every extracted row in the matrix carries an exact page and verified quote.
 */
import {
  addFinding,
  getFindings,
  markSampleSeeded,
  findingsComplete,
  findingsLoaded,
  sampleWasSeeded,
  type Finding,
  type FindingVerdict,
} from "./finding-store";
import { csvSafeCell } from "./csv-cell";
import { fenceData, inlineData } from "./prompt-fence";
import builtinPlaybooks from "./playbooks.json";

export interface PlaybookItem {
  group: string;
  key: string;
  /** The group and key a zh-CN reader sees, and the model is asked to record (v42.1). */
  groupZh?: string;
  keyZh?: string;
  labelEn: string;
  labelZh: string;
}

/** The group and key of an item in the reader's language. */
export function localizedItem(item: PlaybookItem, locale: string): { group: string; key: string; label: string } {
  const isZh = locale === "zh-CN";
  return {
    group: isZh ? item.groupZh ?? item.group : item.group,
    key: isZh ? item.keyZh ?? item.key : item.key,
    label: isZh ? item.labelZh : item.labelEn,
  };
}

export interface Playbook {
  id: string;
  titleKey: string;
  descKey: string;
  customTitle?: string;
  items: readonly PlaybookItem[];
}

/**
 * The built-in playbooks are data (v44): `playbooks.json`, one item per line —
 * the group and key the model records under, and the label it checks, in
 * English and Chinese. Its title and description are copy, so they stay in
 * the locale files, named here where the i18n check can see them.
 */
const BUILTIN_TITLES = {
  "contract-risk": { titleKey: "playbooks.contractRisk", descKey: "playbooks.contractRiskDesc" },
  "financial-figures": { titleKey: "playbooks.financialFigures", descKey: "playbooks.financialFiguresDesc" },
  "paper-critique": { titleKey: "playbooks.paperCritique", descKey: "playbooks.paperCritiqueDesc" },
} as const;

export const BUILTIN_PLAYBOOKS: readonly Playbook[] = builtinPlaybooks.map((pb) => ({
  ...pb,
  ...BUILTIN_TITLES[pb.id as keyof typeof BUILTIN_TITLES],
}));

/** As much of one item as the model is given: a clause pasted as an item, whole. */
const MAX_ITEM_TEXT = 2_000;

/**
 * Parse a user-supplied Markdown checklist into a runnable Playbook (42.0), every item of it (61.0: past the 24th they
 * were dropped, and the list said to be complete). A long one is run in parts (`checklist-task.ts`).
 * Supports `## Group` headings and `- [ ] Item`, `- Item`, `* Item`, or `1. Item` lines.
 */
export function parseCustomPlaybook(
  markdown: string,
  customTitle?: string,
  locale = "en",
): Playbook | null {
  const lines = markdown.split(/\r?\n/);
  let currentGroup = locale === "zh-CN" ? "清单" : "Checklist";
  const items: PlaybookItem[] = [];
  const keys = new Map<string, number>();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^#{1,4}\s+(.+)$/.exec(line);
    if (heading) {
      currentGroup = heading[1]!.trim().slice(0, 48);
      continue;
    }
    const itemMatch = /^(?:[-*•]\s*(?:\[[ xX]?\]\s*)?|\d+[.)]\s+)(.+)$/.exec(line);
    const body = (itemMatch ? itemMatch[1]! : line).trim();
    if (body.length < 2) continue;
    const colon = body.match(/^([^:：]{2,40})[:：]\s*(.+)$/);
    const name = (colon ? colon[1]! : body).trim().slice(0, 48);
    // Two items that begin alike are two: one entry in the record would have settled both.
    const alike = (keys.get(`${currentGroup}\n${name.toLowerCase()}`) ?? 0) + 1;
    keys.set(`${currentGroup}\n${name.toLowerCase()}`, alike);
    const key = alike > 1 ? `${name} (${alike})` : name;
    const desc = (colon ? colon[2]! : body).trim();
    items.push({
      group: currentGroup,
      key,
      labelEn: desc,
      labelZh: desc,
    });
  }
  if (items.length === 0) return null;
  return {
    id: "custom",
    titleKey: "playbooks.customTitle",
    descKey: "playbooks.customDesc",
    customTitle: customTitle?.trim() || undefined,
    items,
  };
}

/** An item as the model is given it. */
export function itemLine(item: PlaybookItem, locale: string): string {
  const { group, key, label } = localizedItem(item, locale);
  return `[${inlineData(group, 64)}] ${inlineData(key, 80)}${locale === "zh-CN" ? "：" : ": "}${inlineData(label, MAX_ITEM_TEXT)}`;
}

/**
 * Build a cache-friendly, deterministic prompt that drives the assistant to
 * execute a Playbook and record every verified item into the Record matrix.
 */
export function buildPlaybookPrompt(playbook: Playbook, locale: string): string {
  const isZh = locale === "zh-CN";
  const lines = playbook.items.map((item, idx) => `${idx + 1}. ${itemLine(item, locale)}`);
  // A custom checklist is pasted text — often copied out of a PDF — so it is
  // fenced as data; the built-in ones are ours (v42.1).
  const checklist = playbook.id === "custom" ? fenceData(lines, locale) : lines.join("\n");

  if (isZh) {
    return [
      "请按以下核查清单对当前文档执行逐项审阅，并在确认原文后使用 `record` 工具逐条写入记录（每条填写 `group`、`key`、`verdict`（ok/risk/missing/info）、`value` 简短结论、`pages` 及精确原文 `evidence`）：",
      "",
      checklist,
      "",
      "要求：",
      "1. 先查看目录/搜索定位相关页，再精读原文；切勿凭记忆猜测数字或条款。",
      "2. 存在明显风险、例外或不利条款时将 `verdict` 标为 `risk`；文档确实未提及的项明确注明“文档未提及”。",
      "3. 最后输出一份带精确引文〔pN \"原文\"〕的结构化汇总表。",
    ].join("\n");
  }

  return [
    "Run a structured review of the open document against this checklist. For each verified item, call `record` with `group`, `key`, `verdict` (`ok` | `risk` | `missing` | `info`), concise `value`, exact `pages`, and verbatim `evidence`:",
    "",
    checklist,
    "",
    "Rules:",
    "1. Use `outline`, `search`, and `read` to verify every item directly from the text; never guess figures or terms.",
    "2. Mark material risks, carve-outs, or adverse clauses with `verdict: \"risk\"`; if an item is genuinely absent after searching, state that clearly.",
    "3. Finish with a concise Markdown summary table where every substantive cell carries a verbatim citation 〔pN \"quote\"〕.",
  ].join("\n");
}

/**
 * The Draft-from-Record prompt (v44): a short instruction over the agent's own
 * capability to list the record (`search` with `in: ["record"]` and no query),
 * which shows each entry's trust — `trustOf`, with unplaced entries placed
 * first. Until v44 the panel resolved trust itself and inlined up to 60 fenced
 * entries in two en/zh templates; the agent now reads the whole record, not
 * the first 60, and only `confirmed` / `located` entries may be stated as fact.
 */
export function buildDraftFromRecordPrompt(locale: string): string {
  return locale === "zh-CN"
    ? "请根据本文档的「记录」起草一份可直接发给团队的执行备忘录（核心结论、关键发现、风险/待确认事项、行动建议）。" +
        "先用 `search`（`in: [\"record\"]`，不带 query，按 `Next: offset` 翻页直到列完）列出全部记录。" +
        "只有可信度为 confirmed 或 located 的条目可作为事实，并在每个要点后保留页码引文〔pN \"原文\"〕；" +
        "其余条目须先重新 `read` 对应页核实，否则列入「待确认事项」并注明其状态，切勿当作已核实事实。"
    : "Draft a concise, executive-ready memo from this document's Record: Executive Summary, Key Findings, Risks / Items to Resolve, Recommended Next Steps. " +
        "First list the whole Record with `search` (`in: [\"record\"]`, no query; follow `Next: offset` until none is left). " +
        "State as fact only entries whose trust is confirmed or located, each with its page citation 〔pN \"quote\"〕. " +
        "Re-read the page of any other entry before relying on it, or list it under Items to Resolve with its trust; never present it as verified.";
}

const csvCell = csvSafeCell;

export interface RecordCsvLabels {
  group: string;
  key: string;
  verdict: string;
  value: string;
  claim: string;
  pages: string;
  evidence: string;
  status: string;
  /** The verdict words the reader sees (v42.1); the raw `risk`/`ok` when omitted. */
  verdicts?: Partial<Record<FindingVerdict, string>>;
}

export function findingsToCsv(
  rows: ReadonlyArray<{ finding: Finding; trustLabel: string }>,
  labels: RecordCsvLabels,
): string {
  const header = [
    labels.group,
    labels.key,
    labels.verdict,
    labels.value,
    labels.claim,
    labels.pages,
    labels.evidence,
    labels.status,
  ]
    .map(csvCell)
    .join(",");
  const body = rows.map(({ finding, trustLabel }) =>
    [
      finding.group ?? "",
      finding.key ?? "",
      finding.verdict ? labels.verdicts?.[finding.verdict] ?? finding.verdict : "",
      finding.value ?? "",
      finding.claim,
      finding.pages.join("; "),
      finding.evidence,
      trustLabel,
    ]
      .map(csvCell)
      .join(","),
  );
  return `\uFEFF${[header, ...body].join("\n")}\n`;
}

export function findingsToJson(rows: ReadonlyArray<{ finding: Finding; trust: string }>): string {
  return `${JSON.stringify(
    rows.map(({ finding, trust }) => ({
      id: finding.id,
      group: finding.group ?? null,
      key: finding.key ?? null,
      verdict: finding.verdict ?? null,
      value: finding.value ?? null,
      claim: finding.claim,
      pages: finding.pages,
      evidence: finding.evidence,
      trust,
      confirmed: Boolean(finding.confirmedAt),
      author: finding.origin ?? finding.author ?? "assistant",
      ...(finding.originAuthor ? { originAuthor: finding.originAuthor } : {}),
      createdAt: finding.createdAt,
    })),
    null,
    2,
  )}\n`;
}

interface SampleSeedEntry {
  pages: number[];
  group: string;
  key: string;
  groupZh: string;
  keyZh: string;
  verdict: FindingVerdict;
  value: string;
  valueZh: string;
  claimEn: string;
  claimZh: string;
  evidence: string;
}

const SAMPLE_SEED_ENTRIES: readonly SampleSeedEntry[] = [
  {
    pages: [1],
    group: "Commercial",
    key: "Delivery & Value",
    groupZh: "商务",
    keyZh: "交付与金额",
    verdict: "info",
    value: "45 days · $320,000",
    valueZh: "45 天 · 320,000 美元",
    claimEn: "Supplier delivers two digital radiography units and one workstation within 45 calendar days ($320,000 total contract value).",
    claimZh: "供应方须在合同签署后 45 个自然日内交付两套数字 X 射线系统与一台诊断工作站，合同总价 320,000 美元。",
    evidence: 'delivers two digital radiography units and one diagnostic workstation to Riverside Clinic ("Buyer") within 45 calendar days',
  },
  {
    pages: [2],
    group: "Operations",
    key: "Warranty & Uptime",
    groupZh: "运营",
    keyZh: "质保与可用率",
    verdict: "ok",
    value: "36 months / 60 months · 98.5%",
    valueZh: "36 个月 / 60 个月 · 98.5%",
    claimEn: "System warranty is 36 months (60 months for flat-panel detectors) with a 98.5% annual uptime guarantee.",
    claimZh: "整机质保 36 个月（平板探测器 60 个月），并承诺年可用率不低于 98.5%。",
    evidence: "The complete system carries a 36-month warranty from final acceptance, while flat-panel detector modules are covered for 60 months.",
  },
  {
    pages: [2],
    group: "Liability",
    key: "Liability Cap Carve-Out",
    groupZh: "责任",
    keyZh: "责任上限除外情形",
    verdict: "risk",
    value: "100% ($320,000) + uncapped privacy",
    valueZh: "100%（320,000 美元）+ 隐私违约不设上限",
    claimEn: "Aggregate liability is capped at 100% of contract value ($320,000), but confidentiality and patient data breaches are uncapped carve-outs.",
    claimZh: "累计赔偿上限为合同总价的 100%（320,000 美元），但保密与患者数据保护违约不在上限限制之内。",
    evidence: "Aggregate liability of either party under this Agreement shall not exceed 100% of the total contract value ($320,000), except for breaches of confidentiality or patient data protection.",
  },
];

function normalizeForSampleMatch(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Pre-seed three verified Playbook entries on first open of the bundled sample
 * PDF (`PageWise-Sample-Brief.pdf`) so first-time readers experience Living
 * Margin cards, clickable highlights, and the Structured Extraction Matrix
 * before configuring any API key (42.0). Verifies both the exact basename and
 * the presence of every seeded verbatim quote on its cited page so edited or
 * unrelated documents sharing a filename are never polluted.
 *
 * Once per sample, ever (v42.1): seeding is remembered under the file's
 * fingerprint, so a reader who deletes the seeded entries does not see them
 * come back on the next open. Seeds carry `origin: "sample"` — no model ran,
 * and the record says "Sample", not "Assistant".
 */
export async function seedSampleFindings(
  path: string,
  stamp: string,
  locale: string,
  pages?: ReadonlyArray<{ page: number; text: string }>,
  fingerprint?: string,
): Promise<number> {
  const baseName = path.split(/[/\\]/).pop() ?? "";
  if (!/^PageWise-Sample-Brief\.pdf$/i.test(baseName)) return 0;
  if (!pages || pages.length < 2) return 0;
  const byPage = new Map(pages.map((p) => [p.page, normalizeForSampleMatch(p.text)]));
  for (const item of SAMPLE_SEED_ENTRIES) {
    const pageText = byPage.get(item.pages[0]!) ?? "";
    if (!pageText.includes(normalizeForSampleMatch(item.evidence))) {
      return 0;
    }
  }
  // A record that could not be read is not one that was never seeded (53.0).
  if (findingsLoaded(path) && !findingsComplete(path)) return 0;
  const seedKey = fingerprint || baseName.toLowerCase();
  if (await sampleWasSeeded(seedKey)) return 0;
  if (getFindings(path).length > 0) {
    // Seeded by 42.0 already, or the reader's own work: either way, done.
    await markSampleSeeded(seedKey).catch(() => {});
    return 0;
  }
  const isZh = locale === "zh-CN";
  let added = 0;
  for (const item of SAMPLE_SEED_ENTRIES) {
    const created = addFinding(path, {
      pages: item.pages,
      claim: isZh ? item.claimZh : item.claimEn,
      evidence: item.evidence,
      stamp,
      group: isZh ? item.groupZh : item.group,
      key: isZh ? item.keyZh : item.key,
      verdict: item.verdict,
      value: isZh ? item.valueZh : item.value,
      origin: "sample",
    });
    if (created) added += 1;
  }
  await markSampleSeeded(seedKey).catch(() => {});
  return added;
}
